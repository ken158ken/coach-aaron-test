# schema migration(純 PostgreSQL 之後的結構變更)

> plans/66 §A.6.5。取代「人工把 SQL 貼進 Supabase SQL Editor」。工具 `backend/db/migrate.ts`(零新相依,只用 `pg`)。

## 1. 檔案

`database/migrations-pg/NNNN_小寫名稱.sql`,四位數編號只增不減。

| 檔 | 內容 |
|---|---|
| `0000_baseline.sql` | 起始結構 = 雲端真實 public schema 去掉 Supabase 物件(= 對照環境 cand = `migration/import.sh` 匯入真資料後的結構,`migration/schema-diff.sh` 0 差異)。`dev/scripts/make-baseline.sh` 產生,**不要手改**;檔頭有 `structure-fingerprint`(public schema 的欄位 / 約束 / 索引 / trigger / 函式 / view / 序列 / 註解雜湊) |
| `0001_…` 起 | 之後的結構變更(第一批:修既有問題需要的結構變更,見 `docs/既有問題清單.md`) |

舊的 `database/schema.sql`、`database/migrations/*.sql` 已封存到 `database/archive-supabase/`(不再執行)。

## 2. 指令

```bash
# 對照環境(拋棄式;以 postgres 跑要加 --allow-role postgres)
cd backend && DATABASE_URL=… node --import tsx db/migrate.ts status
# 正式(部署映像內;只用 aaron_migrate 角色,連線字串 ~/.config/aaron-coach/migrate.env,不進 aaron-web 的 .env)
docker run --rm --network aaron-db-net --env-file ~/.config/aaron-coach/migrate.env aaron-coach/web:<tag> node backend/dist/db/migrate.js status
```

| 指令 | 做什麼 |
|---|---|
| `status` | 每個檔是否已套用(`✓` 套用、`B` baseline 登記、`·` 未套用),checksum 不同會標出 |
| `up [--dry-run]` | 依編號套用未套用的檔;每檔一個交易(檔案第一行 `-- migrate:no-transaction` 才不包);重跑 = 不動 |
| `baseline [--dry-run]` | **切換日用**:資料由 `pg_dump` 匯入、結構已在 → 先比對結構指紋 = `0000_baseline.sql` 記錄的指紋,相同才把 0000 登記為 baseline(不執行) |
| `verify` | 已套用的檔 checksum 都沒變、沒有插隊;只有 baseline 時另比結構指紋 |
| `fingerprint` | 印目前結構指紋 |

結束碼:0 成功 / 1 執行失敗(該檔已回滾、沒有登記)/ 2 用法錯誤 / 3 狀態不一致(checksum 變了、插隊、指紋不符、角色不對、匯入的庫沒先 baseline 就 up)。

## 3. 規則

- **已套用的檔不可改**(checksum 變了 → `up` / `verify` 中止);要改就新增下一號。
- **向後相容**:藍綠換版時新舊版程式同時在線 → 先加欄位 / 放寬約束,舊程式不用之後再刪。刪約束(例如 0001)屬放寬,安全。
- 只用 `aaron_migrate`(登入即 `SET ROLE aaron_owner` → 新物件歸 `aaron_owner`,`aaron_app` 經 default privileges 自動拿到 CRUD)。工具會檢查 `session_user`。
- 紀錄表 `aaron_migrations.schema_migrations`(獨立 schema;`aaron_app` 只有 SELECT,給 `/healthz?deep=1` 顯示版本)。
- `pg_advisory_lock` 防兩個 migrate 同時跑。
- 檔內的 `SET`(baseline 有 `set_config('search_path', '', false)`)每檔結束後 `RESET ALL`,不影響下一檔。

## 4. 什麼時候跑

| 時機 | 做法 |
|---|---|
| 切換日 | `migration/cutover.sh` 的 `baseline` 步驟:匯入 → verify → `migrate baseline` → `migrate up`(套 0001…) |
| 平常換版 | autodeploy 起 green 之前用新映像 `migrate up`(`~/aaron-coach/scripts/autodeploy.sh`,部署 repo `pure-pg` 分支);失敗 → 不換版 |
| 對照環境 | `dev/scripts/build-db.sh`:cand 匯入後 `baseline` + `up`(oracle 不套用 = 雲端原狀) |

## 5. 驗證

- `backend/db/__tests__/migrate.test.ts`(`npm run test:db`):空庫 up 後結構 = cand、重跑冪等、只准 aaron_migrate、改檔 / 缺檔 → 3、匯入的庫 baseline 比指紋、指紋不同拒絕、失敗整檔回滾。
- `bash dev/scripts/make-baseline.sh --check`(`npm run verify`):repo 裡的 baseline 仍等於「雲端 schema + strip」現在產生的結果。
