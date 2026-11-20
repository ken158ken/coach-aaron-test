/**
 * db 模組的型別一致性測試(對真 PG 18 + PostgREST 14 對照環境跑)。
 *
 *   cd backend && npm run test:db        # 需要 dev 對照環境已起(dev/scripts/up.sh)
 *
 * 三層證明「db.* 取回的 JS 值 = 舊程式從 PostgREST 拿到的 JS 值」:
 *   A. 型別矩陣:每種型別的代表值與邊界值,`db.one("SELECT <expr> AS v")` 必須等於 `JSON.parse(to_json(<expr>))`
 *   B. 全部真實表:cand 每張表 `SELECT *`(依主鍵)→ 與 PostgREST(oracle)`GET /<表>?select=*&order=<主鍵>` 的回應
 *      **JSON 字串逐字相同**(含鍵順序)
 *   C. 嵌入形狀:規範 §5 的標準寫法(to_jsonb / jsonb_agg / coalesce '[]')與 PostgREST 嵌入輸出逐字相同
 */
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { db } from "../index.js";
import { devEnv, pgrst, rawCand } from "../../__contract__/lib/devenv.js";

devEnv(); // 設定 DATABASE_URL 指向 cand(aaron_app_dev)

after(async () => {
  await db.close();
  await rawCand.end();
});

const MATRIX: Array<[string, string]> = [
  ["int2", "32767::int2"],
  ["int4", "(-2147483648)::int4"],
  ["int8 小", "42::int8"],
  ["int8 2^53-1", "9007199254740991::int8"],
  ["int8 超過 2^53(兩邊同樣失準)", "9223372036854775807::int8"],
  ["numeric(10,2)", "1990.00::numeric(10,2)"],
  ["numeric .50", "1590.50::numeric(10,2)"],
  ["numeric(3,2)", "4.75::numeric(3,2)"],
  ["numeric 負", "(-0.01)::numeric"],
  ["numeric 大", "12345678901234567890.123456789::numeric"],
  ["float8", "0.1::float8"],
  ["float8 1e-7", "1e-7::float8"],
  ["float4", "0.1::float4"],
  ["bool", "true"],
  ["text 含引號與換行", "E'a\"b\\\\c\\n中文'::text"],
  ["varchar", "'abc'::varchar(10)"],
  ["uuid", "'00000000-0000-4000-8000-000000000001'::uuid"],
  ["timestamptz 微秒", "'2026-11-21 03:04:05.123456+00'::timestamptz"],
  ["timestamptz 整秒", "'2026-11-21 03:04:05+00'::timestamptz"],
  ["timestamptz 台北時間輸入", "'2026-11-21 08:00:00+08'::timestamptz"],
  ["timestamptz 毫秒尾 0", "'2026-11-21 03:04:05.100+00'::timestamptz"],
  ["timestamp 微秒", "'2026-11-21 03:04:05.000001'::timestamp"],
  ["timestamp 整秒", "'2026-01-01 00:00:00'::timestamp"],
  ["date", "'2026-11-21'::date"],
  ["time", "'23:59:59'::time"],
  ["timetz", "'03:04:05+08'::timetz"],
  ["interval", "'1 day 02:03:04'::interval"],
  ["jsonb 巢狀", `'{"b": 1, "a": [1, 2.50, {"z": null}], "big": 9007199254740993}'::jsonb`],
  ["json 保留原文", `'{"b":1,"a":2}'::json`],
  ["text[]", "ARRAY['a', NULL, '中']::text[]"],
  ["int4[]", "ARRAY[1, 2, NULL]::int4[]"],
  ["int8[]", "ARRAY[1, 9007199254740991]::int8[]"],
  ["numeric[]", "ARRAY[1.50, 2]::numeric[]"],
  ["timestamptz[]", "ARRAY['2026-11-21 03:04:05.5+00']::timestamptz[]"],
  ["timestamp[]", "ARRAY['2026-11-21 03:04:05.5']::timestamp[]"],
  ["date[]", "ARRAY['2026-11-21']::date[]"],
  ["二維 int8[]", "ARRAY[[1, 2], [3, 4]]::int8[]"],
  ["null int8", "NULL::int8"],
  ["null timestamptz", "NULL::timestamptz"],
  ["timestamptz infinity", "'infinity'::timestamptz"],
];

test("A. 型別矩陣:db 取值 = JSON.parse(to_json(值))", async () => {
  for (const [name, expr] of MATRIX) {
    const viaDb = (await db.one<{ v: unknown }>(`SELECT ${expr} AS v`)).v;
    const { rows } = await rawCand.query(`SELECT to_json(${expr})::text AS j`);
    const viaJson = JSON.parse(rows[0].j);
    assert.deepStrictEqual(viaDb, viaJson, `${name}: db=${JSON.stringify(viaDb)} json=${JSON.stringify(viaJson)}`);
  }
});

test("B. 每張表 SELECT * 與 PostgREST 回應逐字相同", async () => {
  const tables = await rawCand.query<{ t: string; pk: string | null }>(`
    SELECT c.relname AS t,
           (SELECT string_agg(a.attname, ',' ORDER BY array_position(i.indkey, a.attnum))
              FROM pg_index i JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = ANY(i.indkey)
             WHERE i.indrelid = c.oid AND i.indisprimary) AS pk
      FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = 'public' AND c.relkind IN ('r', 'v') ORDER BY 1`);
  assert.ok(tables.rows.length >= 52, `表 + view 應有 52 個,實際 ${tables.rows.length}`);
  let checked = 0;
  for (const { t, pk } of tables.rows) {
    // view 沒有主鍵:用全部欄位排序(兩邊同樣規則)
    const cols = pk ? pk.split(",") : (await rawCand.query(`SELECT attname FROM pg_attribute WHERE attrelid = 'public.${t}'::regclass AND attnum > 0 AND NOT attisdropped ORDER BY attnum`)).rows.map((r) => r.attname as string);
    const orderSql = cols.map((c) => `"${c}"`).join(", ");
    const mine = await db.many(`SELECT * FROM public."${t}" ORDER BY ${orderSql} LIMIT 1000`);
    const theirs = await pgrst(`/${t}?select=*&order=${cols.map((c) => `${c}.asc`).join(",")}`);
    assert.equal(theirs.status, 200, `${t}: PostgREST ${theirs.status} ${theirs.text.slice(0, 200)}`);
    // W6:cand 的自家檔案網址在 build-db 時已改寫成新網址(oracle 仍是舊網址)→ 只把這個前綴換回來再逐字比(型別 / 形狀照樣全比)
    const mineText = JSON.stringify(mine).split("https://aaron-coach.example.test/media/").join("https://contractref.supabase.co/storage/v1/object/public/");
    assert.equal(mineText, JSON.stringify(JSON.parse(theirs.text)), `${t}: 與 PostgREST 不一致`);
    checked++;
  }
  assert.ok(checked >= 52);
});

test("C. 嵌入的標準寫法與 PostgREST 逐字相同", async () => {
  // 多對一(依外鍵欄位提示)+ 一對多 + 兩層巢狀(admin.ts:326 的形狀)
  // 注意:PostgREST 對無 order 的嵌入陣列不保證順序(實際是實體順序);這裡的假資料 order_item_id 與實體順序一致,
  // 所以標準寫法的 ORDER BY oi.order_item_id 會得到同樣結果。端點對照測試則把無序嵌入列入白名單後排序再比。
  const mine = await db.many(`
    SELECT o.*,
           (SELECT to_jsonb(u) FROM (SELECT display_name, email FROM users WHERE users.user_id = o.user_id) u) AS users,
           coalesce((SELECT jsonb_agg(i) FROM (
               SELECT oi.*, (SELECT to_jsonb(c) FROM (SELECT course_title FROM courses WHERE courses.course_id = oi.course_id) c) AS courses
                 FROM order_items oi WHERE oi.order_id = o.order_id ORDER BY oi.order_item_id) i), '[]'::jsonb) AS order_items
      FROM orders o ORDER BY o.created_at DESC, o.order_id LIMIT 20 OFFSET 0`);
  const theirs = await pgrst(`/orders?select=*,users:user_id(display_name,email),order_items(*,courses:course_id(course_title))&order=created_at.desc,order_id.asc&offset=0&limit=20`);
  assert.equal(JSON.stringify(mine), JSON.stringify(JSON.parse(theirs.text)));

  // !inner + 對子表過濾 + 子表 count(export.ts:42 的形狀)
  const mine2 = await db.many(`
    SELECT c.id, c.type, c.title, c.created_at,
           (SELECT jsonb_agg(p) FROM (SELECT user_id FROM chat_participants WHERE conversation_id = c.id AND user_id = $1) p) AS chat_participants,
           coalesce((SELECT jsonb_agg(m) FROM (SELECT count(*) AS count FROM chat_messages WHERE conversation_id = c.id) m), '[]'::jsonb) AS chat_messages
      FROM chat_conversations c
     WHERE EXISTS (SELECT 1 FROM chat_participants WHERE conversation_id = c.id AND user_id = $1)
     ORDER BY c.created_at DESC, c.id`, [3]);
  const theirs2 = await pgrst(`/chat_conversations?select=id,type,title,created_at,chat_participants!inner(user_id),chat_messages(count)&chat_participants.user_id=eq.3&order=created_at.desc,id.asc`);
  assert.equal(JSON.stringify(mine2), JSON.stringify(JSON.parse(theirs2.text)));
});
