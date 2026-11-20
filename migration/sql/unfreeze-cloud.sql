-- =====================================================================
-- unfreeze-cloud.sql — 回退用:把 freeze-cloud.sql 撤掉的寫入權 GRANT 回去(cutover.sh unfreeze)。
-- 原狀(11-21 catalog):anon / authenticated / service_role 對 public 全部表都有 arwdDxtm(授權者 postgres)。
-- =====================================================================
\set ON_ERROR_STOP on
BEGIN;
GRANT INSERT, UPDATE, DELETE, TRUNCATE ON ALL TABLES IN SCHEMA public TO anon, authenticated, service_role;
SELECT count(*) AS writable_tables
  FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
 WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p') AND has_table_privilege('service_role', c.oid, 'INSERT');
COMMIT;
