-- =====================================================================
-- 90 — 候選庫(cand):移除所有 Supabase 專屬物件,變成正式架構(方案 A)的樣子
--
-- plans/66 §A.6.3:RLS policy 全部捨棄 + 關閉 RLS(只刪 policy 不關 RLS → 非擁有者角色看不到任何列);
-- is_admin() 捨棄(只被 policy 用);users.auth_id → auth.users 的外鍵移除(欄位保留);
-- auth / storage / extensions stub schema 移除;Supabase 角色不授權。
-- 網站角色 aaron_app_dev:只有 DML + 序列,沒有 DDL / TRUNCATE / BYPASSRLS(比照 §A.6.4 aaron_app)。
-- 這是 dev 版;正式庫的角色與權限由 W1 建立。
-- =====================================================================
DO $$
DECLARE r record;
BEGIN
  FOR r IN SELECT schemaname, tablename, policyname FROM pg_policies WHERE schemaname = 'public' LOOP
    EXECUTE format('DROP POLICY %I ON %I.%I', r.policyname, r.schemaname, r.tablename);
  END LOOP;
  FOR r IN SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
           WHERE n.nspname = 'public' AND c.relkind = 'r' AND c.relrowsecurity LOOP
    EXECUTE format('ALTER TABLE public.%I DISABLE ROW LEVEL SECURITY', r.relname);
  END LOOP;
END $$;

ALTER TABLE public.users DROP CONSTRAINT IF EXISTS users_auth_id_fkey;
DROP FUNCTION IF EXISTS public.is_admin();
DROP FUNCTION IF EXISTS public.is_admin(text);
DROP SCHEMA IF EXISTS auth CASCADE;
DROP SCHEMA IF EXISTS storage CASCADE;
DROP SCHEMA IF EXISTS extensions CASCADE;

REVOKE ALL ON ALL TABLES IN SCHEMA public FROM anon, authenticated;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM anon, authenticated;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA public FROM anon, authenticated;
REVOKE USAGE ON SCHEMA public FROM anon, authenticated;
-- service_role 的授權**暫時保留**:只給 compose 的 postgrest-cand(過渡期:NEW 裡還沒改寫的 supabase-js 呼叫
-- 落在 cand)。正式架構沒有這個角色;全部改寫完後這段可刪(scripts/check-db-calls.mjs --strict 通過時)。

GRANT USAGE ON SCHEMA public TO aaron_app_dev;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO aaron_app_dev;
GRANT USAGE, SELECT, UPDATE ON ALL SEQUENCES IN SCHEMA public TO aaron_app_dev;
-- 驗證:不得殘留任何引用 auth./storage./extensions. 的物件(build-db.sh 會檢查)
