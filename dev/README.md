# dev/ — 純 PG 改寫的本機開發 / 對照環境(拋棄式)

只綁 `127.0.0.1`、不接任何正式 docker 網路、資料全是假的。**PostgREST 只在這裡當「標準答案」,絕不進正式架構。**

```bash
bash dev/scripts/up.sh        # 起 PG 18 + PostgREST 14(第一次會產生 dev/.env 隨機密碼,0600,不進 git);重跑 = 重建資料庫
bash dev/scripts/reset.sh     # 資料還原到快照(秒級)
bash dev/scripts/down.sh      # 整組刪除(容器 + volume)
cd backend && npm run test:db # db 模組:型別 / 介面 / 與 PostgREST 逐字比對
cd backend && npm run contract            # 對照測試(OLD vs NEW),報表 dev/out/contract-latest.{md,json,html}
cd backend && npm run test:realtime       # 即時通訊(SSE / NOTIFY):單元 + 兩個後端行程的藍綠 / 安全整合測試(埠 = CONTRACT_PORT_BASE + 40~47)
cd frontend && npm run test:realtime      # 前端即時連線用戶端(借用 backend 的 tsx,frontend 不必 npm ci)
cd backend && npm run verify -- --fresh --repeat 5   # 全套驗收:重建 → tsc → 單元測試 → check:db → runner ×5 → api-js / oauth 比對
```

## 對照 runner 的能力(2026-11-21 整合後)

案例欄位的完整說明在 `docs/SQL-改寫規範.md` §8.1;這裡是速查。

| 需求 | 寫法 |
|---|---|
| 會寫資料庫 | `write: true`(案例前還原快照、案例後比整庫差異;案例後也一律還原,讀取案例不受 no-op UPDATE 改變實體列序影響) |
| 新列主鍵是隨機 uuid | 不用做任何事:整表比對**與列順序無關**(依正規化內容排序後逐列嚴格比) |
| 某個資料庫欄位是隨機 / 依時間(`Date.now()`、bcrypt、`Math.random()`) | `ignoreColumns: [{ column: "表.欄", reason }]`(只刪那一欄) |
| `Promise.all` 一次寫多筆通知 | `...PARALLEL_NOTIFICATIONS`(`lib/define.ts`;忽略 notifications.id 與廣播 payload id、副作用不比先後) |
| 其他副作用無序 / 要忽略某路徑 | `effects: { unordered: { reason }, ignore: [{ path: "$.detail…", reason }] }` |
| 上傳檔案 | `multipart: { fields: { kind: "thumb" }, files: [{ field: "file", filename: "a.png", contentType: "image/png", data: { base64: "…" } }] }` |
| 回應本體的無序陣列 / 隨機欄位 | `unordered` / `ignore`(路徑語法 `$.a[*].b`) |
| 預期不同(修掉既有 bug) | `knownDiff: { id: "KD-xx", reason }`(`docs/SQL-改寫規範.md` §9) |
| 本體要帶「本站檔案網址」(W6) | 寫 `@@MEDIA@@<bucket>/<路徑>`,runner 換成各邊前綴;檔案系統最終狀態自動逐檔比(種子 `dev/fixtures/media/`,`docs/檔案儲存.md` §7) |

證明比對沒有被放鬆:
- `cd backend && npm run test:contract-lib`(`__contract__/lib/__tests__/compare.test.ts`:改一欄 / 多一列 / 重複列 / uuid 對應錯 / id 配錯 / 時間差 > 5 秒 / 型別 / 鍵順序都要抓到)
- `npm run contract -- --file chat --case 建群組 --tamper-cand "UPDATE chat_conversations SET title = title || 'x' WHERE created_at > now() - interval '1 minute'"` → 該案例必須 ✗

- `npm run contract -- --case W6 --tamper-media touch`(或 `flip`)→ 動到檔案的案例必須 ✗(檔案系統比對沒放鬆)

檔案儲存(W6)另有 `cd backend && npm run test:storage`(路徑安全、`/media` 供應、KD-12 / KD-13、切換日工具;`npm run verify` 會一起跑)。

全套 runner 打不到的兩支另有比對工具(`npm run verify` 會一起跑):`__contract__/tools/api-js-compare.ts`(api/*.js)、`__contract__/tools/oauth-compare.ts`(utils/oauth.ts 直接呼叫)。

真資料唯讀對照(W9):`bash migration/realdata-contract.sh up|run|down`——沿用這裡的 compose,但設定檔由 `DEV_ENV_FILE` 指到 `~/aaron-coach-migration/drill/contract-real.env`(專案名 `DEV_PROJECT=aaron-mig-real`、埠 56232 起),runner 報表由 `CONTRACT_OUT_DIR` 指到 `~/aaron-coach-migration/reports/`(含真實資料,不留在 repo);runner 旗標 `--real --readonly --redact`(`backend/__contract__/run.ts` 開頭)。

平行改寫:每個 worktree 用不同的 `DEV_SLOT`(0–4;四組改寫已於 2026-11-21 合併,slot 1–4 已 `down.sh` 清除,目前只用 slot 0),第一次 `DEV_SLOT=N bash dev/scripts/up.sh` 寫進該 worktree 的 `dev/.env`,compose 專案名(`aaron-pg-devN`)與所有埠(+N×100)自動錯開。

## 組成

| 元件 | 埠(slot 0) | 用途 |
|---|---|---|
| `pg`(postgres:18,Debian) | 55432 | 三個庫:`aaron_ref`(樣板)、`oracle`(標準答案,保留 RLS / policy / Supabase stub,與雲端同)、`cand`(候選:RLS 關、沒有 Supabase 物件 = 正式架構;網站角色 `aaron_app_dev` 只有 DML) |
| `postgrest`(v14.18) | 55433 | → oracle;舊程式(supabase-js)的後端 = 標準答案 |
| `postgrest-cand`(v14.18) | 55435 | → cand;**過渡期**:NEW 裡還沒改寫的檔仍用 supabase-js,讓它們也落在 cand |
| 對照 runner 起的行程 | 55441 / 55442(OLD / NEW 後端)、55451 / 55452(假 Supabase 閘道) | 跑完即關 |

PostgREST 版本:Supabase 雲端 2025-12 起推送 v14(changelog「Data API upgrade to PostgREST v14」),之後沒有 v15/v16 的公告 → 取 v14 最新小版 14.18。雲端實際小版本待 W9 從 API 根路徑確認。

## schema 從哪來

`schema/01-cloud-public-schema-20261121.sql` = **雲端真實 public 結構**(主 session 2026-11-21 以 `pg_dump --schema-only --no-owner --no-privileges` 匯出;只有結構、沒有資料;51 張表 + 1 個 view = information_schema 看到的 52 個;**含雲端的 47 條 COMMENT**——W9 起保留,讓 cand 與切換日 `migration/import.sh` 建出來的結構逐行相同,`migration/schema-diff.sh` 驗證,見 `docs/資料搬移.md` §4)。由 `scripts/extract-cloud-schema.sh` 從完整 dump 擷取 public 部分(auth / storage / realtime 等 Supabase 內部 schema 不收進 git)。

載入順序(`scripts/build-db.sh`):`00-supabase-stubs.sql`(角色 anon/authenticated/service_role/authenticator、`auth.uid()/email()/jwt()`、`auth.users(id)`、storage 表)→ `01-cloud-public-schema-*.sql` → 假資料(`fixtures/10-*.sql`、`database/seed.sql`、`database/test_data_rich.sql`、`fixtures/2*.sql`、各組的 `fixtures/3*.sql`)→ `80-grants-and-snapshot.sql`(授權、`_dev.reset()` / `fingerprint()` / `dump_table()`)→ 複製成 oracle / cand → cand 再跑 `90-cand-strip-supabase.sql`。

**雲端 schema 又變了**(有人在 SQL Editor 改東西)→ 主 session 重新匯出完整 dump 後:
```bash
bash dev/scripts/extract-cloud-schema.sh /path/to/supabase-full-schema-YYYYMMDD.sql   # 產生 schema/01-cloud-public-schema-YYYYMMDD.sql
bash dev/scripts/up.sh                                                                # build-db 取日期最新的一份
cd backend && npm run test:db && npm run contract && node --import tsx __contract__/tools/probe-selects.ts
```
(這三步不連 Supabase;真資料演練是 W9,另行處理。)

### repo 的 database/schema.sql + migrations 為什麼不用

與雲端對照(2026-11-21):repo 缺 `users`、`admin_whitelist`、`user_auth_tokens`、`homepage_banners` 四張表的 DDL;有雲端**不存在**的 `course_packages`、`package_courses`、`user_packages`、`order_items.package_id / item_type`(程式沒用到);缺雲端有的 `courses.course_banner_url`、`articles.article_banner_url`(程式有用);migration 038 依賴雲端既有資料。→ 以雲端為準。

### 「推定的三張表」與真實結構的比較(推定版已刪,留紀錄)

開工時沒有雲端 dump,先從程式碼與 `database/DATABASE_SCHEMA_REFERENCE.md` 推定;拿到真實結構後改用真實的。推定與實際的差別:

| 表 | 推定對的 | 推定錯 / 漏的(實際) |
|---|---|---|
| `users` | 主鍵、auth_id UNIQUE、email UNIQUE、各時間欄為無時區 timestamp、軟刪除欄 | **沒有 `name` 欄**(推定有,依據是 bookings.ts 選了它 → 其實是既有 bug KD-04);`username` 有 UNIQUE 且 varchar(50);`password_hash` NOT NULL;`phone_number` 有 UNIQUE;`auth_id` 有外鍵 → `auth.users(id)` ON DELETE CASCADE |
| `admin_whitelist` | email 可為 NULL 且 UNIQUE、phone_number UNIQUE、display_name | 有 CHECK `email_or_phone`;`added_by` 有外鍵 → users |
| `user_auth_tokens` | 主鍵 token_id、user_id | 欄位完全不同:`token_type`、`token_value`、`provider`、`last_used_at`(文件過時);user_id NOT NULL + 外鍵 CASCADE。程式沒有讀寫這張表 |
| `homepage_banners`(第四張,migration 009 才發現) | `background_url` | 主鍵叫 `banner_id`;另有 banner_type、title/subtitle/slides/swiper 的 jsonb 設定等 13 欄 |

## 假資料

`fixtures/10-fake-users.sql`(12 個使用者、4 筆白名單;身分對照見 `backend/__contract__/lib/define.ts` 的 `IDENTITIES`)、`fixtures/20-fake-data.sql`(其餘 40+ 張表:嵌入、count / 分頁用的 30+ 列表、null、UTC 午夜前後與微秒時間、bigint / numeric / 陣列 / jsonb / double)。全部虛構,email 一律 `@example.test`。各組補資料:新增 `fixtures/3N-<組>-*.sql`,不改既有列。

## Supabase 專屬物件的處理

| 物件 | oracle(標準答案) | cand / 正式架構 |
|---|---|---|
| RLS + 72 條 policy、`is_admin()` | 保留(與雲端相同;service_role 繞過,實際用不到) | 全部移除、RLS 關閉(plans/66 §A.6.3) |
| `auth.uid()/email()/jwt()`、`auth.users` | 最小 stub | 不存在;`users.auth_id` 外鍵移除、欄位保留 |
| anon / authenticated / service_role / authenticator | 有(PostgREST 用) | 不授權(service_role 只在過渡期給 postgrest-cand) |
