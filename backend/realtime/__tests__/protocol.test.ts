/**
 * 信封格式(NOTIFY 酬載)測試 + 讀回 SQL 與寫入端欄位一致性(讀原始碼比對)。
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import {
  decodeEnvelope,
  encodeEnvelope,
  HYDRATE_CHAT_MESSAGE_SQL,
  HYDRATE_NOTIFICATION_SQL,
  legacyTopicOf,
  NOTIFY_MAX_BYTES,
} from "../protocol.js";

const BACKEND = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const CONV = "00000000-0000-4000-8000-000000000002";

test("小事件原樣送出、可解回", () => {
  const env = { v: 1 as const, s: "conv" as const, k: CONV, e: "new_message" as const, p: { id: 1, content: "hi" } };
  const text = encodeEnvelope(env);
  assert.deepEqual(decodeEnvelope(text), env);
});

test("過大:有 id 的事件改送參照;沒有 id 的只留 type 並標 trunc;結果一定 ≤ 上限", () => {
  const msg = encodeEnvelope({ v: 1, s: "conv", k: CONV, e: "new_message", p: { id: 5, content: "字".repeat(4000) } });
  assert.deepEqual(JSON.parse(msg), { v: 1, s: "conv", k: CONV, e: "new_message", ref: { t: "chat_messages", id: 5 } });
  const notif = encodeEnvelope({ v: 1, s: "user", k: 3, e: "new_notification", p: { id: 8, body: "x".repeat(9000) } });
  assert.deepEqual(JSON.parse(notif).ref, { t: "notifications", id: 8 });
  const ids = Array.from({ length: 3000 }, (_, i) => i + 1);
  const mc = encodeEnvelope({ v: 1, s: "conv", k: CONV, e: "members_changed", p: { type: "added", userIds: ids } });
  assert.deepEqual(JSON.parse(mc), { v: 1, s: "conv", k: CONV, e: "members_changed", p: { type: "added" }, trunc: true });
  for (const t of [msg, notif, mc]) assert.ok(Buffer.byteLength(t) <= NOTIFY_MAX_BYTES);
  assert.ok(decodeEnvelope(msg) && decodeEnvelope(notif) && decodeEnvelope(mc));
});

test("legacyTopicOf = 舊 Supabase 頻道名(只給對照測試用)", () => {
  assert.equal(legacyTopicOf({ s: "conv", k: CONV }), `conv-${CONV}`);
  assert.equal(legacyTopicOf({ s: "user", k: 3 }), "user-3");
});

/** 從 SQL 取出欄位清單 */
const colsOf = (sql: string) =>
  sql.replace(/\s+/g, " ").replace(/^SELECT /, "").replace(/ FROM .*$/, "").split(",").map((s) => s.trim());

test("讀回 chat_messages 的欄位 = routes/chat.ts 的 MESSAGE_COLS(前端拿到的 JSON 鍵與順序不變)", () => {
  const src = readFileSync(join(BACKEND, "routes", "chat.ts"), "utf8");
  const m = /const MESSAGE_COLS = `([^`]+)`/.exec(src);
  assert.ok(m, "找不到 MESSAGE_COLS");
  assert.deepEqual(colsOf(HYDRATE_CHAT_MESSAGE_SQL), m![1].split(",").map((s) => s.trim()));
});

test("讀回 notifications 的欄位 = utils/notifications.ts createNotification 的 RETURNING", () => {
  const src = readFileSync(join(BACKEND, "utils", "notifications.ts"), "utf8");
  const m = /INSERT INTO notifications[\s\S]*?RETURNING ([^`]+)`/.exec(src);
  assert.ok(m, "找不到 RETURNING");
  assert.deepEqual(colsOf(HYDRATE_NOTIFICATION_SQL), m![1].split(",").map((s) => s.trim()));
});
