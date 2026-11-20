/**
 * 即時通訊整合測試:起兩個真的後端行程 A / B(模擬藍綠換版同時在線),都連 dev 對照環境的 cand。
 *
 *   前提:bash dev/scripts/up.sh 已起;cd backend && npm run test:realtime
 *
 * 涵蓋:未登入連不上、cookie / Bearer、不收網址上的 token、在 A 寫入 → 連在 B 的人收到、A 收不到 B 的通知、
 * 非成員收不到、查詢參數不能指定頻道、被移出後不再收到、加入後立即收到、超過 NOTIFY 上限的大訊息、
 * 每使用者連線上限與釋放、心跳、LISTEN 連線被切斷後恢復(resync)、token 到期、SIGTERM 換版(reconnect)。
 * 測試會寫 cand,前後各還原一次快照(_dev.reset())。
 */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { devEnv } from "../../__contract__/lib/devenv.js";
import {
  api,
  C1,
  C2,
  sleep,
  SseClient,
  startBackend,
  stopBackend,
  superCand,
  token,
  tokenForUser,
  type Backend,
} from "./helpers.js";

const PORT_BASE = Number(devEnv().CONTRACT_PORT_BASE || 55432) + 40;
let A: Backend;
let B: Backend;
const sup = superCand();
const open: SseClient[] = [];
const sse = async (b: Backend, init: Parameters<typeof SseClient.open>[1], query = "") => {
  const c = await SseClient.open(`${b.base}/api/realtime/stream${query}`, init);
  open.push(c);
  return c;
};
const hello = (c: SseClient) => c.waitFor((e) => e.event === "hello");
/** 確認一段時間內沒有符合條件的事件 */
async function expectNone(c: SseClient, pred: (e: { event: string; data: unknown }) => boolean, ms = 800) {
  await sleep(ms);
  const hit = c.events.filter(pred);
  assert.deepEqual(hit, [], "不該收到的事件");
}
const isBiz = (e: { event: string }) => ["new_message", "members_changed", "new_notification"].includes(e.event);

before(async () => {
  await sup.query("SELECT _dev.reset()");
  [A, B] = await Promise.all([
    startBackend("A", PORT_BASE, { RT_HEARTBEAT_MS: "400", RT_MAX_PER_USER: "3" }),
    startBackend("B", PORT_BASE + 1, { RT_HEARTBEAT_MS: "400" }),
  ]);
});

after(async () => {
  open.forEach((c) => c.close());
  await Promise.all([A, B].filter(Boolean).map((b) => stopBackend(b)));
  await sup.query("SELECT _dev.reset()");
  await sup.end();
});

test("未登入 / token 無效 / 過期 → 401;網址上的 token 不被接受", async () => {
  const expired = token("member", { expiresIn: -10 });
  const wrongKey = (await import("jsonwebtoken")).default.sign({ userId: 3 }, "x".repeat(40));
  for (const [init, q] of [
    [{}, ""],
    [{ token: "garbage" }, ""],
    [{ token: expired }, ""],
    [{ token: wrongKey }, ""],
    [{}, `?token=${token("member")}`],
    [{}, `?access_token=${token("member")}`],
  ] as const) {
    const c = await sse(A, init, q);
    assert.equal(c.status, 401, `${JSON.stringify(init)} ${q.slice(0, 12)}`);
    assert.match(c.headers!.get("content-type") ?? "", /json/);
  }
});

test("Bearer 與 cookie 都能連;回應標頭正確;第一個事件是 hello", async () => {
  const c1 = await sse(A, { token: token("member") });
  assert.equal(c1.status, 200);
  assert.equal(c1.headers!.get("content-type"), "text/event-stream; charset=utf-8");
  assert.equal(c1.headers!.get("cache-control"), "no-store, no-transform");
  assert.equal(c1.headers!.get("x-accel-buffering"), "no");
  const h = await hello(c1);
  assert.equal(c1.events[0], h);
  assert.deepEqual(Object.keys(h.data as object).sort(), ["heartbeatMs", "instance"]);
  const c2 = await sse(B, { cookie: `token=${token("member")}` });
  assert.equal(c2.status, 200);
  await hello(c2);
  c1.close();
  c2.close();
});

test("藍綠:在 A 寫入,連在 B 的成員收到(內容 = API 回應);A 上的非成員收不到別人的訊息與通知", async () => {
  const member = await sse(B, { token: token("member") }); // user 3,C1 成員
  const member2 = await sse(A, { token: token("member2") }); // user 5,不在 C1
  await Promise.all([hello(member), hello(member2)]);
  const r = await api(A.base, "POST", `/api/chat/conversations/${C1}/messages`, token("coach"), { content: "藍綠測試" });
  assert.equal(r.status, 200);
  const ev = await member.waitFor((e) => e.event === "new_message");
  assert.deepEqual(ev.data, r.json, "SSE 內容與 API 回應逐鍵相同(含鍵順序由 deepEqual 之外的 JSON 比對)");
  assert.equal(JSON.stringify(ev.data), JSON.stringify(r.json));
  // 同一則訊息觸發給 member 的通知(chat_message),只送給 member 本人
  const n = await member.waitFor((e) => e.event === "new_notification");
  assert.equal((n.data as { user_id: number }).user_id, 3);
  assert.equal((n.data as { type: string }).type, "chat_message");
  await expectNone(member2, isBiz);
  member.close();
  member2.close();
});

test("非成員 + 試圖用查詢參數指定頻道 / 使用者 → 什麼都收不到", async () => {
  const q = `?conversationId=${C1}&channel=conv-${C1}&topic=user-3&userId=3&user=3`;
  const empty = await sse(B, { token: token("empty") }, q); // user 4
  const member = await sse(A, { token: token("member") });
  await Promise.all([hello(empty), hello(member)]);
  const r = await api(B.base, "POST", `/api/chat/conversations/${C1}/messages`, token("coach"), { content: "非成員不該看到" });
  assert.equal(r.status, 200);
  await member.waitFor((e) => e.event === "new_notification"); // 3 的通知已送出(確定事件真的發生了)
  await expectNone(empty, isBiz, 500);
  member.close();
  empty.close();
});

test("被移出群組:收到自己被移出的 members_changed 與通知,之後不再收到該群訊息;其他成員照常", async () => {
  const member2 = await sse(A, { token: token("member2") }); // user 5,C2 成員
  const member = await sse(B, { token: token("member") }); // user 3,C2 成員
  await Promise.all([hello(member2), hello(member)]);
  const del = await api(B.base, "DELETE", `/api/chat/conversations/${C2}/members/5`, token("coach"));
  assert.equal(del.status, 200);
  const mc = await member2.waitFor((e) => e.event === "members_changed");
  assert.deepEqual(mc.data, { type: "removed", userIds: [5], conversation_id: C2 });
  const n = await member2.waitFor((e) => e.event === "new_notification");
  assert.equal((n.data as { type: string }).type, "chat_removed_from_group");
  // 其他成員收到系統訊息「已被移出群組」與 members_changed;被移出的人收不到系統訊息(他已不是成員)
  await member.waitFor((e) => e.event === "members_changed");
  const sys = await member.waitFor((e) => e.event === "new_message");
  assert.match((sys.data as { content: string }).content, /已被移出群組/);
  assert.deepEqual(member2.events.filter((e) => e.event === "new_message"), []);

  const before = member.events.length;
  const r = await api(A.base, "POST", `/api/chat/conversations/${C2}/messages`, token("coach"), { content: "移出之後" });
  assert.equal(r.status, 200);
  await member.waitFor((e) => e.event === "new_message" && (e.data as { content: string }).content === "移出之後", 5000, before);
  await expectNone(member2, (e) => e.event === "new_message", 500);
  member.close();
  member2.close();
});

test("加入群組:連線早就開著的人,加入後立刻收到(成員資格不是連線時才判斷)", async () => {
  const u10 = await sse(B, { token: tokenForUser(10) });
  await hello(u10);
  const add = await api(A.base, "POST", `/api/chat/conversations/${C2}/members`, token("coach"), { userIds: [10] });
  assert.equal(add.status, 200);
  const sys = await u10.waitFor((e) => e.event === "new_message");
  assert.match((sys.data as { content: string }).content, /加入了群組/);
  await u10.waitFor((e) => e.event === "members_changed" && (e.data as { type: string }).type === "added");
  await u10.waitFor((e) => e.event === "new_notification" && (e.data as { type: string }).type === "chat_added_to_group");
  const r = await api(B.base, "POST", `/api/chat/conversations/${C2}/messages`, token("coach"), { content: "歡迎" });
  const ev = await u10.waitFor((e) => e.event === "new_message" && (e.data as { content: string }).content === "歡迎");
  assert.equal(JSON.stringify(ev.data), JSON.stringify(r.json));
  u10.close();
});

test("超過 NOTIFY 8000 bytes 的訊息:信封改送參照,收到的內容仍完整", async () => {
  const member = await sse(A, { token: token("member") });
  await hello(member);
  const content = "長訊息".repeat(1500); // 13.5 KB
  const r = await api(B.base, "POST", `/api/chat/conversations/${C1}/messages`, token("coach"), { content });
  assert.equal(r.status, 200);
  const ev = await member.waitFor((e) => e.event === "new_message" && (e.data as { id: number }).id === (r.json as { id: number }).id);
  assert.equal(JSON.stringify(ev.data), JSON.stringify(r.json));
  member.close();
});

test("每使用者連線上限(A 設 3):第 4 條 429;關掉一條後名額釋放", async () => {
  const cs = [];
  for (let i = 0; i < 3; i++) {
    const c = await sse(A, { token: token("coach") });
    assert.equal(c.status, 200);
    await hello(c);
    cs.push(c);
  }
  const over = await sse(A, { token: token("coach") });
  assert.equal(over.status, 429);
  assert.equal(over.headers!.get("retry-after"), "30");
  // 別的使用者不受影響
  const other = await sse(A, { token: token("member") });
  assert.equal(other.status, 200);
  other.close();
  cs[0].close();
  let ok: SseClient | null = null;
  for (let i = 0; i < 20 && !ok; i++) {
    await sleep(50);
    const c = await sse(A, { token: token("coach") });
    if (c.status === 200) ok = c;
  }
  assert.ok(ok, "關掉一條後應能再連");
  [...cs, ok!].forEach((c) => c.close());
});

test("心跳:每 RT_HEARTBEAT_MS 一行 `: ping`", async () => {
  const c = await sse(A, { token: token("member") });
  await hello(c);
  await sleep(1000);
  assert.ok(c.comments.filter((x) => x === ": ping").length >= 2, `收到 ${c.comments.length} 個註解`);
  c.close();
});

test("token 到期 → 伺服器送 reconnect(token_expired)並關閉", async () => {
  const c = await sse(B, { token: token("member", { expiresIn: 2 }) });
  await hello(c);
  const ev = await c.waitFor((e) => e.event === "reconnect", 4000);
  assert.deepEqual(ev.data, { reason: "token_expired" });
  await c.waitEnded();
});

test("LISTEN 連線被切斷(模擬 DB 重啟 / 網路斷)→ 自動重連、送 resync,之後事件照常", async () => {
  const c = await sse(B, { token: token("member") });
  await hello(c);
  const { rows } = await sup.query(
    `SELECT pg_terminate_backend(pid) AS ok FROM pg_stat_activity WHERE application_name = 'rt-test-B-listen'`,
  );
  assert.equal(rows.length, 1, "B 應該只有一條 LISTEN 連線");
  const rs = await c.waitFor((e) => e.event === "resync", 10_000);
  assert.deepEqual(rs.data, { reason: "listener_reconnected" });
  const from = c.events.length;
  const r = await api(A.base, "POST", `/api/chat/conversations/${C1}/messages`, token("coach"), { content: "重連之後" });
  const ev = await c.waitFor((e) => e.event === "new_message", 5000, from);
  assert.equal(JSON.stringify(ev.data), JSON.stringify(r.json));
  c.close();
});

test("SIGTERM(藍綠換版停舊容器):B 上的連線收到 reconnect 後結束、行程退出;A 照常", async () => {
  const onB = await sse(B, { token: token("member") });
  const onA = await sse(A, { token: token("member") });
  await Promise.all([hello(onB), hello(onA)]);
  const exited = stopBackend(B, "SIGTERM");
  const ev = await onB.waitFor((e) => e.event === "reconnect", 3000);
  assert.deepEqual(ev.data, { reason: "shutdown" });
  await onB.waitEnded(3000);
  await exited;
  assert.ok(B.proc.exitCode !== null || B.proc.signalCode === "SIGTERM", "B 應已退出");
  const r = await api(A.base, "POST", `/api/chat/conversations/${C1}/messages`, token("coach"), { content: "換版後" });
  const got = await onA.waitFor((e) => e.event === "new_message" && (e.data as { content: string }).content === "換版後");
  assert.equal(JSON.stringify(got.data), JSON.stringify(r.json));
  onA.close();
});
