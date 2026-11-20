# SQL 改寫規範(supabase-js → 參數化 SQL)

> 分支 `pure-pg`。依據:plans/66(方案 A 純 PostgreSQL)+ 使用者 2026-11-21 決定「**全部改成真正的 SQL**,程式裡不再有 `.from().select()`」。
> 本文件是改寫者的**唯一標準**。遇到本文件沒涵蓋的寫法:**停下來回報**(格式見 `docs/改寫分工.md` §5),不要自創。
> 本文件裡標「實測」的行為,都在對照環境(PG 18.7 + PostgREST 14.18 + postgrest-js 2.91.1)跑過;重現方式附在各節。

目錄:§0 一頁速查 · §1 環境與指令 · §2 型別與 JSON 形狀(為什麼不用管)· §3 讀取 · §4 錯誤處理 · §5 關聯嵌入 · §6 寫入 · §7 動態條件 / 動態識別字 · §8 對照測試案例 · §9 刻意差異與既有 bug · §10 不在這次範圍 · §11 審查清單

---

## 0. 一頁速查

```ts
import { db, patchSet, rangeToLimit, likePattern, sqlIdent, badInputAsNull, isUniqueViolation } from "../db/index.js";
```

| supabase-js | SQL 標準寫法 | 取值 |
|---|---|---|
| `.select("a, b")` | `SELECT a, b FROM t` | `db.many()` → `T[]` |
| `.select("*")` | `SELECT * FROM t` | |
| `.select("x:col")`(改名) | `SELECT col AS x` | |
| `.eq(c, v)` / `.neq` | `c = $1` / `c <> $1` | |
| `.gt .gte .lt .lte` | `> >= < <=` | |
| `.is(c, null)` / `.not(c, "is", null)` | `c IS NULL` / `c IS NOT NULL` | |
| `.is(c, true)` | `c IS TRUE` | |
| `.in(c, arr)` | `c = ANY($1::int[])`(**必須標陣列型別**) | 空陣列 → 0 列(同 PostgREST) |
| `.contains(c, arr)`(陣列) | `c @> $1::text[]` | |
| `.ilike(c, "%x%")` | `c ILIKE $1`,值用 `likePattern(x)` | §7.3 |
| `.or("a.ilike.%x%,b.ilike.%x%")` | `(a ILIKE $1 OR b ILIKE $1)` | §7.3 |
| `.order(c, {ascending:false})` | `ORDER BY c DESC`(多個 `.order` 依序逗號串) | §3.5 |
| `.limit(n)` | `LIMIT n`(字面)或 `LIMIT $k` | |
| `.range(from, to)` | `LIMIT $k OFFSET $m`,`rangeToLimit(from, to)` | §3.4 |
| `.single()` | `db.one()`(0 列 / 多列 → throw) | §4 |
| `.maybeSingle()` | `db.maybeOne()`(0 列 → null;多列 → throw) | §4 |
| `{count:"exact", head:true}` | `db.count("SELECT count(*) FROM t WHERE …")` | §3.3 |
| `{count:"exact"}` + 資料 | 兩條 SQL:資料 + `count(*)`(**同一組 WHERE 常數**) | §3.3 |
| 嵌入 `rel(...)` | `to_jsonb` / `jsonb_agg` 子查詢 | §5 |
| `.insert(obj).select().single()` | `INSERT … RETURNING *` + `db.one()` | §6.1 |
| `.insert([…])` | `INSERT … SELECT … FROM json_populate_recordset(null::t, $1::json)` | §6.1 |
| `.update(patch).eq(…)` | `UPDATE t SET ${set.sql} WHERE …`,`set = patchSet(patch, 白名單, k)` | §6.2 |
| `.upsert(obj, {onConflict:"a,b"})` | `INSERT … ON CONFLICT (a, b) DO UPDATE SET 給的欄 = EXCLUDED.欄` | §6.3 |
| `.delete().eq(…)` | `DELETE FROM t WHERE …` | §6.4 |
| `if (error) …` | `try { … } catch (e) { … }` | §4 |
| `error.code === "23505"` | `isUniqueViolation(e)` | §4 |

**鐵律**
1. SQL 一律**字面**寫在呼叫處,或同檔**全大寫**具名常數(`const ORDERS_LIST_SQL = \`…\``)。
2. 值一律 `$1, $2…` 參數。SQL 字串裡**只准**插入:全大寫常數、`patchSet(...)` 的 `.sql`、`sqlIdent / sqlIdentList / orderBy` 的回傳值。`node scripts/check-db-calls.mjs` 會擋其他任何插值 / 字串相加。
3. 不寫查詢建構器、不寫 `.from()` 風格的包裝、不在 `backend/db/` 以外新增共用資料存取工具。需要新工具 → 回報。
4. 回應的 JSON(狀態碼、鍵、鍵順序、值、型別)必須與改寫前**相同**;唯一例外是 §9 列出的刻意差異。

---

## 1. 環境與指令

| 做什麼 | 指令(都在 repo 根目錄 `~/aaron-coach-pg`) |
|---|---|
| 起對照環境(第一次 / 重建) | `bash dev/scripts/up.sh` |
| 資料還原到快照(手動實驗後) | `bash dev/scripts/reset.sh` |
| 整組刪除 | `bash dev/scripts/down.sh` |
| db 模組單元測試 | `cd backend && npm run test:db` |
| 對照測試(全部 / 某檔 / 某路徑 / 某案例) | `cd backend && npm run contract [-- --file chat] [-- --route /api/chat] [-- --case 分頁]` |
| 端點涵蓋率 / 缺哪些 | `npm run contract -- --coverage --missing` |
| 改寫進度 + SQL 拼接檢查 | `npm run check:db`(= `node ../scripts/check-db-calls.mjs`) |
| 列出某檔每一條查詢鏈 | `node scripts/check-db-calls.mjs --chains routes/chat.ts --root dev/.baseline` |
| 看 PostgREST 實際跑的 SQL(標準答案) | `docker compose -f dev/compose.yml --env-file dev/.env logs pg --since 1m \| grep -A2 "execute"` |
| TypeScript 編譯 | `cd backend && npx tsc --noEmit -p .` |

對照環境:PG `127.0.0.1:55432`(三個庫:`aaron_ref` 樣板、`oracle` 標準答案、`cand` 候選)、PostgREST `127.0.0.1:55433`(→ oracle)與 `:55435`(→ cand,過渡期給 NEW 裡還沒改寫的檔)。密碼在 `dev/.env`(0600,不進 git)。schema = 雲端真實 public 結構(`dev/schema/01-cloud-public-schema-20261121.sql`),資料全是假的(`dev/fixtures/`)。

---

## 2. 型別與 JSON 形狀:**db 模組已經處理,改寫者不要自己轉**

`db.*` 取回的值,與舊程式從 PostgREST 拿到(supabase-js `JSON.parse`)的值**逐位元相同**——已由 `npm run test:db` 對 52 個表 / view 全部欄位、與 PostgREST 回應**逐字比對**驗證。

| 型別 | JS 值 | 例 |
|---|---|---|
| int2/int4/int8/serial/bigserial | number | `42` |
| numeric / decimal | number | `1990.00` → `1990`、`1590.50` → `1590.5` |
| float8 / double | number | |
| timestamptz | 字串 | `"2026-11-21T03:04:05.123456+00:00"` |
| timestamp(無時區) | 字串 | `"2026-11-21T03:04:05.123456"` |
| date / time / timetz / interval | 字串(PG 原文) | `"2026-11-21"`、`"03:04:05+08"` |
| json / jsonb | 物件 / 陣列 | |
| 陣列(text[]、int8[]、numeric[]…) | JS 陣列,元素同上規則 | `note_pages.ancestors` → `[1, 2]` |
| uuid / text / bool | 字串 / boolean | |

**禁止**:在 SELECT 裡 `::text`、`to_char()`、`round()` 之類「為了格式」的轉換;在 JS 裡 `new Date(row.x).toISOString()` 重新格式化;`Number(row.price)`(已經是 number)。原程式怎麼用欄位值,就照原樣用。

前提(db 模組保證,不要動):連線 `TimeZone=UTC`(雲端也是 UTC,實測)。

### 2.1 實測紀錄(PostgREST 14 + postgrest-js 2.91;重現:`node --import tsx __contract__/tools/postgrest-edge-cases.ts` 與 `postgrest-range-edge-cases.mts`)

| 情況 | 舊行為(實測) | 新寫法要做到 |
|---|---|---|
| `.single()` 0 列 | 406 `PGRST116`「The result contains 0 rows」 | `db.one` throw `NO_ROWS` |
| `.single()` 多列 | 406 `PGRST116` | `db.one` throw `TOO_MANY_ROWS` |
| `.maybeSingle()` 多列 | 406 `PGRST116`(在 supabase-js 端報) | `db.maybeOne` throw `TOO_MANY_ROWS` |
| 空 PATCH(`.update({})`)+ `.select().single()` | 不更新、回 0 列 → `PGRST116` | `patchSet` 回 null → 照「0 列」處理 |
| 空 PATCH 不接 select | 204、無錯 | 不執行 SQL,視為成功 |
| `.update()` 對 0 列 + `.single()` | `PGRST116` | `db.one` throw |
| `count:"exact"` + offset 超過總數 | **416 `PGRST103`** → 舊程式多半 500 | 回空清單(刻意差異 **KD-03**) |
| `.range(NaN, NaN)`(如 `?limit=abc`)、負數 | 206、`[]`、count 照算 | `rangeToLimit` 回 `{limit:0, offset:0}` |
| `.in(c, [])` | `[]` | `= ANY('{}')` → 0 列 |
| `.eq(c, null)` | 比對字串 `'null'` → 通常 0 列 | `c = $1`(null)→ 0 列;要找 NULL 用 `IS NULL` |
| `.eq(c, undefined)` | 送字串 `"undefined"` → 整數欄 22P02 | db 直接 throw `USAGE`(KD-07) |
| uuid 欄給非 uuid | 400 `22P02` | throw `22P02`(`isBadInput`) |
| 陣列 insert 某列缺鍵 | 缺的欄補 **NULL**(不是預設值),NOT NULL 欄 → `23502` | §6.1 `json_populate_recordset` |
| 無 order 的一對多嵌入 | 順序未定義(實際 = 實體順序) | 可加 `ORDER BY 主鍵`,對照案例列 `unordered` |
| 嵌入的鍵順序 | 嵌入是 **jsonb**(`json_agg(...)::jsonb`、`row_to_json(...)::jsonb`)→ 鍵依 jsonb 規則排序 | 嵌入一律 `to_jsonb` / `jsonb_agg`(§5) |
| 頂層的鍵順序 | 依 select 清單;`*` = 表欄位順序 | SELECT 清單照抄原 select 字串的順序 |
| 嵌入 / 頂層的列數上限 | max-rows = 1000(頂層與每個嵌入各自 `LIMIT 1000`) | 不保留(KD-06),見 §3.6 |
| ilike 樣式裡的 `*` | 萬用字元(= `%`) | 參數化後是字面(KD-02) |

---

## 3. 讀取

### 3.1 基本形

```ts
// 改前
const { data, error } = await supabaseAdmin
  .from("marquee_items").select("id, type, icon, label, sub, sort_order")
  .eq("is_active", true).order("type", { ascending: true }).order("sort_order", { ascending: true });
if (error) throw error;
res.json(data || []);

// 改後
const rows = await db.many(
  `SELECT id, type, icon, label, sub, sort_order
     FROM marquee_items
    WHERE is_active = true
    ORDER BY type ASC, sort_order ASC`,
);
res.json(rows);
```

- 程式碼裡寫死的常數(`true`、`'published'`)可以直接寫在 SQL 裡;**來自變數的值一律參數**。
- `select("*")` → `SELECT *`;`select()`(寫入後無參數)→ `RETURNING *`。
- 改名 `name:username` → `username AS name`;順序照原字串。
- `data || []`、`data?.map` 之類的防呆可以拿掉(`db.many` 永遠回陣列),也可以留著。

### 3.2 單筆

| 原寫法 | 原語意 | 新寫法 |
|---|---|---|
| `.single()` 然後 `if (error) throw error` | 0/多列 → 500 | `await db.one(…)`(throw 給外層 catch) |
| `.single()` 然後 `if (error \|\| !data) → 404` | 0 列、**壞輸入(22P02)**、DB 錯誤都 → 404 | `const row = await badInputAsNull(db.maybeOne(…)); if (!row) → 404`(DB 連線錯誤 → 500,見 §4.3) |
| `.maybeSingle()` 然後 `if (!data) → 404` | 0 列 → 404 | `db.maybeOne` + `if (!row)` |
| `.maybeSingle()` 且忽略 error | 錯誤 = 當作沒有 | 依 §4.2 判斷 |

**陷阱**:`.single()` 0 列是**錯誤**、`maybeOne` 0 列是 **null**。挑哪個取決於原程式在錯誤分支做什麼,不是取決於原本用 single 還是 maybeSingle。

### 3.3 count

```ts
// 只要筆數(head: true)
const { count } = await supabaseAdmin.from("admin_whitelist").select("*", { count: "exact", head: true }).eq("is_active", true);
// →
const count = await db.count(`SELECT count(*) FROM admin_whitelist WHERE is_active = true`);
```

資料 + 總數(`{count:"exact"}` 搭 `.range()`):**兩條 SQL,共用同一個 WHERE 常數**,用 `Promise.all` 並行。count 不受 LIMIT/OFFSET 影響(與 PostgREST 相同)。

```ts
const USERS_LIST_WHERE = `deleted_at IS NULL
  AND ($1::text IS NULL OR email ILIKE $1 OR username ILIKE $1 OR display_name ILIKE $1)`;
const [data, count] = await Promise.all([
  db.many(`SELECT … FROM users WHERE ${USERS_LIST_WHERE} ORDER BY created_at DESC LIMIT $2 OFFSET $3`, [pattern, take, skip]),
  db.count(`SELECT count(*) FROM users WHERE ${USERS_LIST_WHERE}`, [pattern]),
]);
```

- `!inner` 嵌入會過濾父列 → count 的 WHERE 也要有同一個 `EXISTS`(§5.3)。
- 不要用 `count(*) OVER ()`:0 列時拿不到總數(PostgREST 0 列仍回總數)。

### 3.4 分頁 `.range(from, to)`

```ts
const { limit: take, offset: skip } = rangeToLimit(offset, offset + Number(limit) - 1);  // 原本傳給 .range() 的兩個值原封不動
… LIMIT $2 OFFSET $3 …, [..., take, skip]
```
`rangeToLimit` 已對齊 PostgREST 對 NaN / 負數 / 小數的實測行為(§2.1)。超過最後一頁 → 空清單(KD-03)。

### 3.5 排序

- `.order("c")`(預設 ascending)→ `ORDER BY c ASC`;`{ascending:false}` → `DESC`。PostgREST 沒給 nullsFirst 時**不加** NULLS 子句 → PG 預設(ASC 時 NULL 在後、DESC 時 NULL 在前),SQL 也**不要加**。
- 多個 `.order()` 依呼叫順序逗號串接。
- 原本沒有 order 的查詢:可以照樣不加;若要穩定,在最後加主鍵(`ORDER BY …, id`),對照案例若因此出現順序差異 → 在案例的 `unordered` 寫理由(表示原本就是不確定順序)。
- 文字排序依資料庫 collation(雲端 `en_US.UTF-8`,實測;對照環境同)。

### 3.6 1000 列上限(KD-06)

PostgREST 預設最多回 1000 列(頂層與每個嵌入各自)。新程式**不截**。改寫時:
- 原查詢有 `.limit()` / `.range()` → 照抄,不影響。
- 原查詢**沒有**上限、且表會一直長(`traffic_events`、`notifications`、`chat_messages`、`lp_leads`、`whispers`、`note_pages`)→ 在 SQL 加 `LIMIT 1000` 並註解「保留 PostgREST 預設上限」;其他表不加。
- `imageCron.ts` 自己分頁 1000 一頁(`REF_PAGE_SIZE`)→ 照抄 `LIMIT/OFFSET`。

### 3.7 view

`vw_lp_project_resolved_fields` 與一般表一樣查。直接查,沒有嵌入(landing.ts:213、:407);landing.ts:181/397 的 `lp_templates(...)` 不是 view 嵌入,見 §5.5。

---

## 4. 錯誤處理

### 4.1 型別

`db.*` 失敗一律 **throw `DbError`**(`backend/db/errors.ts`):

| `e.code` | 意思 | 判斷函式 |
|---|---|---|
| SQLSTATE(5 碼) | PG 錯誤,與舊 `error.code` 相同字串;`e.message` 也是 PG 原文 | `isUniqueViolation`(23505)、`isForeignKeyViolation`(23503)、`isUndefinedColumn`(42703)、`isUndefinedTable`(42P01)、`isBadInput`(22P02/22007/22008/22003) |
| `NO_ROWS` | `db.one` 0 列(取代 PGRST116) | `isNoRows` |
| `TOO_MANY_ROWS` | `db.one`/`maybeOne` 多列 | `isTooManyRows` |
| `TIMEOUT` / `57014` | 取連線逾時 / statement_timeout(15 秒) | `e.kind === "timeout"` |
| `CONNECTION` | 連不上 | `e.kind === "connection"` |
| `USAGE` | 呼叫端寫錯(undefined 參數、物件沒包 `db.json`…) | — |

`utils/selectWithFallback.ts` 的 `isUndefinedColumn / isUndefinedTable` 對 `DbError` 照樣有效(看 `code`),**不用改**;PGRST204/205 分支變死碼,留著無害。

### 4.2 對應方式(照原程式的錯誤分支做什麼來選)

| 原程式 | 新程式 |
|---|---|
| `if (error) throw error;`(外層 catch 回 500) | 直接 `await db.…`,讓它 throw 到同一個外層 catch |
| `if (error) { res.status(500).json({…}); return; }`(沒有外層 try) | 包一層 `try { … } catch (e) { 同樣的 500 回應 }`;**回應本體逐字照抄** |
| `if (error) { if (error.code === "23505") → 400; throw error; }` | `try { … } catch (e) { if (isUniqueViolation(e)) → 400; throw e; }`(範例:`admin.ts` POST /whitelist) |
| `if (error \|\| !data) → 404` | `badInputAsNull(db.maybeOne(…))` + `if (!row) → 404` |
| `const { data } = await …`(**不看 error**) | 看原程式「拿到 null 之後」會怎樣:①會繼續正常回應(例如權限檢查失敗就當沒權限、通知寄失敗就算了)→ `try/catch` 把錯誤當成 null / 空陣列,保留舊行為(範例:`middleware/auth.ts`、`coachAuth.ts`);②只是偷懶沒寫 → 讓它 throw(錯誤路徑變 500,屬於可接受的改善,對照測試在正常資料下看不出差別) |
| `logger.error(…, { error: error.message })` | `e instanceof Error ? e.message : String(e)`;`DbError` 有 `.message / .code / .detail / .hint`(舊的 `details` 也有別名) |

### 4.3 刻意不追求一致的錯誤路徑

資料庫連不上、逾時這類**基礎設施錯誤**:舊程式有時把它當成「查不到」(404 / false),新程式一律以 4.2 的規則處理即可,不必刻意模仿。對照測試在正常狀態下驗不到這條路徑。

---

## 5. 關聯嵌入(28 處)—— 統一寫法

**規則**:嵌入一律用**相關子查詢**,多對一用 `to_jsonb`、一對多用 `jsonb_agg` + `coalesce(…, '[]'::jsonb)`。不要用 `LEFT JOIN` + `GROUP BY`(會把父列重複 / 打亂 count)、不要用 `json_build_object` / `row_to_json`(鍵順序會跟 PostgREST 不同)。

為什麼是 jsonb:PostgREST 14 的嵌入就是 `json_agg(...)::jsonb` / `row_to_json(...)::jsonb`(實測 SQL,§1 的 log 指令看得到),jsonb 會把鍵排序(先比長度再比位元組)——用 `to_jsonb` / `jsonb_agg` 自動得到**同一個鍵順序**,不用手排。已由 `db/__tests__/types.test.ts` C 段逐字驗證。

### 5.1 多對一(依表名或外鍵欄位提示)

```ts
// .select("*, users:author_id (display_name, avatar_url)")            ← articles.ts:151
SELECT a.*,
       (SELECT to_jsonb(x) FROM (
          SELECT users.display_name, users.avatar_url FROM users WHERE users.user_id = a.author_id
        ) x) AS users
  FROM articles a WHERE …
```
- 別名 = 冒號前的名字(`users:author_id(…)` → `users`;`user:users(…)` → `user`;沒有冒號 → 表名)。
- 沒有對應列 → `null`(子查詢 0 列,`to_jsonb` 不會執行)。
- 嵌入欄位改名 `name:username` → 子查詢裡 `username AS name`。
- 嵌入 `*` → `SELECT child.* FROM …`。
- 外鍵方向看 `dev/schema/01-cloud-public-schema-*.sql` 的 `FOREIGN KEY`;同一對表有兩條外鍵時,原字串一定有 `!fk名` 或欄位提示——照它選。

### 5.2 一對多 + 巢狀(admin.ts 原 L326,已改寫,照抄這個形)

```sql
-- *, users:user_id (display_name, email), order_items ( *, courses:course_id (course_title) )
SELECT o.*,
       (SELECT to_jsonb(u) FROM (SELECT users.display_name, users.email FROM users WHERE users.user_id = o.user_id) u) AS users,
       coalesce((SELECT jsonb_agg(i) FROM (
          SELECT oi.*,
                 (SELECT to_jsonb(c) FROM (SELECT courses.course_title FROM courses WHERE courses.course_id = oi.course_id) c) AS courses
            FROM order_items oi
           WHERE oi.order_id = o.order_id
        ) i), '[]'::jsonb) AS order_items
  FROM orders o
 WHERE ($1::text IS NULL OR o.status = $1)
 ORDER BY o.created_at DESC
 LIMIT $2 OFFSET $3
```
- 一對多沒有子列 → `[]`(一定要 `coalesce`)。
- 子陣列順序:原本沒有 order → 可加 `ORDER BY 主鍵`(放在內層子查詢),對照案例 `unordered: [{ path: "$.orders[*].order_items", reason: "…" }]`。

### 5.3 `!inner` 與「對嵌入欄位過濾」(chat.ts:212、export.ts:42)

PostgREST 規則(實測):
- 對嵌入欄位的過濾(`.eq("chat_participants.user_id", x)`)**只過濾子陣列**;
- 加 `!inner` 時,**子陣列為空的父列被濾掉**(含 count)。
- 兩者合用 = 「只回有這個使用者參與的對話,且子陣列只含該使用者那一列」。

```sql
-- select("id, type, title, created_at, chat_participants!inner(user_id), chat_messages(count)")
--   .eq("chat_participants.user_id", userId)
SELECT c.id, c.type, c.title, c.created_at,
       (SELECT jsonb_agg(p) FROM (
          SELECT user_id FROM chat_participants WHERE conversation_id = c.id AND user_id = $1
        ) p) AS chat_participants,                                  -- !inner:不需要 coalesce,EXISTS 保證非空
       coalesce((SELECT jsonb_agg(m) FROM (
          SELECT count(*) AS count FROM chat_messages WHERE conversation_id = c.id
        ) m), '[]'::jsonb) AS chat_messages                         -- rel(count) → [{"count": n}]
  FROM chat_conversations c
 WHERE EXISTS (SELECT 1 FROM chat_participants WHERE conversation_id = c.id AND user_id = $1)
 ORDER BY c.created_at DESC
```
- 多對一 `!inner`(`user:users!inner(…)`)→ 同樣用 `EXISTS`(或 `WHERE 子查詢 IS NOT NULL`)過濾父列。
- count 查詢要帶同一個 `EXISTS`。

### 5.4 子表 count `rel(count)`

結果形狀是**陣列**:`[{"count": 35}]`(不是數字)。寫法如上 `jsonb_agg` 包 `SELECT count(*) AS count`,它永遠有一列,所以不會是 `[]`。

### 5.5 landing.ts:181 / :397(規劃書原本寫成「對 view 的嵌入」——實際**不是**)

查證:兩處都是 `lp_projects` 嵌入 `lp_templates(…)`(外鍵 `lp_projects.template_id → lp_templates.id`),是普通的多對一,照 §5.1 寫;`lp_templates(*)` → 子查詢 `SELECT lp_templates.*`。`vw_lp_project_resolved_fields`(landing.ts:213、:407)是直接查 view、沒有嵌入,照 §3 寫。

---

## 6. 寫入

### 6.1 insert

```ts
// 單筆 + 回傳
const row = await db.one(
  `INSERT INTO marquee_items (type, icon, label, sub, sort_order, is_active)
   VALUES ($1, $2, $3, $4, $5, true) RETURNING *`,
  [type, icon || "", label.trim(), sub || "", sortOrder ?? 0],
);
```
- **欄位清單 = 原物件的鍵**(順序隨意)。`RETURNING` 欄位照原 `.select("…")`;無參數 `.select()` → `RETURNING *`。
- **undefined 的陷阱**:原物件裡值是 `undefined` 的鍵,supabase-js 會丟掉 → 該欄用**資料庫預設值**。新寫法:①預設值是 NULL 的欄 → 傳 `x ?? null`;②預設值不是 NULL(`is_active DEFAULT true`、`sort_order DEFAULT 0`、`content DEFAULT ''`…)→ 傳 `x === undefined ? <同樣的預設值> : x`,並註解「= 欄位預設值」;預設值用 `dev/schema/01-cloud-public-schema-*.sql` 查。不確定 → 回報。
- 多筆(陣列)insert:**缺鍵補 NULL**(postgrest-js `defaultToNull`,實測),用 PG 自己的轉換:
  ```sql
  INSERT INTO notifications (user_id, type, title, body, link)
  SELECT user_id, type, title, body, link FROM json_populate_recordset(null::notifications, $1::json)
  RETURNING *
  ```
  參數 `[db.json(rows)]`;欄位清單 = 所有列的鍵聯集。
- jsonb 欄位的值 → `db.json(v)` + SQL `$n::jsonb`(直接傳物件 db 會 throw,避免 pg 把 JS 陣列轉成 PG 陣列文字)。text[] / int[] 欄位 → 直接傳 JS 陣列。
- 時間:原程式用 JS 算的(`new Date().toISOString()`)→ **照樣用 JS 算、當參數傳**;不要換成 SQL `now()`(兩者語意相同,但保持一致比較好審)。原本靠欄位預設值的 → 不要傳。

### 6.2 update(部分更新)

```ts
const MARQUEE_PATCH_COLS = ["type", "icon", "label", "sub", "sort_order", "is_active"] as const;  // 同檔常數

const set = patchSet(updateData, MARQUEE_PATCH_COLS, 2);      // $1 留給 WHERE 的 id
if (!set) throw new Error("…沒有任何欄位");                     // 空 PATCH:原本 .select().single() → PGRST116 → 500
const row = await db.one(`UPDATE marquee_items SET ${set.sql} WHERE id = $1 RETURNING *`, [id, ...set.values]);
```
- `patchSet` 略過 `undefined`(= supabase-js),`null` 照寫 NULL。白名單 = 原 `updateData` 可能出現的鍵(看原程式的 `if (x !== undefined) updateData.x = …`)。
- 空 PATCH:原本**不接** `.select()` → 舊行為是成功(204)→ `if (set) await db.query(…)`,沒有就跳過。
- 固定欄位的 update(`.update({ is_active: false })`)不需要 `patchSet`,直接寫 `SET is_active = false`。
- 原本 `.update().eq()…` 沒有 `.select()` → `db.query`(不要 RETURNING)。`.select()` 無 single → `RETURNING …` + `db.many`。
- updated_at 由 trigger 處理的表(22 個 trigger)不要自己寫 updated_at;原程式有自己寫(`updated_at: new Date().toISOString()`)→ 照寫。
- **一定要有 WHERE**。原程式沒有過濾條件的 update/delete → 回報。

### 6.3 upsert

```sql
-- .upsert({ user_id, course_id, show_price }, { onConflict: "user_id,course_id" })
INSERT INTO user_course_price_visibility (user_id, course_id, show_price) VALUES ($1, $2, $3)
ON CONFLICT (user_id, course_id) DO UPDATE
  SET user_id = EXCLUDED.user_id, course_id = EXCLUDED.course_id, show_price = EXCLUDED.show_price
```
- `DO UPDATE SET` = **原物件給的每一欄** `= EXCLUDED.欄`(PostgREST 就是這樣,含衝突鍵本身)。
- 沒有 `onConflict` → 用主鍵(`ON CONFLICT (主鍵)`)。
- 本站沒有 `ignoreDuplicates`(有的話 = `DO NOTHING`)。
- 陣列 upsert → §6.1 的 `json_populate_recordset` + `ON CONFLICT`。

### 6.4 delete

`.delete().eq("id", id)` → `db.query("DELETE FROM t WHERE id = $1", [id])`;接 `.select()` → `RETURNING …`。0 列不是錯誤(舊行為也是成功)。

### 6.5 交易

原程式沒有交易。多步寫入(例如 notes 搬移子樹、建立對話 + 成員)**可以**改用 `db.tx(async (t) => { … })`——這是改善,不改變正常路徑的結果;交易內只能用 `t.*`。單步寫入不要包交易。

---

## 7. 動態條件 / 動態識別字

### 7.1 條件式追加過濾(15 條動態鏈)—— 用「可為 NULL 的參數」,SQL 保持字面

```ts
// 改前
let q = supabaseAdmin.from("bookings").select("…").eq("coach_id", coachId).in("status", statuses).order("start_at");
if (req.query.from) q = q.gte("start_at", String(req.query.from));
if (req.query.to)   q = q.lte("start_at", String(req.query.to));

// 改後
const rows = await db.many(
  `SELECT … FROM bookings b
    WHERE b.coach_id = $1
      AND b.status = ANY($2::text[])
      AND ($3::timestamptz IS NULL OR b.start_at >= $3)
      AND ($4::timestamptz IS NULL OR b.start_at <= $4)
    ORDER BY b.start_at ASC`,
  [coachId, statuses, req.query.from ? String(req.query.from) : null, req.query.to ? String(req.query.to) : null],
);
```
- 參數的「有 / 沒有」判斷**照抄原 JS 條件**(`if (x)` → 空字串也算沒有;`if (x !== undefined)` → 空字串算有)。
- `$n` 出現在 `IS NULL` 時**必須標型別**(`$3::timestamptz`、`$1::text`、`$2::int[]`),否則 PG 報「could not determine data type」。
- 不要用字串拼 WHERE。

### 7.2 動態表名 / 欄位名(`imageCron.ts` 3 處、動態 select 34 處)

識別字不能當參數 → 用白名單工具,白名單寫死在呼叫處(通常就是原本的設定常數):
```ts
const TABLES = REFERENCE_SOURCES.map((s) => s.table);                     // 原本的設定陣列
const cols = sqlIdentList(source.columns, ALL_REF_COLUMNS);
const rows = await db.many(`SELECT ${cols} FROM ${sqlIdent(source.table, TABLES)} LIMIT $1 OFFSET $2`, [take, skip]);
```
`select` 字串若只是從**程式內常數**組出來(`selectWithFallback` 的 full / legacy 欄位清單、`aeoFields.ts`)→ 改成全大寫常數字串直接插入。值來自 req → 不准。

動態排序:`orderBy(req.query.sort, { newest: "created_at DESC, id", title: "course_title ASC" }, "newest")`。

### 7.3 `.or()` 過濾字串(7 處)與 ilike

```ts
// .or(`email.ilike.%${s}%,username.ilike.%${s}%,display_name.ilike.%${s}%`)
const pattern = safeSearch ? likePattern(safeSearch) : null;     // likePattern 跳脫 % _ \,前後加 %
… AND ($1::text IS NULL OR email ILIKE $1 OR username ILIKE $1 OR display_name ILIKE $1)
```
- 原有的 `sanitizeSearchQuery()` 保留(它移除 `% _ , ( )` 等);`likePattern` 再保險一次。
- PostgREST ilike 樣式裡的 `*` 是萬用字元,參數化後是字面 → **KD-02**,不用模仿。
- `.or()` 裡混其他運算子(`status.eq.x,…`)→ 照語意寫成 `(status = $1 OR …)`;看不懂的 → 回報。

---

## 8. 對照測試案例

### 8.1 怎麼加一個案例(每改一個檔都要補該檔全部端點)

在 `backend/__contract__/cases/<路由檔名>.ts`(沒有就新建;`file` 名稱 = 路由檔名):

```ts
import { defineCases } from "../lib/define.js";
export default defineCases("chat", [
  { name: "對話列表(會員)", as: "member", method: "GET", path: "/api/chat/conversations" },
  { name: "傳訊息", as: "member", method: "POST", path: "/api/chat/conversations/00000000-0000-4000-8000-000000000001/messages",
    body: { content: "hi" }, write: true },
  { name: "訂單列表", as: "admin", method: "GET", path: "/api/admin/orders",
    unordered: [{ path: "$.orders[*].order_items", reason: "嵌入沒有 order" }] },
]);
```

| 欄位 | 說明 |
|---|---|
| `as` | `guest`(預設)/ `member`(user 3,資料最多)/ `member2`(user 5)/ `empty`(user 4,沒資料)/ `coach`(user 1,教練 + 管理員)/ `admin`(user 2,管理員非教練)。JWT 由 runner 用測試密鑰自簽 |
| `write` | 會寫資料庫。runner 在案例前把兩邊還原到快照,案例後比**整庫差異**。漏標會被抓出來(報表警告「讀取案例卻改了資料」) |
| `headers` | 例:cron `{ authorization: "Bearer contract-cron-secret-0123456789abcdef" }` |
| `unordered` / `ignore` | 只用在真的無序 / 真的隨機的欄位,**每條都要寫 reason**;審查會看 |
| `knownDiff` | 預期不同(§9 的 KD 編號)。報表列為「≈ 刻意差異」 |

**每個端點至少**:一個正常路徑(有資料)、一個權限 / 不存在 / 壞輸入、會寫的端點一個寫入案例;有分頁 / 篩選 / 搜尋參數的,各一個。案例需要的資料不夠 → 在 `dev/fixtures/` 新增 `3x-<檔名>.sql`(假資料、`@example.test`),重跑 `bash dev/scripts/up.sh`。**不改**別組已有的 fixture 列(會改到別組的預期結果);只新增。

### 8.2 跑與讀報表

`npm run contract -- --file chat` → 終端機每案一行(✓ 通過 / ✗ 失敗 / ≈ 刻意差異 / ? 刻意差異尚未出現),失敗印前 5 筆差異(`--verbose` 印 30 筆)。完整報表 `dev/out/contract-latest.md`(另有 .json / .html)。OLD / NEW 兩個後端的 log 在 `dev/out/old.log`、`new.log`。

「⚠ 兩邊都 500」= 案例沒打到正常路徑,或碰到既有 bug(§9)→ 調整案例或回報,不要放著。

### 8.3 比對規則(`__contract__/lib/compare.ts`)

嚴格比對:HTTP 狀態碼、`content-type / cache-control / location / content-disposition / retry-after`、set-cookie 名稱、JSON 本體(值、型別、**物件鍵順序**)、Storage / Realtime 呼叫(經假閘道記錄)、寫入的表與寫入後的整列內容。只有三種正規化:①執行當下產生的時間(兩邊都晚於開始、相差 ≤ 5 秒)視為相同 ②新產生的 uuid 依出現順序編號 ③JWT 字串。其餘一律逐字。

### 8.4 OLD / NEW 是什麼

- OLD = 改寫前的原始碼(`dev/.baseline`,`git merge-base HEAD origin/main` 的 worktree)→ supabase-js → 假閘道 → PostgREST 14 → `oracle` 庫(保留 RLS / policy,與雲端相同)。
- NEW = 工作目錄 → `db` → `cand` 庫(RLS 關閉、沒有 Supabase 物件 = 正式架構);**還沒改寫的檔**仍經 supabase-js → `postgrest-cand` → `cand`,所以改到一半也能跑全套。
- 兩邊同一份資料、同一組 JWT_SECRET / CRON_SECRET、同一個時區(刻意設 `Asia/Taipei`,確保不依賴容器時區)、對外連線全擋(Resend / LINE / Google / Loom 一律失敗,兩邊一樣)。

---

## 9. 刻意差異(KD)與既有 bug

**預設做法**(使用者已同意 search.ts 用這個做法,其他既有 bug 比照):改寫時**順手修掉**,對照案例標 `knownDiff`,報表列為刻意差異。修法不明確的 → 回報。

| 編號 | 位置 | 舊行為 | 新行為 | 狀態 |
|---|---|---|---|---|
| KD-01 | `routes/search.ts` 4 條 | 查不存在的欄位(`courses.id/title/description/thumbnail_url`、`articles.id/title/excerpt/slug/cover_image`、`courses(title)`、`articles(title, slug)`)→ 錯誤被吞、**永遠空結果**(雲端 schema 實測) | 改成真實欄位(`course_id/course_title/course_description/course_thumbnail_url`、`article_id/article_title/article_description/article_slug/article_thumbnail_url`…),回應的 JSON 鍵維持原程式組出來的形狀 | 第 2 組 |
| KD-02 | 所有 `ilike` / `.or(ilike)` | 樣式裡的 `*` 是萬用字元 | 字面 `*` | 已實作(admin.ts) |
| KD-03 | 所有 `count:"exact"` + `.range()` | offset 超過總數 → PostgREST 416 → 舊程式 500 | 200 + 空清單 + 正確 total | 已實作(admin.ts);各組照做 |
| KD-04 | `routes/bookings.ts:432、:465、:521` | 嵌入 / 選取 `users.name`,雲端 users **沒有 name 欄**(實測)→ 教練「全部預約」「待審」**永遠 500**;核准預約時取名稱失敗(退回 email) | `username AS name`(沿用 chat.ts `name:username` 的慣例) | 第 1 組 |
| KD-05 | `routes/export.ts:42、:112` | 選 `chat_conversations.name`,雲端欄位叫 **title** → 「匯出我的對話」**永遠 500** | `title AS name` | 第 1 組 |
| KD-06 | 沒有上限的查詢 | PostgREST 最多 1000 列(頂層與每個嵌入) | 不截;會長大的表補 `LIMIT 1000`(§3.6) | 各組 |
| KD-07 | 參數是 `undefined` | 送字串 `"undefined"`(整數欄 22P02、文字欄比對 "undefined") | `db` throw `USAGE` → 走錯誤分支 | db 模組 |

`__contract__/tools/probe-selects.ts` 會把基準版每條字面值 select 丟給 PostgREST 試跑,列出在雲端 schema 上會失敗的查詢(目前就是上表 KD-01/04/05 的 9 條)。寫入類(insert/update 的欄位名)無法這樣靜態試跑 → 靠對照案例的寫入路徑。

---

## 10. 不在這次改寫範圍(原樣留著)

- **Storage**(`supabaseAdmin.storage.from(…)…`,約 22 處)與 **Realtime**(`supabaseAdmin.channel(…)`,2 處):另有工作包 W5 / W6。這些呼叫**原封不動**,所以這些檔的 `import { supabaseAdmin } from "../config/supabase.js"` 也要留著(只拿來用 storage / channel)。對照測試經假閘道記錄這些呼叫,兩邊要一樣。
- `backend/config/supabase.ts`、`utils/env.ts` 的 SUPABASE_* 檢查、`package.json` 的 `@supabase/supabase-js`:W7 收尾時才拿掉。
- 前端、Android App、部署(`~/aaron-coach`)。

---

## 11. 審查清單(每個檔 commit 前自查)

- [ ] `npm run check:db`:該檔 from 鏈 = 0、SQL 安全檢查 0 問題
- [ ] `npx tsc --noEmit -p .` 通過
- [ ] `npm run contract -- --file <檔>`:0 失敗;該檔端點涵蓋率 100%(`--coverage --missing`)
- [ ] 每個 `unordered` / `ignore` / `knownDiff` 都有理由
- [ ] 沒有新增 `backend/db/` 以外的共用資料存取工具;沒有改別組的檔
- [ ] 保留原檔的換行格式(CRLF 的檔維持 CRLF:`file backend/routes/x.ts` 看)
- [ ] 錯誤分支的回應本體逐字照抄
