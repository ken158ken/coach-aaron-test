-- =====================================================================
-- 80 — 授權 + 快照/還原工具(對照環境專用,放在 _dev schema,不在 public → PostgREST 看不到)
--
-- _dev.take_snapshot():把 public 每張表的內容與每個序列的值存進 _dev_snap
-- _dev.reset()        :還原到快照(TRUNCATE + 回灌 + setval)。不需要斷線,PostgREST 的 schema
--                       cache 不受影響(沒有 DDL)。必須以 superuser 呼叫(session_replication_role)。
-- 寫入類對照測試每個案例前,兩邊(oracle / cand)各呼叫一次 → 兩邊從完全相同的狀態開始。
-- =====================================================================

-- Supabase 對 service_role 的授權(既有物件;預設授權在 00 設了,這裡補上 01 載入前建立的物件)
GRANT ALL ON ALL TABLES IN SCHEMA public TO anon, authenticated, service_role;
GRANT ALL ON ALL SEQUENCES IN SCHEMA public TO anon, authenticated, service_role;
GRANT ALL ON ALL FUNCTIONS IN SCHEMA public TO anon, authenticated, service_role;

CREATE SCHEMA IF NOT EXISTS _dev;
CREATE SCHEMA IF NOT EXISTS _dev_snap;
REVOKE ALL ON SCHEMA _dev, _dev_snap FROM PUBLIC;

CREATE OR REPLACE FUNCTION _dev.take_snapshot() RETURNS void
LANGUAGE plpgsql AS $$
DECLARE r record;
BEGIN
  EXECUTE (SELECT coalesce(string_agg(format('DROP TABLE IF EXISTS _dev_snap.%I;', tablename), ' '), 'SELECT 1')
           FROM pg_tables WHERE schemaname = '_dev_snap');
  FOR r IN SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
           WHERE n.nspname = 'public' AND c.relkind = 'r' LOOP
    EXECUTE format('CREATE TABLE _dev_snap.%I AS TABLE public.%I', r.relname, r.relname);
  END LOOP;
  CREATE TABLE _dev_snap."__sequences" AS
    SELECT sequencename AS name, last_value, (last_value IS NOT NULL) AS is_called
    FROM pg_sequences WHERE schemaname = 'public';
END $$;

CREATE OR REPLACE FUNCTION _dev.reset() RETURNS void
LANGUAGE plpgsql AS $$
DECLARE r record; tbls text;
BEGIN
  SET LOCAL session_replication_role = replica;   -- 不觸發 trigger、不檢查外鍵(回灌的是一致的快照)
  SELECT string_agg(format('public.%I', c.relname), ', ') INTO tbls
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relkind = 'r';
  EXECUTE 'TRUNCATE ' || tbls;
  FOR r IN SELECT tablename FROM pg_tables WHERE schemaname = '_dev_snap' AND tablename <> '__sequences' LOOP
    EXECUTE format('INSERT INTO public.%I SELECT * FROM _dev_snap.%I', r.tablename, r.tablename);
  END LOOP;
  FOR r IN SELECT * FROM _dev_snap."__sequences" LOOP
    IF r.last_value IS NULL THEN
      EXECUTE format('ALTER SEQUENCE public.%I RESTART', r.name);
    ELSE
      PERFORM setval(format('public.%I', r.name)::regclass, r.last_value, true);
    END IF;
  END LOOP;
END $$;

-- 整庫內容的 JSON(依主鍵排序),給「寫入後整庫差異」比對用
CREATE OR REPLACE FUNCTION _dev.dump_table(t text) RETURNS json
LANGUAGE plpgsql AS $$
DECLARE pk text; res json;
BEGIN
  SELECT string_agg(format('%I', a.attname), ', ' ORDER BY array_position(i.indkey, a.attnum)) INTO pk
    FROM pg_index i JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = ANY(i.indkey)
    WHERE i.indrelid = format('public.%I', t)::regclass AND i.indisprimary;
  EXECUTE format('SELECT coalesce(json_agg(x ORDER BY %s), ''[]'') FROM public.%I x',
                 coalesce(pk, 'x::text'), t) INTO res;
  RETURN res;
END $$;

-- 每張表內容的指紋(md5),runner 用來判斷「這個案例改了哪些表」
CREATE OR REPLACE FUNCTION _dev.fingerprint() RETURNS jsonb
LANGUAGE plpgsql AS $$
DECLARE r record; res jsonb := '{}'; h text;
BEGIN
  FOR r IN SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
           WHERE n.nspname = 'public' AND c.relkind = 'r' ORDER BY 1 LOOP
    EXECUTE format('SELECT md5(coalesce(string_agg(x::text, E''\n'' ORDER BY x::text), '''')) FROM public.%I x', r.relname) INTO h;
    res := res || jsonb_build_object(r.relname, h);
  END LOOP;
  RETURN res;
END $$;
