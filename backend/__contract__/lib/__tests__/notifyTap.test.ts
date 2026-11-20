/**
 * 即時事件比對的換算規則自我測試(W5):OLD 的 Realtime 廣播與 NEW 的 NOTIFY 換算成同一形狀後,
 * 收件範圍(topic)、事件名、payload 任何差異都要抓得到;OLD 的 private 廣播 / 不認得的 realtime 呼叫不會被吃掉。
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { splitGatewayEffects } from "../notifyTap.js";
import { deepDiff, dropIgnored, normalize, newCtx } from "../compare.js";
import { PARALLEL_NOTIFICATIONS } from "../define.js";

const bc = (messages: unknown[]) => ({ kind: "realtime" as const, method: "POST", path: "/realtime/v1/api/broadcast", detail: { messages } });

test("broadcast 本體展開成 {kind, topic, event, payload};Storage 呼叫另放一份、原樣保留", () => {
  const st = { kind: "storage" as const, method: "POST", path: "/object/chat-images/a.png", detail: { bytes: 3 } };
  const out = splitGatewayEffects([
    st,
    bc([{ topic: "conv-x", event: "new_message", payload: { id: 1 }, private: false }, { topic: "user-3", event: "new_notification", payload: { id: 2 }, private: false }]),
  ]);
  assert.deepEqual(out.storage, [st]);
  assert.deepEqual(out.realtime, [
    { kind: "realtime", topic: "conv-x", event: "new_message", payload: { id: 1 } },
    { kind: "realtime", topic: "user-3", event: "new_notification", payload: { id: 2 } },
  ]);
});

test("private 廣播保留 private 欄位、不認得的 realtime 呼叫保留原樣 → 與 NEW 比會不同", () => {
  const out = splitGatewayEffects([
    bc([{ topic: "conv-x", event: "e", payload: {}, private: true }]),
    { kind: "realtime", method: "GET", path: "/realtime/v1/websocket" },
  ]);
  assert.equal(out.realtime[0].private, true);
  assert.equal(out.realtime[1].topic, "?");
  assert.ok(out.realtime[1].raw);
});

test("topic / event / payload 任何差異都抓得到;PARALLEL_NOTIFICATIONS 只忽略 payload.id", () => {
  const ctx = () => newCtx(Date.now(), new Set());
  const base = { kind: "realtime", topic: "user-3", event: "new_notification", payload: { id: 1, title: "a" } };
  const ig = PARALLEL_NOTIFICATIONS.effects.ignore.map((i) => i.path);
  const prep = (v: unknown) => normalize(dropIgnored(v, ig), ctx());
  assert.deepEqual(deepDiff(prep(base), prep({ ...base, payload: { id: 99, title: "a" } }), "$"), [], "只有 id 不同 → 忽略");
  for (const changed of [
    { ...base, topic: "user-4" },
    { ...base, event: "new_message" },
    { ...base, payload: { id: 1, title: "b" } },
    { ...base, payload: { id: 1, title: "a", extra: 1 } },
  ]) assert.notDeepEqual(deepDiff(prep(base), prep(changed), "$"), [], JSON.stringify(changed));
});
