-- =====================================================================
-- source-info.sql — 來源(Supabase)的版本、設定、角色與權限資訊(**只有 catalog,沒有資料列**)
-- 用來回答 plans/66「未查證」清單:collation、service_role 的 statement_timeout、PostgREST max-rows 設定、
-- 能不能把雲端設成唯讀(REVOKE 寫入權:看表的擁有者與授權者是誰)。
-- 唯讀:只有 SELECT。
-- =====================================================================
\set ON_ERROR_STOP on
\pset format unaligned
\pset fieldsep '\t'
\pset null '∅'
\pset footer off

\echo '## version'
SELECT version();
SELECT name, setting FROM pg_settings
 WHERE name IN ('server_version', 'server_version_num', 'TimeZone', 'DateStyle', 'server_encoding', 'lc_collate', 'lc_ctype',
                'max_connections', 'statement_timeout', 'idle_in_transaction_session_timeout', 'default_transaction_read_only',
                'wal_level', 'shared_buffers', 'max_wal_size', 'search_path', 'row_security')
 ORDER BY name;

\echo '## database'
SELECT datname, pg_encoding_to_char(encoding) AS encoding, datlocprovider, datcollate, datctype,
       pg_get_userbyid(datdba) AS owner, pg_database_size(datname) AS bytes
  FROM pg_database WHERE datname = current_database();

\echo '## current_user'
SELECT current_user, rolsuper, rolcreaterole, rolbypassrls, rolreplication
  FROM pg_roles WHERE rolname = current_user;

\echo '## roles(Supabase 專屬與本次相關的角色;rolconfig = ALTER ROLE … SET 的值)'
SELECT r.rolname, r.rolsuper, r.rolinherit, r.rolcanlogin, r.rolbypassrls, r.rolconnlimit,
       coalesce(array_to_string(r.rolconfig, ' | '), '') AS rolconfig,
       (SELECT string_agg(m.rolname, ',' ORDER BY m.rolname) FROM pg_auth_members am JOIN pg_roles m ON m.oid = am.roleid WHERE am.member = r.oid) AS member_of,
       pg_has_role(current_user, r.oid, 'MEMBER') AS me_member,
       (SELECT bool_or(am.admin_option) FROM pg_auth_members am WHERE am.roleid = r.oid AND am.member = (SELECT oid FROM pg_roles WHERE rolname = current_user)) AS me_admin_option
  FROM pg_roles r
 WHERE r.rolname IN ('postgres', 'anon', 'authenticated', 'service_role', 'authenticator', 'supabase_admin', 'supabase_auth_admin',
                     'supabase_storage_admin', 'supabase_realtime_admin', 'dashboard_user', 'pgbouncer', 'supabase_read_only_user')
 ORDER BY r.rolname;

\echo '## per-database role settings(pg_db_role_setting;PostgREST 的 pgrst.* 設定會在這裡)'
SELECT coalesce(d.datname, '(all)') AS db, coalesce(r.rolname, '(all)') AS role, array_to_string(s.setconfig, ' | ') AS config
  FROM pg_db_role_setting s
  LEFT JOIN pg_database d ON d.oid = s.setdatabase
  LEFT JOIN pg_roles r ON r.oid = s.setrole
 ORDER BY 1, 2;

\echo '## extensions'
SELECT e.extname, e.extversion, n.nspname AS schema FROM pg_extension e JOIN pg_namespace n ON n.oid = e.extnamespace ORDER BY 1;

\echo '## schemas'
SELECT nspname, pg_get_userbyid(nspowner) AS owner FROM pg_namespace WHERE nspname !~ '^pg_(toast|temp)' ORDER BY 1;

\echo '## public 物件擁有者(種類 / 擁有者 / 數量)'
SELECT c.relkind, pg_get_userbyid(c.relowner) AS owner, count(*)
  FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
 WHERE n.nspname = 'public' GROUP BY 1, 2 ORDER BY 1, 2;
SELECT 'function' AS kind, pg_get_userbyid(p.proowner) AS owner, count(*)
  FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'public' GROUP BY 1, 2;

\echo '## public 表的授權(受權者 / 授權者 / 權限 / 表數)—— REVOKE 只撤得掉「自己授的」或以擁有者身分撤'
SELECT a.grantee_name, a.grantor_name, a.privilege_type, count(DISTINCT c.oid) AS tables
  FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace,
  LATERAL (SELECT CASE WHEN x.grantee = 0 THEN 'PUBLIC' ELSE pg_get_userbyid(x.grantee) END AS grantee_name,
                  pg_get_userbyid(x.grantor) AS grantor_name, x.privilege_type
             FROM aclexplode(coalesce(c.relacl, acldefault('r', c.relowner))) x) a
 WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p', 'v')
   AND a.grantee_name IN ('anon', 'authenticated', 'service_role', 'PUBLIC', 'postgres', 'supabase_admin', 'authenticator')
 GROUP BY 1, 2, 3 ORDER BY 1, 2, 3;

\echo '## current_user 對 public 表的寫入權與可否授權(抽樣統計)'
SELECT count(*) AS tables,
       count(*) FILTER (WHERE has_table_privilege(current_user, c.oid, 'INSERT')) AS can_insert,
       count(*) FILTER (WHERE has_table_privilege(current_user, c.oid, 'INSERT WITH GRANT OPTION')) AS insert_grant_option,
       count(*) FILTER (WHERE pg_has_role(current_user, c.relowner, 'USAGE')) AS owner_or_member_of_owner
  FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
 WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p');

\echo '## default privileges(public)'
SELECT pg_get_userbyid(d.defaclrole) AS for_role, coalesce(n.nspname, '(all)') AS schema, d.defaclobjtype,
       array_to_string(d.defaclacl, ' ') AS acl
  FROM pg_default_acl d LEFT JOIN pg_namespace n ON n.oid = d.defaclnamespace
 WHERE n.nspname IS NULL OR n.nspname = 'public' ORDER BY 1, 2, 3;

\echo '## event triggers'
SELECT evtname, evtevent, evtowner::regrole, evtenabled FROM pg_event_trigger ORDER BY 1;

\echo '## publications(Realtime 用)'
SELECT p.pubname, p.puballtables, (SELECT count(*) FROM pg_publication_tables t WHERE t.pubname = p.pubname AND t.schemaname = 'public') AS public_tables
  FROM pg_publication p ORDER BY 1;

\echo '## storage.objects(每個 bucket:物件數 / 總大小 / 非 ASCII 檔名數 / eTag 形狀)'
SELECT bucket_id, count(*) AS objects, sum((metadata->>'size')::bigint) AS bytes,
       count(*) FILTER (WHERE name ~ '[^\x01-\x7e]') AS non_ascii_names,
       count(*) FILTER (WHERE metadata->>'eTag' ~ '^"?[0-9a-f]{32}"?$') AS etag_md5_shape,
       count(*) FILTER (WHERE metadata->>'eTag' ~ '-[0-9]+"?$') AS etag_multipart_shape,
       min(created_at) AS oldest, max(created_at) AS newest
  FROM storage.objects GROUP BY 1 ORDER BY 1;
SELECT id, public FROM storage.buckets ORDER BY 1;
