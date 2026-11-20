/** db 介面行為:one / maybeOne / count / tx / 參數檢查 / 錯誤型別 / helpers(對 cand 跑,寫入都在交易內回滾) */
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { db, DbError, isNoRows, isTooManyRows, isUniqueViolation, isBadInput, badInputAsNull, sqlIdent, orderBy, likePattern, rangeToLimit } from "../index.js";
import { devEnv, rawCand } from "../../__contract__/lib/devenv.js";

devEnv();
after(async () => { await db.close(); await rawCand.end(); });

test("one:0 列 → NO_ROWS、多列 → TOO_MANY_ROWS、1 列 → 該列", async () => {
  await assert.rejects(db.one("SELECT 1 FROM users WHERE user_id = $1", [-1]), (e) => isNoRows(e) && (e as DbError).code === "NO_ROWS");
  await assert.rejects(db.one("SELECT user_id FROM users WHERE user_id < $1", [3]), (e) => isTooManyRows(e));
  assert.deepEqual(await db.one("SELECT user_id, email FROM users WHERE user_id = $1", [1]), { user_id: 1, email: "coach.aaron@example.test" });
});

test("maybeOne:0 列 → null、多列 → TOO_MANY_ROWS(與 supabase-js maybeSingle 一致)", async () => {
  assert.equal(await db.maybeOne("SELECT 1 FROM users WHERE user_id = $1", [-1]), null);
  await assert.rejects(db.maybeOne("SELECT user_id FROM users"), (e) => isTooManyRows(e));
});

test("count 回 number;many 回陣列;query 回 rowCount", async () => {
  const n = await db.count("SELECT count(*) FROM users WHERE deleted_at IS NULL");
  assert.equal(typeof n, "number");
  assert.ok(n >= 10);
  const rows = await db.many("SELECT user_id FROM users WHERE user_id = ANY($1::int[]) ORDER BY user_id", [[1, 2, 99]]);
  assert.deepEqual(rows, [{ user_id: 1 }, { user_id: 2 }]);
  assert.deepEqual(await db.many("SELECT user_id FROM users WHERE user_id = ANY($1::int[])", [[]]), [], "空陣列 = 0 列(同 PostgREST in.())");
});

test("PG 錯誤:code = SQLSTATE、message 是 PG 原文;壞輸入判斷", async () => {
  await assert.rejects(db.tx(async (t) => {
    await t.query("INSERT INTO admin_whitelist (email) VALUES ($1)", ["coach.aaron@example.test"]);
  }), (e) => isUniqueViolation(e) && (e as DbError).code === "23505" && /duplicate key value/.test((e as Error).message));
  await assert.rejects(db.one("SELECT * FROM chat_conversations WHERE id = $1", ["not-a-uuid"]), (e) => isBadInput(e) && (e as DbError).code === "22P02");
  assert.equal(await badInputAsNull(db.maybeOne("SELECT * FROM chat_conversations WHERE id = $1", ["not-a-uuid"])), null);
});

test("參數:undefined 丟錯、物件要 db.json()、Date 轉 ISO", async () => {
  await assert.rejects(db.query("SELECT $1::int", [undefined]), (e) => (e as DbError).code === "USAGE");
  await assert.rejects(db.query("SELECT $1::jsonb", [{ a: 1 }]), (e) => (e as DbError).code === "USAGE");
  assert.deepEqual((await db.one<{ v: unknown }>("SELECT $1::jsonb AS v", [db.json([1, { a: 2 }])])).v, [1, { a: 2 }]);
  const d = new Date("2026-11-21T03:04:05.123Z");
  assert.equal((await db.one<{ v: string }>("SELECT $1::timestamptz AS v", [d])).v, "2026-11-21T03:04:05.123+00:00");
  assert.equal((await db.one<{ v: string }>("SELECT $1::timestamp AS v", [d])).v, "2026-11-21T03:04:05.123", "無時區欄存 UTC 牆上時間");
});

test("tx:COMMIT / ROLLBACK;fn 自己丟的錯原樣往外", async () => {
  class Biz extends Error {}
  await assert.rejects(db.tx(async (t) => {
    await t.query("UPDATE users SET display_name = 'tx-test' WHERE user_id = 4");
    throw new Biz("業務錯誤");
  }), (e) => e instanceof Biz);
  assert.equal((await db.one<{ display_name: string | null }>("SELECT display_name FROM users WHERE user_id = 4")).display_name, null, "已回滾");
  const out = await db.tx(async (t) => (await t.one<{ n: number }>("SELECT count(*)::int AS n FROM users")).n);
  assert.ok(out > 0);
});

test("多筆 insert:json_populate_recordset(缺鍵 → NULL,同 postgrest-js defaultToNull)", async () => {
  class Rollback extends Error {}
  let rows: Array<{ label: string; sub: string | null }> = [];
  await assert.rejects(db.tx(async (t) => {
    rows = await t.many(
      `INSERT INTO marquee_items (type, label, sub)
       SELECT type, label, sub FROM json_populate_recordset(null::marquee_items, $1::json)
       RETURNING label, sub`,
      [db.json([{ type: "cert", label: "a", sub: "x" }, { type: "stat", label: "b" }])],
    );
    throw new Rollback();
  }), (e) => e instanceof Rollback);
  assert.deepEqual(rows, [{ label: "a", sub: "x" }, { label: "b", sub: null }]);
});

test("session:TimeZone=UTC、statement_timeout 生效", async () => {
  assert.equal((await db.one<{ tz: string }>("SELECT current_setting('TimeZone') AS tz")).tz, "UTC");
  assert.equal((await db.one<{ t: string }>("SELECT current_setting('statement_timeout') AS t")).t, "15s");
});

test("helpers:白名單識別字、排序、LIKE 跳脫、range", () => {
  assert.equal(sqlIdent("courses", ["courses", "articles"]), '"courses"');
  assert.throws(() => sqlIdent("users; drop", ["courses"]));
  assert.equal(orderBy("x", { newest: "created_at DESC, id" }, "newest"), "created_at DESC, id");
  assert.equal(likePattern("50%_off\\"), "%50\\%\\_off\\\\%");
  assert.deepEqual(rangeToLimit(0, 19), { limit: 20, offset: 0 });
  assert.deepEqual(rangeToLimit(20, 39), { limit: 20, offset: 20 });
  assert.deepEqual(rangeToLimit(NaN, NaN), { limit: 0, offset: 0 }, "?limit=abc → 0 列(同 PostgREST)");
  assert.deepEqual(rangeToLimit(-20, -1), { limit: 0, offset: 0 }, "?page=0 → 0 列(同 PostgREST)");
});
