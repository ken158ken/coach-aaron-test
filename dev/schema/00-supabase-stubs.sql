-- =====================================================================
-- 00 — Supabase 專屬物件的「最小 stub」(只為了讓雲端 public schema(01-cloud-public-schema-*.sql)能載入)
--
-- ⚠️ 只存在於拋棄式對照環境。正式架構(方案 A 純 PG)**不搬** RLS / policy / auth.* / storage.*
--    (plans/66 §A.6.3)。候選庫(cand)在載入後由 90-cand-strip-supabase.sql 全部移除。
--
-- 內容:
--   * 角色 anon / authenticated / service_role(BYPASSRLS)/ authenticator —— 與 Supabase 同名同語意,
--     只給 oracle(PostgREST 標準答案)用。角色是叢集層級,由 build-db.sh 以 superuser 先建好
--     (見 build-db.sh 開頭);這支只做 schema 內物件。
--   * auth.uid() / auth.email() / auth.role() / auth.jwt():讀 PostgREST 設的 request.jwt.claims,
--     與 Supabase 定義相同(service_role 繞過 RLS,實際永遠用不到)。
--   * storage.buckets / storage.objects:舊程式的 Storage 呼叫只經 dev 閘道 stub,不碰這兩張表;
--     留著只為了與雲端同名物件存在(不影響 public)。
--   * extensions schema:Supabase 把擴充放這裡(雲端有 pgcrypto / uuid-ossp / pg_stat_statements,
--     但 public 沒有任何物件引用 extensions.*——雲端 dump 實證);只建空 schema 讓 PostgREST 的
--     search_path(public, extensions)與雲端一致。
-- =====================================================================

CREATE SCHEMA IF NOT EXISTS auth;
CREATE SCHEMA IF NOT EXISTS storage;
CREATE SCHEMA IF NOT EXISTS extensions;

-- users.auth_id 在雲端有外鍵 → auth.users(id)(雲端 dump 實證);oracle 需要這張表才能建外鍵,
-- 候選庫由 90-cand-strip-supabase.sql 拿掉該外鍵(保留欄位)
CREATE TABLE IF NOT EXISTS auth.users (id uuid PRIMARY KEY);

CREATE OR REPLACE FUNCTION auth.jwt() RETURNS jsonb
LANGUAGE sql STABLE AS $$
  SELECT coalesce(nullif(current_setting('request.jwt.claims', true), ''), '{}')::jsonb
$$;

CREATE OR REPLACE FUNCTION auth.uid() RETURNS uuid
LANGUAGE sql STABLE AS $$
  SELECT nullif(auth.jwt() ->> 'sub', '')::uuid
$$;

CREATE OR REPLACE FUNCTION auth.email() RETURNS text
LANGUAGE sql STABLE AS $$
  SELECT auth.jwt() ->> 'email'
$$;

CREATE OR REPLACE FUNCTION auth.role() RETURNS text
LANGUAGE sql STABLE AS $$
  SELECT auth.jwt() ->> 'role'
$$;

CREATE TABLE IF NOT EXISTS storage.buckets (
  id text PRIMARY KEY,
  name text NOT NULL UNIQUE,
  owner uuid,
  public boolean DEFAULT false,
  file_size_limit bigint,
  allowed_mime_types text[],
  created_at timestamptz DEFAULT now(),
  updated_at timestamptz DEFAULT now()
);

CREATE TABLE IF NOT EXISTS storage.objects (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  bucket_id text REFERENCES storage.buckets(id),
  name text,
  owner uuid,
  metadata jsonb,
  created_at timestamptz DEFAULT now(),
  updated_at timestamptz DEFAULT now(),
  last_accessed_at timestamptz DEFAULT now()
);
ALTER TABLE storage.objects ENABLE ROW LEVEL SECURITY;

-- Supabase 對 public schema 的預設授權(service_role 走 BYPASSRLS)
GRANT USAGE ON SCHEMA public, auth, storage, extensions TO anon, authenticated, service_role;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO anon, authenticated, service_role;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON SEQUENCES TO anon, authenticated, service_role;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON FUNCTIONS TO anon, authenticated, service_role;
GRANT ALL ON ALL TABLES IN SCHEMA storage TO service_role;
