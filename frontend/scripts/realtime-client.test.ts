/**
 * 前端即時連線用戶端(src/services/social/realtime.client.ts)的單元測試:假的 fetch / 計時器 / document。
 *   cd frontend && npm run test:realtime        (= node --test scripts/realtime-client.test.ts;Node ≥ 22.18 直接跑 TS)
 * 涵蓋:SSE 解析、只開一條連線、登入 / 登出 / 換人、指數退避 + 抖動、hello 後歸零、伺服器 reconnect、
 * 429 Retry-After、401、死連線偵測、分頁隱藏 / 回前景、online、最後一個訂閱者離開後延遲關閉、token 不進網址。
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  RealtimeClient,
  backoffDelay,
  createSseParser,
  type RealtimeEventName,
} from "../src/services/social/realtime.client.ts";

// ---------- 假計時器 ----------
class Clock {
  now = 0;
  private seq = 0;
  private tasks = new Map<number, { at: number; fn: () => void }>();
  setTimeout = (fn: () => void, ms: number): unknown => {
    const id = ++this.seq;
    this.tasks.set(id, { at: this.now + ms, fn });
    return id;
  };
  clearTimeout = (id: unknown): void => {
    this.tasks.delete(id as number);
  };
  /** 下一個計時器還有多久 */
  nextIn(): number | null {
    let min: number | null = null;
    for (const t of this.tasks.values()) if (min === null || t.at < min) min = t.at;
    return min === null ? null : min - this.now;
  }
  async advance(ms: number): Promise<void> {
    const end = this.now + ms;
    for (;;) {
      let next: [number, { at: number; fn: () => void }] | null = null;
      for (const e of this.tasks) if (e[1].at <= end && (!next || e[1].at < next[1].at)) next = e;
      if (!next) break;
      this.tasks.delete(next[0]);
      this.now = next[1].at;
      next[1].fn();
      await flush();
    }
    this.now = end;
    await flush();
  }
}

const flush = async () => {
  for (let i = 0; i < 10; i++) await new Promise((r) => setImmediate(r));
};

// ---------- 假 fetch ----------
interface Call {
  url: string;
  init: RequestInit;
  push(s: string): void;
  end(): void;
  fail(): void;
  aborted: boolean;
}

function fakeFetch(responder?: (n: number) => { status: number; headers?: Record<string, string> } | null) {
  const calls: Call[] = [];
  const fetch = async (url: string, init: RequestInit): Promise<Response> => {
    const n = calls.length;
    let ctrl!: ReadableStreamDefaultController<Uint8Array>;
    const stream = new ReadableStream<Uint8Array>({ start: (c) => void (ctrl = c) });
    const call: Call = {
      url,
      init,
      aborted: false,
      push: (s) => ctrl.enqueue(new TextEncoder().encode(s)),
      end: () => ctrl.close(),
      fail: () => ctrl.error(new Error("network")),
    };
    calls.push(call);
    init.signal?.addEventListener("abort", () => {
      call.aborted = true;
      try {
        ctrl.error(new DOMException("aborted", "AbortError"));
      } catch {
        /* 已關 */
      }
    });
    const r = responder?.(n);
    if (r && r.status !== 200) return new Response(JSON.stringify({ error: "x" }), { status: r.status, headers: r.headers });
    return new Response(stream, { status: 200, headers: { "content-type": "text/event-stream" } });
  };
  return { fetch, calls };
}

class FakeDoc {
  visibilityState = "visible";
  private fns = new Set<() => void>();
  addEventListener(_t: string, fn: () => void) {
    this.fns.add(fn);
  }
  removeEventListener(_t: string, fn: () => void) {
    this.fns.delete(fn);
  }
  set(v: "visible" | "hidden") {
    this.visibilityState = v;
    this.fns.forEach((f) => f());
  }
  get listeners() {
    return this.fns.size;
  }
}
class FakeWin {
  private fns = new Set<() => void>();
  addEventListener(_t: string, fn: () => void) {
    this.fns.add(fn);
  }
  removeEventListener(_t: string, fn: () => void) {
    this.fns.delete(fn);
  }
  online() {
    this.fns.forEach((f) => f());
  }
}

function setup(opts: { token?: string | null; random?: number; idleMs?: number; responder?: Parameters<typeof fakeFetch>[0] } = {}) {
  const clock = new Clock();
  const ff = fakeFetch(opts.responder);
  const doc = new FakeDoc();
  const win = new FakeWin();
  const client = new RealtimeClient(
    {
      fetch: ff.fetch,
      url: () => "https://site.example/api/realtime/stream",
      getToken: () => (opts.token === undefined ? "jwt-abc" : opts.token),
      timers: { setTimeout: clock.setTimeout, clearTimeout: clock.clearTimeout },
      random: () => opts.random ?? 0,
      doc,
      win,
    },
    { hiddenGraceMs: 60_000, idleTimeoutMs: opts.idleMs ?? 45_000, lingerMs: 1000 },
  );
  const got: Array<{ event: RealtimeEventName; data: unknown }> = [];
  const handler = (event: RealtimeEventName, data: unknown) => got.push({ event, data });
  return { clock, client, calls: ff.calls, doc, win, got, handler };
}

const HELLO = `retry: 3000\n\nevent: hello\ndata: {"instance":"a1","heartbeatMs":20000}\n\n`;

// ---------- 測試 ----------

test("SSE 解析:跨 chunk 切斷、CRLF、註解(心跳)、多行 data、欄位沒有空白", () => {
  const out: Array<[string, string]> = [];
  const feed = createSseParser((e, d) => out.push([e, d]));
  feed("event: new_mes");
  feed('sage\ndata: {"a":');
  feed("1}\n");
  feed("\n: ping\n\n");
  feed('event:x\r\ndata:{"b":2}\r\n\r\n');
  feed("data: line1\ndata: line2\n\n");
  feed("retry: 3000\n\n");
  assert.deepEqual(out, [
    ["new_message", '{"a":1}'],
    ["x", '{"b":2}'],
    ["message", "line1\nline2"],
  ]);
});

test("退避:1→2→4… 秒上限 30 秒,乘 0.5–1 抖動", () => {
  assert.equal(backoffDelay(0, 1000, 30_000, () => 0), 500);
  assert.equal(backoffDelay(0, 1000, 30_000, () => 0.999), 1000);
  assert.equal(backoffDelay(3, 1000, 30_000, () => 0), 4000);
  assert.equal(backoffDelay(10, 1000, 30_000, () => 1 - 1e-9), 30_000);
  assert.equal(backoffDelay(1000, 1000, 30_000, () => 0), 15_000);
});

test("沒登入不連;登入 + 訂閱 → 只開一條連線(多個訂閱者共用);token 走標頭、不進網址", async () => {
  const s = setup();
  const un1 = s.client.subscribe(s.handler);
  await flush();
  assert.equal(s.calls.length, 0, "沒有身分不連");
  s.client.setIdentity(3);
  const un2 = s.client.subscribe(() => {});
  await flush();
  assert.equal(s.calls.length, 1);
  const c = s.calls[0];
  assert.equal(c.url, "https://site.example/api/realtime/stream");
  assert.doesNotMatch(c.url, /jwt|token/);
  assert.equal((c.init.headers as Record<string, string>).Authorization, "Bearer jwt-abc");
  assert.equal(c.init.credentials, "include");
  assert.equal(c.init.cache, "no-store");
  un1();
  un2();
});

test("沒有記憶體 token 時只靠 cookie(不送 Authorization)", async () => {
  const s = setup({ token: null });
  s.client.setIdentity(3);
  s.client.subscribe(s.handler);
  await flush();
  assert.equal((s.calls[0].init.headers as Record<string, string>).Authorization, undefined);
});

test("hello → resync;業務事件分派;未知事件與壞 JSON 忽略", async () => {
  const s = setup();
  s.client.setIdentity(3);
  s.client.subscribe(s.handler);
  await flush();
  s.calls[0].push(HELLO);
  s.calls[0].push(`event: new_message\ndata: {"id":1,"conversation_id":"c"}\n\n`);
  s.calls[0].push(`event: evil\ndata: {}\n\nevent: new_notification\ndata: {oops\n\n`);
  s.calls[0].push(`event: resync\ndata: {"reason":"listener_reconnected"}\n\n`);
  await flush();
  assert.deepEqual(s.got, [
    { event: "resync", data: { reason: "connected" } },
    { event: "new_message", data: { id: 1, conversation_id: "c" } },
    { event: "resync", data: { reason: "listener_reconnected" } },
  ]);
  assert.equal(s.client.state, "open");
});

test("斷線 → 指數退避重連;收到 hello 才歸零", async () => {
  const s = setup({ random: 0 });
  s.client.setIdentity(3);
  s.client.subscribe(s.handler);
  await flush();
  const waits: number[] = [];
  for (let i = 0; i < 6; i++) {
    s.calls[s.calls.length - 1].fail();
    await flush();
    assert.equal(s.client.state, "waiting");
    waits.push(s.clock.nextIn()!);
    await s.clock.advance(s.clock.nextIn()!);
  }
  assert.deepEqual(waits, [500, 1000, 2000, 4000, 8000, 15000]);
  assert.equal(s.calls.length, 7);
  s.calls[6].push(HELLO);
  await flush();
  s.calls[6].end(); // 伺服器正常結束串流(例如 proxy 逾時)
  await flush();
  assert.equal(s.clock.nextIn(), 500, "hello 之後退避歸零");
});

test("伺服器送 reconnect(換版)→ 0.2–1 秒內重連,不算失敗", async () => {
  const s = setup({ random: 0.5 });
  s.client.setIdentity(3);
  s.client.subscribe(s.handler);
  await flush();
  s.calls[0].push(HELLO + `event: reconnect\ndata: {"reason":"shutdown"}\n\n`);
  await flush();
  assert.equal(s.calls[0].aborted, true);
  assert.equal(s.client.state, "waiting");
  assert.equal(s.clock.nextIn(), 600);
  assert.equal(s.client.stats.failures, 0);
  await s.clock.advance(600);
  assert.equal(s.calls.length, 2);
});

test("429 依 Retry-After 等待;401 以最長間隔重試", async () => {
  const s = setup({ responder: (n) => (n === 0 ? { status: 429, headers: { "retry-after": "30" } } : n === 1 ? { status: 401 } : null) });
  s.client.setIdentity(3);
  s.client.subscribe(s.handler);
  await flush();
  assert.equal(s.clock.nextIn(), 30_000);
  await s.clock.advance(30_000);
  assert.equal(s.calls.length, 2);
  assert.equal(s.clock.nextIn(), 30_000, "401 → maxDelay");
  await s.clock.advance(30_000);
  assert.equal(s.calls.length, 3);
  assert.equal(s.client.state, "open");
});

test("登出立即關閉且不再重連;換人 → 關舊開新", async () => {
  const s = setup();
  s.client.setIdentity(3);
  s.client.subscribe(s.handler);
  await flush();
  s.client.setIdentity(5);
  await flush();
  assert.equal(s.calls[0].aborted, true);
  assert.equal(s.calls.length, 2);
  s.client.setIdentity(null);
  await flush();
  assert.equal(s.calls[1].aborted, true);
  await s.clock.advance(120_000);
  assert.equal(s.calls.length, 2, "登出後不重連");
  assert.equal(s.client.state, "idle");
  assert.equal(s.doc.listeners, 0, "可見性監聽也拿掉");
});

test("死連線:45 秒沒收到任何位元組 → 中止重連;心跳會重設計時", async () => {
  const s = setup({ random: 0 });
  s.client.setIdentity(3);
  s.client.subscribe(s.handler);
  await flush();
  s.calls[0].push(HELLO);
  await flush();
  for (let i = 0; i < 4; i++) {
    await s.clock.advance(20_000);
    s.calls[0].push(": ping\n\n");
    await flush();
  }
  assert.equal(s.calls[0].aborted, false, "有心跳就不中止");
  await s.clock.advance(45_000);
  assert.equal(s.calls[0].aborted, true);
  await s.clock.advance(500);
  assert.equal(s.calls.length, 2);
});

test("分頁隱藏超過寬限 → 關閉;回到前景 → 立刻重連(hello 後 resync 重抓)", async () => {
  const s = setup({ idleMs: 3_600_000 }); // 本測試不送心跳,關掉死連線偵測
  s.client.setIdentity(3);
  s.client.subscribe(s.handler);
  await flush();
  s.doc.set("hidden");
  await s.clock.advance(30_000);
  assert.equal(s.calls[0].aborted, false, "寬限內不關");
  await s.clock.advance(30_000);
  assert.equal(s.calls[0].aborted, true);
  assert.equal(s.client.state, "idle");
  await s.clock.advance(600_000);
  assert.equal(s.calls.length, 1, "隱藏期間不重連");
  s.doc.set("visible");
  await flush();
  assert.equal(s.calls.length, 2);
  s.calls[1].push(HELLO);
  await flush();
  assert.equal(s.got.at(-1)?.event, "resync");
});

test("短暫隱藏又回來:連線不動", async () => {
  const s = setup({ idleMs: 3_600_000 });
  s.client.setIdentity(3);
  s.client.subscribe(s.handler);
  await flush();
  s.doc.set("hidden");
  await s.clock.advance(10_000);
  s.doc.set("visible");
  await s.clock.advance(120_000);
  assert.equal(s.calls.length, 1);
  assert.equal(s.calls[0].aborted, false);
});

test("等待重連時回到前景 / 網路恢復(online)→ 立刻重連", async () => {
  const s = setup({ random: 0.999 });
  s.client.setIdentity(3);
  s.client.subscribe(s.handler);
  await flush();
  for (let i = 0; i < 4; i++) {
    s.calls.at(-1)!.fail();
    await flush();
    await s.clock.advance(s.clock.nextIn()!);
  }
  s.calls.at(-1)!.fail();
  await flush();
  assert.ok(s.clock.nextIn()! > 10_000);
  s.win.online();
  await flush();
  assert.equal(s.calls.length, 6);
  s.calls.at(-1)!.fail();
  await flush();
  s.doc.set("hidden");
  s.doc.set("visible");
  await flush();
  assert.equal(s.calls.length, 7);
});

test("最後一個訂閱者離開 → 延遲 1 秒才關(React 重新掛載不會斷線重連);真的沒人了就關", async () => {
  const s = setup();
  s.client.setIdentity(3);
  const un = s.client.subscribe(s.handler);
  await flush();
  un();
  await s.clock.advance(300);
  const un2 = s.client.subscribe(s.handler);
  await s.clock.advance(5000);
  assert.equal(s.calls.length, 1);
  assert.equal(s.calls[0].aborted, false);
  un2();
  await s.clock.advance(1000);
  assert.equal(s.calls[0].aborted, true);
  assert.equal(s.client.state, "idle");
});

test("handler 丟錯不影響其他訂閱者", async () => {
  const s = setup();
  s.client.setIdentity(3);
  s.client.subscribe(() => {
    throw new Error("boom");
  });
  s.client.subscribe(s.handler);
  await flush();
  s.calls[0].push(HELLO);
  await flush();
  assert.equal(s.got.length, 1);
});
