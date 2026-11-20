/**
 * Hub 單元測試(不連資料庫:收件人查詢 / 內容讀回用假的 deps)。
 *   cd backend && npm run test:realtime
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { Hub, type HubDeps, type StreamSink, limitsFromEnv } from "../hub.js";
import { encodeEnvelope } from "../protocol.js";

class FakeSink implements StreamSink {
  chunks: string[] = [];
  ended = false;
  destroyed = false;
  writableLength = 0;
  write(chunk: string): boolean {
    if (this.ended || this.destroyed) throw new Error("write after end");
    this.chunks.push(chunk);
    return true;
  }
  end(): void {
    this.ended = true;
  }
  destroy(): void {
    this.destroyed = true;
  }
  events(): Array<{ event: string; data: unknown }> {
    return this.chunks
      .filter((c) => c.startsWith("event: "))
      .map((c) => {
        const [l1, l2] = c.split("\n");
        return { event: l1.slice(7), data: JSON.parse(l2.slice(6)) };
      });
  }
}

const CONV = "00000000-0000-4000-8000-000000000002";
const OTHER = "00000000-0000-4000-8000-000000000001";

/** 假的成員表:conversation → active user ids(可在測試中途修改 = 成員資格變動) */
function fakeDeps(members: Map<string, Set<number>>, rows: Map<number, Record<string, unknown>> = new Map()): HubDeps & { calls: number } {
  const d = {
    calls: 0,
    async activeMembers(conv: string, candidates: number[]) {
      d.calls++;
      const set = members.get(conv) ?? new Set();
      return candidates.filter((u) => set.has(u));
    },
    async hydrate(ref: { t: string; id: number }) {
      return rows.get(ref.id) ?? null;
    },
  };
  return d;
}

const LIMITS: Readonly<ConstructorParameters<typeof Hub>[0]> = { maxPerUser: 3, maxTotal: 5, heartbeatMs: 60_000, maxBufferBytes: 4096 };

function notify(hub: Hub, env: Parameters<typeof encodeEnvelope>[0]) {
  hub.handleNotify(encodeEnvelope(env));
  return hub.drain();
}

test("user 範圍:只送給本人;別人的連線收不到", async () => {
  const hub = new Hub({ ...LIMITS }, fakeDeps(new Map()));
  const a = new FakeSink(), b = new FakeSink();
  hub.add(3, a);
  hub.add(5, b);
  await notify(hub, { v: 1, s: "user", k: 3, e: "new_notification", p: { id: 1, user_id: 3, title: "給 3" } });
  assert.deepEqual(a.events(), [{ event: "new_notification", data: { id: 1, user_id: 3, title: "給 3" } }]);
  assert.deepEqual(b.events(), []);
  hub.shutdown();
});

test("conv 範圍:只送給分派當下的 active 成員;成員資格變動立即生效", async () => {
  const members = new Map([[CONV, new Set([1, 3, 5])]]);
  const deps = fakeDeps(members);
  const hub = new Hub({ ...LIMITS }, deps);
  const s3 = new FakeSink(), s5 = new FakeSink(), s4 = new FakeSink();
  hub.add(3, s3);
  hub.add(5, s5);
  hub.add(4, s4); // 非成員
  await notify(hub, { v: 1, s: "conv", k: CONV, e: "new_message", p: { id: 10, conversation_id: CONV, content: "1" } });
  members.get(CONV)!.delete(5); // 5 被移出
  await notify(hub, { v: 1, s: "conv", k: CONV, e: "new_message", p: { id: 11, conversation_id: CONV, content: "2" } });
  members.get(CONV)!.add(4); // 4 被加入(連線早就開著)
  await notify(hub, { v: 1, s: "conv", k: CONV, e: "new_message", p: { id: 12, conversation_id: CONV, content: "3" } });
  assert.deepEqual(s3.events().map((e) => (e.data as { id: number }).id), [10, 11, 12]);
  assert.deepEqual(s5.events().map((e) => (e.data as { id: number }).id), [10]);
  assert.deepEqual(s4.events().map((e) => (e.data as { id: number }).id), [12]);
  assert.equal(deps.calls, 3);
  hub.shutdown();
});

test("members_changed removed:被移出的人(x)也收到這一則,data 帶 conversation_id;之後不再收到", async () => {
  const members = new Map([[CONV, new Set([1, 3])]]);
  const hub = new Hub({ ...LIMITS }, fakeDeps(members));
  const s5 = new FakeSink(), s3 = new FakeSink();
  hub.add(5, s5);
  hub.add(3, s3);
  await notify(hub, { v: 1, s: "conv", k: CONV, e: "members_changed", p: { type: "removed", userIds: [5] }, x: [5] });
  await notify(hub, { v: 1, s: "conv", k: CONV, e: "new_message", p: { id: 1, conversation_id: CONV } });
  assert.deepEqual(s5.events(), [{ event: "members_changed", data: { type: "removed", userIds: [5], conversation_id: CONV } }]);
  assert.deepEqual(s3.events().map((e) => e.event), ["members_changed", "new_message"]);
  hub.shutdown();
});

test("別的對話的事件不會送給這個對話的成員", async () => {
  const members = new Map([[CONV, new Set([3])], [OTHER, new Set([1])]]);
  const hub = new Hub({ ...LIMITS }, fakeDeps(members));
  const s3 = new FakeSink();
  hub.add(3, s3);
  await notify(hub, { v: 1, s: "conv", k: OTHER, e: "new_message", p: { id: 9, conversation_id: OTHER, content: "秘密" } });
  assert.deepEqual(s3.chunks, []);
  hub.shutdown();
});

test("內容過大 → 信封改送參照,收件端讀回完整內容", async () => {
  const big = { id: 77, conversation_id: CONV, content: "長".repeat(5000) };
  const text = encodeEnvelope({ v: 1, s: "conv", k: CONV, e: "new_message", p: big });
  assert.ok(Buffer.byteLength(text) < 8000);
  assert.deepEqual(JSON.parse(text).ref, { t: "chat_messages", id: 77 });
  const hub = new Hub({ ...LIMITS, maxBufferBytes: 1 << 20 }, fakeDeps(new Map([[CONV, new Set([3])]]), new Map([[77, big]])));
  const s = new FakeSink();
  hub.add(3, s);
  hub.handleNotify(text);
  await hub.drain();
  assert.deepEqual(s.events(), [{ event: "new_message", data: big }]);
  hub.shutdown();
});

test("格式不對的 NOTIFY(任何能連資料庫的人都能送)一律忽略", async () => {
  const hub = new Hub({ ...LIMITS }, fakeDeps(new Map([[CONV, new Set([3])]])));
  const s = new FakeSink();
  hub.add(3, s);
  for (const bad of [
    "not json",
    "{}",
    JSON.stringify({ v: 1, s: "conv", k: "x; DROP", e: "new_message", p: {} }),
    JSON.stringify({ v: 1, s: "user", k: "3", e: "new_notification", p: {} }),
    JSON.stringify({ v: 1, s: "user", k: 3, e: "evil_event", p: {} }),
    JSON.stringify({ v: 1, s: "all", k: 3, e: "new_notification", p: {} }),
    JSON.stringify({ v: 1, s: "user", k: 3, e: "new_notification" }),
    JSON.stringify({ v: 2, s: "user", k: 3, e: "new_notification", p: {} }),
  ]) hub.handleNotify(bad);
  await hub.drain();
  assert.deepEqual(s.chunks, []);
  assert.equal(hub.stats.notifyInvalid, 8);
  hub.shutdown();
});

test("連線上限:每使用者 / 全站;關閉後名額釋放", () => {
  const hub = new Hub({ ...LIMITS }, fakeDeps(new Map()));
  const conns = [1, 2, 3].map(() => hub.add(3, new FakeSink()));
  assert.deepEqual(hub.admit(3), { ok: false, status: 429, reason: "user_limit" });
  assert.deepEqual(hub.admit(4), { ok: true });
  hub.add(4, new FakeSink());
  hub.add(4, new FakeSink());
  assert.equal(hub.connectionCount, 5);
  assert.deepEqual(hub.admit(6), { ok: false, status: 503, reason: "total_limit" });
  hub.remove(conns[0]);
  hub.remove(conns[0]); // 重複呼叫無害
  assert.equal(hub.connectionCount, 4);
  assert.equal(hub.connectionsOf(3), 2);
  assert.deepEqual(hub.admit(3), { ok: true });
  hub.shutdown();
  assert.equal(hub.connectionCount, 0);
  assert.deepEqual(hub.admit(3), { ok: false, status: 503, reason: "total_limit" }, "關閉中不收新連線");
});

test("背壓:回應緩衝超過上限 → 切斷該連線(不無限緩衝),其他連線不受影響", async () => {
  const hub = new Hub({ ...LIMITS }, fakeDeps(new Map()));
  const slow = new FakeSink(), ok = new FakeSink();
  hub.add(3, slow);
  hub.add(3, ok);
  slow.writableLength = 4000; // 模擬用戶端不讀:緩衝已接近 4096
  await notify(hub, { v: 1, s: "user", k: 3, e: "new_notification", p: { id: 1, body: "x".repeat(200) } });
  assert.equal(slow.destroyed, true);
  assert.equal(hub.connectionsOf(3), 1);
  assert.equal(hub.stats.droppedSlow, 1);
  assert.equal(ok.events().length, 1);
  hub.shutdown();
});

test("心跳:每 heartbeatMs 送一行 `: ping` 註解;沒有連線時計時器停止", async () => {
  const hub = new Hub({ ...LIMITS, heartbeatMs: 30 }, fakeDeps(new Map()));
  const s = new FakeSink();
  const c = hub.add(3, s);
  await new Promise((r) => setTimeout(r, 100));
  assert.ok(s.chunks.filter((x) => x === ": ping\n\n").length >= 2);
  hub.remove(c);
  const n = s.chunks.length;
  await new Promise((r) => setTimeout(r, 80));
  assert.equal(s.chunks.length, n);
  assert.equal((hub as unknown as { heartbeat: unknown }).heartbeat, null);
});

test("token 到期 → 送 reconnect(token_expired)並關閉", async () => {
  const hub = new Hub({ ...LIMITS }, fakeDeps(new Map()));
  const s = new FakeSink();
  hub.add(3, s, Date.now() + 40);
  await new Promise((r) => setTimeout(r, 90));
  assert.deepEqual(s.events(), [{ event: "reconnect", data: { reason: "token_expired" } }]);
  assert.equal(s.ended, true);
  assert.equal(hub.connectionCount, 0);
});

test("shutdown:每條連線收到 reconnect 後結束;resync 送給所有連線", () => {
  const hub = new Hub({ ...LIMITS }, fakeDeps(new Map()));
  const a = new FakeSink(), b = new FakeSink();
  hub.add(3, a);
  hub.add(5, b);
  hub.broadcastControl("resync", { reason: "listener_reconnected" });
  hub.shutdown("shutdown");
  for (const s of [a, b]) {
    assert.deepEqual(s.events(), [
      { event: "resync", data: { reason: "listener_reconnected" } },
      { event: "reconnect", data: { reason: "shutdown" } },
    ]);
    assert.equal(s.ended, true);
  }
});

test("分派時資料庫失敗 → 對所有連線送 resync(前端重抓),不讓佇列卡死", async () => {
  const deps: HubDeps = {
    async activeMembers() {
      throw new Error("db down");
    },
    async hydrate() {
      return null;
    },
  };
  const hub = new Hub({ ...LIMITS }, deps);
  const s = new FakeSink();
  hub.add(3, s);
  await notify(hub, { v: 1, s: "conv", k: CONV, e: "new_message", p: { id: 1 } });
  await notify(hub, { v: 1, s: "user", k: 3, e: "new_notification", p: { id: 2 } });
  assert.deepEqual(s.events().map((e) => e.event), ["resync", "new_notification"]);
  hub.shutdown();
});

test("limitsFromEnv 預設值與覆寫", () => {
  assert.deepEqual(limitsFromEnv({}), { maxPerUser: 10, maxTotal: 2000, heartbeatMs: 20_000, maxBufferBytes: 262_144 });
  assert.equal(limitsFromEnv({ RT_MAX_PER_USER: "2" }).maxPerUser, 2);
  assert.equal(limitsFromEnv({ RT_MAX_PER_USER: "abc" }).maxPerUser, 10);
});
