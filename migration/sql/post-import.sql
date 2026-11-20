-- =====================================================================
-- post-import.sql — 匯入後把目標收斂成「純 PG」(冪等;以 aaron_migrate = aaron_owner 身分跑)
--
-- import.sh 已用清單過濾掉 POLICY / ROW SECURITY / is_admin() / users_auth_id_fkey,這支是**保險**:
--   1. 任何殘留的 policy 刪掉、所有 public 表 RLS 關閉且不 FORCE
--      (只刪 policy 不關 RLS → 非擁有者(aaron_app)會看不到任何列,plans/66 §A.6.3)
--   2. ANALYZE(還原後統計是空的)
-- 結構稽核在 audit-target.sql(不改東西,只檢查)。
-- =====================================================================
\set ON_ERROR_STOP on
BEGIN;
DO $$
DECLARE r record;
BEGIN
  FOR r IN SELECT p.polname, c.relname FROM pg_policy p JOIN pg_class c ON c.oid = p.polrelid
           JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' LOOP
    EXECUTE format('DROP POLICY %I ON public.%I', r.polname, r.relname);
    RAISE NOTICE '刪除殘留 policy %.%', r.relname, r.polname;
  END LOOP;
  FOR r IN SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
           WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p') AND (c.relrowsecurity OR c.relforcerowsecurity) LOOP
    EXECUTE format('ALTER TABLE public.%I DISABLE ROW LEVEL SECURITY, NO FORCE ROW LEVEL SECURITY', r.relname);
    RAISE NOTICE '關閉 RLS:%', r.relname;
  END LOOP;
END $$;
COMMIT;
-- 只 ANALYZE public 的表(非 superuser 對整庫 ANALYZE 會對系統表印權限警告)
SELECT format('ANALYZE public.%I', relname) FROM pg_class WHERE relnamespace = 'public'::regnamespace AND relkind IN ('r', 'p') ORDER BY 1 \gexec
