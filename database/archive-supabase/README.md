# archive-supabase — Supabase 時期的 schema 與 migration(**不再執行**)

2026-11 搬到純 PostgreSQL(plans/66 方案 A)後封存。保留只為了看歷史:

- `schema.sql`、`migrations/*.sql`:當年人工貼進 Supabase SQL Editor 的檔案。**不完整**(缺 `users` 等 4 張只在雲端的表、
  有雲端不存在的 `course_packages`…,編號 `001_*`、`002_*` 重複),也含 Supabase 專屬物件(RLS policy、`auth.uid()`、storage bucket)。
- 現在的結構以 **`database/migrations-pg/`** 為準:`0000_baseline.sql` = 雲端真實結構去掉 Supabase 物件(`dev/scripts/make-baseline.sh` 產生),
  之後的變更一律新增編號檔,由 `backend/db/migrate.ts` 套用(`docs/schema-migration.md`)。
- `database/scripts/seed_*.mjs`(用 supabase-js 的一次性種子腳本,早已執行過)已刪除,git 歷史可查。
