-- =====================================================================
-- freeze-cloud.sql — **切換日才用**:凍結 Supabase(撤掉網站角色對 public 表的寫入權)。只由 cutover.sh freeze 執行。
-- 可行性(2026-11-21 演練以 catalog 查證,沒有實際執行):public 51 張表 + 1 view 的擁有者都是 postgres,
--   anon / authenticated / service_role 的權限授權者也都是 postgres,postgres 對每張表都有 GRANT OPTION
--   → postgres 以擁有者身分 REVOKE 有效;解凍 = unfreeze-cloud.sql 把同樣的權限 GRANT 回去。
-- 範圍:只擋 public 的 INSERT / UPDATE / DELETE / TRUNCATE(Vercel 舊部署、舊 App 的寫入會失敗);讀取照常。
--   不擋 Storage 上傳(Storage API 用 supabase_storage_admin 寫 storage.objects)→ 舊部署若上傳,只會在雲端留孤兒檔。
-- =====================================================================
\set ON_ERROR_STOP on
BEGIN;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON ALL TABLES IN SCHEMA public FROM anon, authenticated, service_role;
-- 驗證:三個角色對 public 已沒有任何寫入權
SELECT count(*) AS still_writable
  FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace, unnest(ARRAY['anon', 'authenticated', 'service_role']) r
 WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p')
   AND (has_table_privilege(r, c.oid, 'INSERT') OR has_table_privilege(r, c.oid, 'UPDATE') OR has_table_privilege(r, c.oid, 'DELETE'));
COMMIT;
