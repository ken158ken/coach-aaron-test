/**
 * @fileoverview 即時通訊的行程內匯流排:SSE 連線登記、收件人判定、分派、心跳、背壓、LISTEN 連線
 *
 * 一個行程一個 Hub(getHub())。資料流:
 *   publish.ts → pg_notify('aaron_rt') → 每個行程的 Listener(專用 pg.Client,LISTEN)→ Hub.handleNotify
 *   → 依範圍決定本行程哪些連線要收 → 寫成 SSE 框。
 *
 * 收件人規則(伺服器決定,瀏覽器無法指定):
 *   user 範圍 → 只給 user_id = k 的連線
 *   conv 範圍 → 分派當下查 `chat_participants`(conversation_id = k AND left_at IS NULL)與本行程已連線的使用者取交集;
 *               另加信封的 x(members_changed removed 的被移出者,只收這一則)
 *
 * 限制(環境變數可調,測試用):
 *   RT_MAX_PER_USER(10)、RT_MAX_TOTAL(2000)、RT_HEARTBEAT_MS(20000)、RT_MAX_BUFFER_BYTES(262144)
 *
 * 補漏策略:伺服器**不保留事件緩衝**、不用 Last-Event-ID。每次連上都先送 `event: hello`,前端據此從既有 REST
 * API 重抓;LISTEN 連線斷線重連後送 `event: resync` 給所有連線(斷線期間的事件可能漏了)。
 * `hello` 只在 LISTEN 已就緒之後才送 → 「hello 之後重抓」+「之後的即時事件」不會有縫。
 *
 * @module realtime/hub
 */
import { randomBytes } from "node:crypto";
import pg from "pg";
import { db } from "../db/index.js";
import { jsonCompatibleTypes } from "../db/types.js";
import { logger } from "../utils/logger.js";
import {
  decodeEnvelope,
  HYDRATE_CHAT_MESSAGE_SQL,
  HYDRATE_NOTIFICATION_SQL,
  NOTIFY_CHANNEL,
  type RtEnvelope,
} from "./protocol.js";

/** SSE 連線需要的最小回應介面(express Response / 測試用假物件都符合) */
export interface StreamSink {
  write(chunk: string): boolean;
  end(): void;
  destroy(): void;
  readonly writableLength: number;
}

export interface Conn {
  readonly id: number;
  readonly userId: number;
  readonly sink: StreamSink;
  readonly openedAt: number;
  closed: boolean;
  expTimer?: ReturnType<typeof setTimeout>;
}

export interface HubLimits {
  maxPerUser: number;
  maxTotal: number;
  heartbeatMs: number;
  maxBufferBytes: number;
}

export function limitsFromEnv(env: NodeJS.ProcessEnv = process.env): HubLimits {
  const n = (k: string, d: number) => {
    const v = Number(env[k]);
    return Number.isFinite(v) && v > 0 ? v : d;
  };
  return {
    maxPerUser: n("RT_MAX_PER_USER", 10),
    maxTotal: n("RT_MAX_TOTAL", 2000),
    heartbeatMs: n("RT_HEARTBEAT_MS", 20_000),
    maxBufferBytes: n("RT_MAX_BUFFER_BYTES", 256 * 1024),
  };
}

/** 收件人查詢與內容讀回(預設走 db 模組;單元測試可替換) */
export interface HubDeps {
  /** 傳回 candidates 之中「目前是 conversationId 成員」的 user_id */
  activeMembers(conversationId: string, candidates: number[]): Promise<number[]>;
  hydrate(ref: NonNullable<RtEnvelope["ref"]>): Promise<Record<string, unknown> | null>;
}

const ACTIVE_MEMBERS_SQL = `SELECT user_id FROM chat_participants
  WHERE conversation_id = $1 AND left_at IS NULL AND user_id = ANY($2::int[])`;

export const dbDeps: HubDeps = {
  async activeMembers(conversationId, candidates) {
    const rows = await db.many<{ user_id: number }>(ACTIVE_MEMBERS_SQL, [conversationId, candidates]);
    return rows.map((r) => Number(r.user_id));
  },
  async hydrate(ref) {
    if (ref.t === "chat_messages") return db.maybeOne<Record<string, unknown>>(HYDRATE_CHAT_MESSAGE_SQL, [ref.id]);
    return db.maybeOne<Record<string, unknown>>(HYDRATE_NOTIFICATION_SQL, [ref.id]);
  },
};

/** SSE 框:event 名稱固定、data 是單行 JSON(JSON.stringify 不會產生換行) */
export function sseFrame(event: string, data: unknown): string {
  return `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
}

const MAX_QUEUE = 10_000;

export type AdmitResult = { ok: true } | { ok: false; status: 429 | 503; reason: "user_limit" | "total_limit" };

export class Hub {
  readonly instanceId = randomBytes(4).toString("hex");
  private readonly byUser = new Map<number, Set<Conn>>();
  private total = 0;
  private nextId = 1;
  private heartbeat: ReturnType<typeof setInterval> | null = null;
  private queue: Promise<void> = Promise.resolve();
  private queued = 0;
  /** 統計(給健康檢查 / 測試) */
  readonly stats = { delivered: 0, droppedSlow: 0, notifyReceived: 0, notifyInvalid: 0, resyncs: 0 };
  private shuttingDown = false;

  constructor(
    readonly limits: HubLimits = limitsFromEnv(),
    private readonly deps: HubDeps = dbDeps,
  ) {}

  get connectionCount(): number {
    return this.total;
  }

  connectionsOf(userId: number): number {
    return this.byUser.get(userId)?.size ?? 0;
  }

  admit(userId: number): AdmitResult {
    if (this.shuttingDown) return { ok: false, status: 503, reason: "total_limit" };
    if (this.total >= this.limits.maxTotal) return { ok: false, status: 503, reason: "total_limit" };
    if (this.connectionsOf(userId) >= this.limits.maxPerUser) return { ok: false, status: 429, reason: "user_limit" };
    return { ok: true };
  }

  /** 登記一條連線(呼叫前先 admit;同步執行,中間沒有 await,不會超過上限) */
  add(userId: number, sink: StreamSink, expiresAtMs?: number): Conn {
    const conn: Conn = { id: this.nextId++, userId, sink, openedAt: Date.now(), closed: false };
    let set = this.byUser.get(userId);
    if (!set) this.byUser.set(userId, (set = new Set()));
    set.add(conn);
    this.total++;
    if (expiresAtMs !== undefined) {
      // JWT 到期就關掉(前端重連會拿到 401 → 停止);setTimeout 上限約 24.8 天,JWT 是 7 天
      const ms = Math.max(0, expiresAtMs - Date.now());
      conn.expTimer = setTimeout(() => this.close(conn, "token_expired"), Math.min(ms, 2_147_000_000));
      conn.expTimer.unref?.();
    }
    this.ensureHeartbeat();
    return conn;
  }

  /** 連線結束(用戶端關閉 / 伺服器關閉)時釋放;重複呼叫無害 */
  remove(conn: Conn): void {
    if (conn.closed) return;
    conn.closed = true;
    if (conn.expTimer) clearTimeout(conn.expTimer);
    const set = this.byUser.get(conn.userId);
    if (set?.delete(conn)) {
      this.total--;
      if (set.size === 0) this.byUser.delete(conn.userId);
    }
    if (this.total === 0 && this.heartbeat) {
      clearInterval(this.heartbeat);
      this.heartbeat = null;
    }
  }

  /** 伺服器主動關閉:送一個控制事件(reason)再結束 */
  close(conn: Conn, reason: string): void {
    if (conn.closed) return;
    try {
      conn.sink.write(sseFrame("reconnect", { reason }));
      conn.sink.end();
    } catch {
      conn.sink.destroy();
    }
    this.remove(conn);
  }

  /**
   * 寫一個框。背壓:回應緩衝(writableLength,= 還沒交給核心的位元組)超過上限 → 視為慢客戶端,直接切斷
   * (不無限緩衝;前端重連後重抓即可)。
   */
  write(conn: Conn, chunk: string): void {
    if (conn.closed) return;
    if (conn.sink.writableLength + Buffer.byteLength(chunk) > this.limits.maxBufferBytes) {
      this.stats.droppedSlow++;
      logger.warn("SSE 慢客戶端,切斷", { userId: conn.userId, buffered: conn.sink.writableLength });
      conn.sink.destroy();
      this.remove(conn);
      return;
    }
    try {
      conn.sink.write(chunk);
    } catch {
      conn.sink.destroy();
      this.remove(conn);
    }
  }

  private all(): Conn[] {
    const out: Conn[] = [];
    for (const set of this.byUser.values()) for (const c of set) out.push(c);
    return out;
  }

  private ensureHeartbeat(): void {
    if (this.heartbeat) return;
    this.heartbeat = setInterval(() => {
      for (const c of this.all()) this.write(c, `: ping\n\n`);
    }, this.limits.heartbeatMs);
    this.heartbeat.unref?.();
  }

  /** 對所有連線送控制事件(resync:請重抓) */
  broadcastControl(event: "resync", data: Record<string, unknown>): void {
    this.stats.resyncs++;
    const frame = sseFrame(event, data);
    for (const c of this.all()) this.write(c, frame);
  }

  /** 收到 NOTIFY:排進佇列依序處理(保持同一來源的先後) */
  handleNotify(text: string): void {
    this.stats.notifyReceived++;
    if (this.queued >= MAX_QUEUE) {
      logger.warn("即時事件佇列已滿,丟棄並要求所有連線重抓");
      this.broadcastControl("resync", { reason: "overload" });
      return;
    }
    this.queued++;
    this.queue = this.queue
      .then(() => this.dispatch(text))
      .catch((err) => {
        logger.warn("即時事件分派失敗,要求所有連線重抓", { error: (err as Error)?.message });
        this.broadcastControl("resync", { reason: "dispatch_error" });
      })
      .finally(() => {
        this.queued--;
      });
  }

  /** 等目前佇列處理完(測試用) */
  async drain(): Promise<void> {
    await this.queue;
  }

  private async dispatch(text: string): Promise<void> {
    const env = decodeEnvelope(text);
    if (!env) {
      this.stats.notifyInvalid++;
      logger.warn("收到格式不對的即時事件(忽略)", { bytes: text.length });
      return;
    }
    if (this.total === 0) return;

    // 1. 收件人(只看本行程已連線的使用者)
    let recipients: number[];
    if (env.s === "user") {
      const uid = Number(env.k);
      recipients = this.byUser.has(uid) ? [uid] : [];
    } else {
      const local = [...this.byUser.keys()];
      const members = await this.deps.activeMembers(String(env.k), local);
      const set = new Set(members);
      for (const uid of env.x ?? []) if (this.byUser.has(uid)) set.add(uid);
      recipients = [...set];
    }
    if (recipients.length === 0) return;

    // 2. 內容(過大時依參照讀回;被刪掉了就不送)
    let payload = env.p;
    if (!payload && env.ref) {
      const row = await this.deps.hydrate(env.ref);
      if (!row) return;
      payload = row;
    }
    const data = env.e === "members_changed" ? { ...payload, conversation_id: env.k } : payload;
    const frame = sseFrame(env.e, data);

    // 3. 寫出(分派前再確認連線還在;await 期間可能有人斷線)
    for (const uid of recipients) {
      const set = this.byUser.get(uid);
      if (!set) continue;
      for (const c of [...set]) {
        this.write(c, frame);
        this.stats.delivered++;
      }
    }
  }

  /** 關閉全部連線(SIGTERM / 換版):每條送 reconnect 後結束 */
  shutdown(reason = "shutdown"): void {
    this.shuttingDown = true;
    for (const c of this.all()) this.close(c, reason);
    if (this.heartbeat) {
      clearInterval(this.heartbeat);
      this.heartbeat = null;
    }
  }
}

// =====================================================================
// LISTEN 連線(每行程一條,斷線指數退避重連)
// =====================================================================

export type ListenerState = "idle" | "connecting" | "listening" | "backoff" | "stopped";

export interface ListenerOptions {
  connectionString?: string;
  /** 連上後(非第一次)要做的事:預設讓 hub 對所有連線送 resync */
  onReconnected?: () => void;
  onNotify: (payload: string) => void;
  /** 存活檢查間隔(對 LISTEN 連線跑 SELECT 1;失敗就重連) */
  pingMs?: number;
}

export class Listener {
  state: ListenerState = "idle";
  private client: pg.Client | null = null;
  private attempt = 0;
  private everConnected = false;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private pingTimer: ReturnType<typeof setInterval> | null = null;
  private waiters: Array<() => void> = [];
  readonly stats = { connects: 0, disconnects: 0 };

  constructor(private readonly opts: ListenerOptions) {}

  private stopped(): boolean {
    return this.state === "stopped";
  }

  start(): void {
    if (this.state !== "idle") return;
    void this.connect();
  }

  /** 等到 LISTEN 就緒(逾時 reject) */
  ready(timeoutMs: number): Promise<void> {
    if (this.state === "listening") return Promise.resolve();
    this.start();
    return new Promise((ok, fail) => {
      const t = setTimeout(() => {
        this.waiters = this.waiters.filter((w) => w !== done);
        fail(new Error("LISTEN 連線尚未就緒"));
      }, timeoutMs);
      const done = () => {
        clearTimeout(t);
        ok();
      };
      this.waiters.push(done);
    });
  }

  private async connect(): Promise<void> {
    if (this.state === "stopped") return;
    this.state = "connecting";
    const connectionString = this.opts.connectionString ?? process.env.DATABASE_URL;
    const client = new pg.Client({
      connectionString,
      application_name: `${process.env.DB_APPLICATION_NAME || "aaron-web"}-listen`,
      keepAlive: true,
      connectionTimeoutMillis: 5_000,
      types: jsonCompatibleTypes,
      options: "-c TimeZone=UTC",
    });
    this.client = client;
    let failed = false;
    const onLost = (why: string) => {
      if (failed) return;
      failed = true;
      if (this.client === client) this.client = null;
      client.removeAllListeners("notification");
      client.end().catch(() => undefined);
      if (this.stopped()) return;
      this.stats.disconnects++;
      logger.warn("即時通訊 LISTEN 連線中斷,稍後重連", { why });
      this.scheduleReconnect();
    };
    client.on("error", (e) => onLost(e.message));
    client.on("end", () => onLost("end"));
    try {
      await client.connect();
      await client.query(`LISTEN ${NOTIFY_CHANNEL}`);
    } catch (e) {
      onLost((e as Error).message);
      return;
    }
    if (failed || this.stopped()) return;
    client.on("notification", (msg) => {
      if (msg.channel === NOTIFY_CHANNEL && typeof msg.payload === "string") this.opts.onNotify(msg.payload);
    });
    this.state = "listening";
    this.attempt = 0;
    this.stats.connects++;
    const wasReconnect = this.everConnected;
    this.everConnected = true;
    this.startPing(client, onLost);
    const ws = this.waiters;
    this.waiters = [];
    ws.forEach((w) => w());
    if (wasReconnect) {
      logger.info("即時通訊 LISTEN 已重新連上,要求所有連線重抓");
      this.opts.onReconnected?.();
    }
  }

  private startPing(client: pg.Client, onLost: (why: string) => void): void {
    if (this.pingTimer) clearInterval(this.pingTimer);
    const ms = this.opts.pingMs ?? 30_000;
    this.pingTimer = setInterval(() => {
      if (this.client !== client) return;
      const t = setTimeout(() => onLost("ping timeout"), 10_000);
      client
        .query("SELECT 1")
        .then(() => clearTimeout(t))
        .catch((e) => {
          clearTimeout(t);
          onLost(`ping: ${(e as Error).message}`);
        });
    }, ms);
    this.pingTimer.unref?.();
  }

  private scheduleReconnect(): void {
    if (this.pingTimer) {
      clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
    if (this.state === "stopped") return;
    this.state = "backoff";
    const base = Math.min(30_000, 500 * 2 ** this.attempt++);
    const delay = Math.round(base / 2 + Math.random() * (base / 2));
    this.timer = setTimeout(() => void this.connect(), delay);
    this.timer.unref?.();
  }

  async stop(): Promise<void> {
    this.state = "stopped";
    if (this.timer) clearTimeout(this.timer);
    if (this.pingTimer) clearInterval(this.pingTimer);
    const c = this.client;
    this.client = null;
    if (c) await c.end().catch(() => undefined);
  }

  /** 測試用:模擬網路中斷(直接毀掉底層 socket) */
  _killSocketForTest(): void {
    const c = this.client as unknown as { connection?: { stream?: { destroy(): void } } } | null;
    c?.connection?.stream?.destroy();
  }
}

// =====================================================================
// 行程單例
// =====================================================================

let singleton: { hub: Hub; listener: Listener } | null = null;

/** 取得本行程的 hub + listener(第一次呼叫才建立、才開 LISTEN 連線,只 import 不會連資料庫) */
export function getRealtime(): { hub: Hub; listener: Listener } {
  if (singleton) return singleton;
  const hub = new Hub();
  const listener = new Listener({
    onNotify: (p) => hub.handleNotify(p),
    onReconnected: () => hub.broadcastControl("resync", { reason: "listener_reconnected" }),
  });
  singleton = { hub, listener };
  installSignalHandlers();
  listener.start();
  return singleton;
}

/** 健康資訊(給 /healthz?deep=1 之類;不含任何使用者資料) */
export function realtimeStatus(): { started: boolean; listener: ListenerState | "not_started"; connections: number } {
  if (!singleton) return { started: false, listener: "not_started", connections: 0 };
  return { started: true, listener: singleton.listener.state, connections: singleton.hub.connectionCount };
}

/**
 * SIGTERM / SIGINT(docker stop、藍綠換版):對所有 SSE 送 `event: reconnect` 後關閉,讓前端立刻重連到存活的容器,
 * 也讓外層 server.close() 不必等這些長連線。若沒有其他人處理這個訊號(後端自己 listen 的模式),
 * 保留預設行為:送完後重新發出同一個訊號讓行程結束。
 */
function installSignalHandlers(): void {
  for (const sig of ["SIGTERM", "SIGINT"] as const) {
    process.once(sig, () => {
      if (singleton) {
        singleton.hub.shutdown("shutdown");
        void singleton.listener.stop();
      }
      if (process.listenerCount(sig) === 0) {
        setTimeout(() => process.kill(process.pid, sig), 100);
      }
    });
  }
}
