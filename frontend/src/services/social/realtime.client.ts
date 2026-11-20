/**
 * 即時通訊用戶端(SSE over fetch;取代 @supabase/supabase-js 的 Realtime)
 * @module services/social/realtime.client
 *
 * 連 `GET /api/realtime/stream`,一個分頁**只開一條**連線(本模組的單例),由伺服器依登入身分決定推什麼:
 *   new_message / members_changed(他目前是成員的對話)、new_notification(本人)。
 * 前端不再「訂閱頻道」:收到事件後在本機分派給 realtime.service.ts 的 subscribeConversation / subscribeMany /
 * subscribeNotifications。
 *
 * 為什麼用 fetch 串流而不是 EventSource:EventSource 不能帶 Authorization 標頭;這裡跟其他 API 一樣帶
 * `Authorization: Bearer <記憶體 token>`(有的話)+ `credentials: "include"`(httpOnly cookie)。
 * **長效 JWT 絕不放進網址**(網址會進 log / 歷史紀錄)。
 *
 * 連線管理:
 *   - 只在「已登入(setIdentity 有值)且至少有一個訂閱者」時連線;登出(setIdentity(null))立即關閉
 *   - 換使用者 → 關掉舊連線、用新身分重連
 *   - 斷線 → 指數退避 1 → 2 → 4 … 30 秒,乘上 0.5–1 的隨機抖動(避免換版時所有人同時湧入);收到 hello 才歸零
 *   - 伺服器送 `reconnect`(換版 / token 到期)→ 0.2–1 秒後重連,不算失敗
 *   - 429 / 503 → 依 Retry-After 與退避取大者;401 / 403 → 以最長間隔重試(通常 App 很快就會登出)
 *   - 45 秒沒收到任何位元組(心跳 20 秒一次)→ 視為死連線,重連
 *   - 分頁隱藏超過 5 分鐘 → 關閉(省伺服器連線數);回到前景 → 立刻重連並重抓
 *   - 瀏覽器 `online` 事件 → 等待中的重連立刻執行
 * 補漏:每次連上伺服器先送 `hello`、LISTEN 重連時送 `resync` → 這裡都轉成 "resync" 事件給訂閱者,
 *   訂閱者從既有 REST API 重抓(伺服器不保留事件緩衝)。
 *
 * 本檔**不 import 任何東西**(依賴由建構參數注入),可直接用 node 跑單元測試:
 *   node --test frontend/src/services/social/realtime.client.test.ts
 */

export type RealtimeEventName = "new_message" | "members_changed" | "new_notification" | "resync";
export type RealtimeHandler = (event: RealtimeEventName, data: unknown) => void;

export interface TimerApi {
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(id: unknown): void;
}

export interface RealtimeClientDeps {
  fetch: (url: string, init: RequestInit) => Promise<Response>;
  /** 串流網址(例如 `${getBaseURL()}/api/realtime/stream`) */
  url: () => string;
  /** 記憶體裡的 JWT(沒有就只靠 cookie) */
  getToken: () => string | null;
  timers?: TimerApi;
  random?: () => number;
  /** 分頁可見性(瀏覽器的 document;測試可給假的) */
  doc?: {
    visibilityState: string;
    addEventListener(t: "visibilitychange", fn: () => void): void;
    removeEventListener(t: "visibilitychange", fn: () => void): void;
  } | null;
  /** online 事件(瀏覽器的 window) */
  win?: {
    addEventListener(t: "online", fn: () => void): void;
    removeEventListener(t: "online", fn: () => void): void;
  } | null;
  log?: (msg: string, detail?: unknown) => void;
}

export interface RealtimeClientOptions {
  baseDelayMs?: number;
  maxDelayMs?: number;
  /** 多久沒收到任何位元組就判定死連線 */
  idleTimeoutMs?: number;
  /** 分頁隱藏多久後關閉連線 */
  hiddenGraceMs?: number;
  /** 最後一個訂閱者離開後多久才關閉(避免 React 重新掛載時斷了又連) */
  lingerMs?: number;
}

export type RealtimeState = "idle" | "connecting" | "open" | "waiting";

const BUSINESS_EVENTS = new Set(["new_message", "members_changed", "new_notification"]);

/** SSE 解析器:餵文字片段,每遇到一個完整事件呼叫 onEvent(event, data 字串) */
export function createSseParser(onEvent: (event: string, data: string) => void): (chunk: string) => void {
  let buf = "";
  return (chunk: string) => {
    buf += chunk.replace(/\r\n?/g, "\n");
    let i: number;
    while ((i = buf.indexOf("\n\n")) >= 0) {
      const block = buf.slice(0, i);
      buf = buf.slice(i + 2);
      let event = "message";
      const data: string[] = [];
      for (const line of block.split("\n")) {
        if (!line || line.startsWith(":")) continue; // 註解(心跳)
        const c = line.indexOf(":");
        const field = c < 0 ? line : line.slice(0, c);
        let value = c < 0 ? "" : line.slice(c + 1);
        if (value.startsWith(" ")) value = value.slice(1);
        if (field === "event") event = value;
        else if (field === "data") data.push(value);
      }
      if (data.length) onEvent(event, data.join("\n"));
    }
  };
}

/** 第 attempt 次重連的等待時間(毫秒):min(max, base·2^attempt) × [0.5, 1) */
export function backoffDelay(attempt: number, baseMs: number, maxMs: number, random: () => number): number {
  const cap = Math.min(maxMs, baseMs * 2 ** Math.min(attempt, 30));
  return Math.round(cap * (0.5 + random() * 0.5));
}

export class RealtimeClient {
  state: RealtimeState = "idle";
  /** 統計(測試 / 除錯用) */
  readonly stats = { connects: 0, opens: 0, failures: 0 };
  private identity: string | null = null;
  private readonly handlers = new Set<RealtimeHandler>();
  private attempt = 0;
  private abort: AbortController | null = null;
  private retryTimer: unknown = null;
  private idleTimer: unknown = null;
  private hiddenTimer: unknown = null;
  private lingerTimer: unknown = null;
  private hiddenTooLong = false;
  private generation = 0;
  private readonly timers: TimerApi;
  private readonly random: () => number;
  private readonly opt: Required<RealtimeClientOptions>;
  private listening = false;
  private readonly deps: RealtimeClientDeps;

  // 不用 TS 的「建構子參數屬性」:node 的型別剝除模式不支援(本檔要能直接用 node 跑測試)
  constructor(deps: RealtimeClientDeps, options: RealtimeClientOptions = {}) {
    this.deps = deps;
    this.timers = deps.timers ?? {
      setTimeout: (fn, ms) => setTimeout(fn, ms),
      clearTimeout: (id) => clearTimeout(id as ReturnType<typeof setTimeout>),
    };
    this.random = deps.random ?? Math.random;
    this.opt = {
      baseDelayMs: options.baseDelayMs ?? 1000,
      maxDelayMs: options.maxDelayMs ?? 30_000,
      idleTimeoutMs: options.idleTimeoutMs ?? 45_000,
      hiddenGraceMs: options.hiddenGraceMs ?? 5 * 60_000,
      lingerMs: options.lingerMs ?? 1000,
    };
  }

  /** 登入身分(user_id);null = 登出 → 立即關閉。換人 → 用新身分重連。 */
  setIdentity(id: string | number | null): void {
    const next = id === null || id === undefined ? null : String(id);
    if (next === this.identity) return;
    this.identity = next;
    this.attempt = 0;
    this.teardown();
    this.reconcile();
  }

  subscribe(handler: RealtimeHandler): () => void {
    this.handlers.add(handler);
    this.reconcile();
    return () => {
      this.handlers.delete(handler);
      this.reconcile();
    };
  }

  /** 測試 / 除錯:目前的訂閱者數 */
  get subscriberCount(): number {
    return this.handlers.size;
  }

  private wanted(): boolean {
    return this.identity !== null && this.handlers.size > 0 && !this.hiddenTooLong;
  }

  /** 依目前條件決定要不要連線 */
  private reconcile(): void {
    this.attachGlobalListeners();
    if (!this.wanted()) {
      // 只是暫時沒有訂閱者(React 重新掛載 effect、切換頁面)→ 等一下再關,避免斷了又連;
      // 登出 / 分頁隱藏太久 → 立刻關
      if (this.identity !== null && !this.hiddenTooLong && this.handlers.size === 0 && this.state !== "idle") {
        if (this.lingerTimer === null) {
          this.lingerTimer = this.timers.setTimeout(() => {
            this.lingerTimer = null;
            if (!this.wanted()) this.teardown();
          }, this.opt.lingerMs);
        }
        return;
      }
      this.teardown();
      return;
    }
    this.clearLingerTimer();
    if (this.state === "idle") void this.connect();
  }

  private clearLingerTimer(): void {
    if (this.lingerTimer !== null) this.timers.clearTimeout(this.lingerTimer);
    this.lingerTimer = null;
  }

  private attachGlobalListeners(): void {
    const want = this.identity !== null && this.handlers.size > 0;
    if (want && !this.listening) {
      this.deps.doc?.addEventListener("visibilitychange", this.onVisibility);
      this.deps.win?.addEventListener("online", this.onOnline);
      this.listening = true;
    } else if (!want && this.listening) {
      this.deps.doc?.removeEventListener("visibilitychange", this.onVisibility);
      this.deps.win?.removeEventListener("online", this.onOnline);
      this.listening = false;
      this.clearHiddenTimer();
      this.hiddenTooLong = false;
    }
  }

  private readonly onVisibility = (): void => {
    const hidden = this.deps.doc?.visibilityState === "hidden";
    if (hidden) {
      if (this.hiddenTimer === null) {
        this.hiddenTimer = this.timers.setTimeout(() => {
          this.hiddenTimer = null;
          this.hiddenTooLong = true;
          this.reconcile();
        }, this.opt.hiddenGraceMs);
      }
    } else {
      this.clearHiddenTimer();
      const wasClosed = this.hiddenTooLong;
      this.hiddenTooLong = false;
      if (wasClosed) this.attempt = 0;
      this.connectNowIfWaiting();
      this.reconcile();
    }
  };

  private readonly onOnline = (): void => {
    this.connectNowIfWaiting();
  };

  private connectNowIfWaiting(): void {
    if (this.state !== "waiting") return;
    this.clearRetryTimer();
    this.state = "idle";
    this.reconcile();
  }

  private clearHiddenTimer(): void {
    if (this.hiddenTimer !== null) this.timers.clearTimeout(this.hiddenTimer);
    this.hiddenTimer = null;
  }

  private clearRetryTimer(): void {
    if (this.retryTimer !== null) this.timers.clearTimeout(this.retryTimer);
    this.retryTimer = null;
  }

  private clearIdleTimer(): void {
    if (this.idleTimer !== null) this.timers.clearTimeout(this.idleTimer);
    this.idleTimer = null;
  }

  /** 關掉目前連線與所有計時器,回到 idle */
  private teardown(): void {
    this.generation++;
    this.clearRetryTimer();
    this.clearIdleTimer();
    this.clearLingerTimer();
    if (this.abort) {
      this.abort.abort();
      this.abort = null;
    }
    this.state = "idle";
  }

  private emit(event: RealtimeEventName, data: unknown): void {
    for (const h of [...this.handlers]) {
      try {
        h(event, data);
      } catch (err) {
        this.deps.log?.("[realtime] handler 錯誤", err);
      }
    }
  }

  private armIdle(gen: number): void {
    this.clearIdleTimer();
    this.idleTimer = this.timers.setTimeout(() => {
      if (gen !== this.generation) return;
      this.deps.log?.("[realtime] 太久沒收到資料,重連");
      this.abort?.abort();
    }, this.opt.idleTimeoutMs);
  }

  private async connect(): Promise<void> {
    const gen = ++this.generation;
    this.state = "connecting";
    this.stats.connects++;
    const ac = new AbortController();
    this.abort = ac;
    const headers: Record<string, string> = { Accept: "text/event-stream" };
    const token = this.deps.getToken();
    if (token) headers.Authorization = `Bearer ${token}`;

    let minDelay = 0;
    let serverAsked = false;
    try {
      const res = await this.deps.fetch(this.deps.url(), {
        method: "GET",
        headers,
        credentials: "include",
        cache: "no-store",
        signal: ac.signal,
      });
      if (gen !== this.generation) return;
      if (res.status !== 200 || !res.body) {
        const ra = Number(res.headers.get("retry-after"));
        if (Number.isFinite(ra) && ra > 0) minDelay = ra * 1000;
        if (res.status === 401 || res.status === 403) minDelay = Math.max(minDelay, this.opt.maxDelayMs);
        try {
          await res.body?.cancel();
        } catch {
          /* ignore */
        }
        throw new Error(`HTTP ${res.status}`);
      }
      this.state = "open";
      this.armIdle(gen);
      const reader = res.body.getReader();
      const dec = new TextDecoder();
      const parse = createSseParser((event, raw) => {
        if (gen !== this.generation) return;
        let data: unknown = null;
        try {
          data = JSON.parse(raw);
        } catch {
          return;
        }
        if (event === "hello") {
          this.attempt = 0;
          this.stats.opens++;
          this.emit("resync", { reason: "connected" });
        } else if (event === "resync") {
          this.emit("resync", data);
        } else if (event === "reconnect") {
          serverAsked = true;
          ac.abort();
        } else if (BUSINESS_EVENTS.has(event)) {
          this.emit(event as RealtimeEventName, data);
        }
      });
      for (;;) {
        const { value, done } = await reader.read();
        if (gen !== this.generation) return;
        if (done) break;
        this.armIdle(gen);
        parse(dec.decode(value, { stream: true }));
      }
    } catch (err) {
      if (gen !== this.generation) return; // 我們自己關的(登出 / 換人 / 隱藏)
      if (!serverAsked) {
        this.stats.failures++;
        this.deps.log?.("[realtime] 連線中斷", (err as Error)?.message);
      }
    }
    if (gen !== this.generation) return;
    this.clearIdleTimer();
    this.abort = null;
    if (!this.wanted()) {
      this.state = "idle";
      return;
    }
    let delay: number;
    if (serverAsked) {
      delay = Math.round(200 + this.random() * 800); // 換版:很快重連到存活的容器
    } else {
      delay = Math.max(minDelay, backoffDelay(this.attempt, this.opt.baseDelayMs, this.opt.maxDelayMs, this.random));
      this.attempt++;
    }
    this.state = "waiting";
    this.retryTimer = this.timers.setTimeout(() => {
      this.retryTimer = null;
      if (gen !== this.generation) return;
      this.state = "idle";
      this.reconcile();
    }, delay);
  }
}
