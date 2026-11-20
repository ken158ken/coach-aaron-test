-- =====================================================================
-- audit-target.sql — 目標庫是否已是「純 PG」(只檢查、不改)
-- 輸出 TSV:check <名稱> <實際值> <OK|FAIL> <說明>。verify.sh / import.sh 讀這份,任何 FAIL → 失敗。
-- 只看結構(catalog),不讀資料列。
-- =====================================================================
\set ON_ERROR_STOP on
\pset format unaligned
\pset tuples_only on
\pset fieldsep '\t'
\pset null ''
\set owner_role `echo "${AUDIT_OWNER_ROLE:-aaron_owner}"`
\set app_role `echo "${AUDIT_APP_ROLE:-aaron_app}"`

WITH pub AS (SELECT oid FROM pg_namespace WHERE nspname = 'public'),
supa AS (SELECT '(^|[^a-z_])(auth|storage|realtime|extensions|graphql|graphql_public|vault|pgsodium|supabase_functions|supabase_migrations|net|cron)\.' AS re),
owned_seqs AS MATERIALIZED (
  SELECT s.oid AS soid, t.relname, a.attname FROM pg_class s
  JOIN pg_depend d ON d.objid = s.oid AND d.classid = 'pg_class'::regclass AND d.refclassid = 'pg_class'::regclass AND d.deptype IN ('a','i')
  JOIN pg_class t ON t.oid = d.refobjid JOIN pg_attribute a ON a.attrelid = t.oid AND a.attnum = d.refobjsubid
  WHERE s.relnamespace = 'public'::regnamespace AND s.relkind = 'S'),
checks(name, val, want, note) AS (
  SELECT 'policies', (SELECT count(*) FROM pg_policy p JOIN pg_class c ON c.oid = p.polrelid WHERE c.relnamespace = (SELECT oid FROM pub)), 0,
         'RLS policy 必須全部移除'
  UNION ALL SELECT 'rls_enabled_tables', (SELECT count(*) FROM pg_class WHERE relnamespace = (SELECT oid FROM pub) AND relkind IN ('r','p') AND (relrowsecurity OR relforcerowsecurity)), 0,
         'RLS 必須關閉(只刪 policy 不關 RLS → aaron_app 看不到任何列)'
  UNION ALL SELECT 'functions_ref_supabase', (SELECT count(*) FROM pg_proc, supa WHERE pronamespace = (SELECT oid FROM pub) AND prosrc ~* supa.re), 0,
         '函式本體不得引用 auth./storage./extensions. 等'
  UNION ALL SELECT 'functions_is_admin', (SELECT count(*) FROM pg_proc WHERE pronamespace = (SELECT oid FROM pub) AND proname = 'is_admin'), 0,
         'is_admin() 只服務 RLS,捨棄'
  UNION ALL SELECT 'security_definer_functions', (SELECT count(*) FROM pg_proc WHERE pronamespace = (SELECT oid FROM pub) AND prosecdef), 0,
         '不留 SECURITY DEFINER 函式'
  UNION ALL SELECT 'defaults_ref_nonpublic_func', (SELECT count(*) FROM pg_attrdef ad JOIN pg_depend d ON d.classid = 'pg_attrdef'::regclass AND d.objid = ad.oid
              AND d.refclassid = 'pg_proc'::regclass JOIN pg_proc p ON p.oid = d.refobjid JOIN pg_namespace n ON n.oid = p.pronamespace
              JOIN pg_class c ON c.oid = ad.adrelid WHERE c.relnamespace = (SELECT oid FROM pub) AND n.nspname NOT IN ('pg_catalog', 'public')), 0,
         '欄位預設值不得呼叫 public / pg_catalog 以外的函式(例如 extensions.uuid_generate_v4)'
  UNION ALL SELECT 'defaults_text_ref_supabase', (SELECT count(*) FROM pg_attrdef ad JOIN pg_class c ON c.oid = ad.adrelid, supa
              WHERE c.relnamespace = (SELECT oid FROM pub) AND pg_get_expr(ad.adbin, ad.adrelid) ~* supa.re), 0, '同上(文字檢查)'
  UNION ALL SELECT 'fk_to_nonpublic', (SELECT count(*) FROM pg_constraint con JOIN pg_class r ON r.oid = con.confrelid
              WHERE con.connamespace = (SELECT oid FROM pub) AND con.contype = 'f' AND r.relnamespace <> (SELECT oid FROM pub)), 0,
         '外鍵不得指向 public 以外(users.auth_id → auth.users 已移除,欄位保留)'
  UNION ALL SELECT 'views_dep_nonpublic', (SELECT count(DISTINCT v.oid) FROM pg_class v JOIN pg_rewrite rw ON rw.ev_class = v.oid
              JOIN pg_depend d ON d.classid = 'pg_rewrite'::regclass AND d.objid = rw.oid
              LEFT JOIN pg_class rc ON d.refclassid = 'pg_class'::regclass AND rc.oid = d.refobjid
              LEFT JOIN pg_proc rp ON d.refclassid = 'pg_proc'::regclass AND rp.oid = d.refobjid
              WHERE v.relnamespace = (SELECT oid FROM pub) AND v.relkind IN ('v','m')
                AND coalesce(rc.relnamespace, rp.pronamespace) NOT IN ((SELECT oid FROM pub), 'pg_catalog'::regnamespace)), 0,
         'view 不得依賴 public / pg_catalog 以外的物件'
  UNION ALL SELECT 'triggers_nonpublic_func', (SELECT count(*) FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid JOIN pg_proc p ON p.oid = t.tgfoid
              WHERE c.relnamespace = (SELECT oid FROM pub) AND NOT t.tgisinternal AND p.pronamespace <> (SELECT oid FROM pub)), 0,
         'trigger 只能呼叫 public 內的函式'
  UNION ALL SELECT 'extensions_besides_plpgsql', (SELECT count(*) FROM pg_extension WHERE extname <> 'plpgsql'), 0,
         '不需要任何 extension(UUID 用內建 gen_random_uuid())'
  UNION ALL SELECT 'supabase_schemas_present', (SELECT count(*) FROM pg_namespace WHERE nspname IN ('auth','storage','realtime','extensions','graphql','graphql_public','vault','pgsodium','supabase_functions','supabase_migrations','net','cron','pgbouncer')), 0,
         'Supabase 內部 schema 不搬'
  UNION ALL SELECT 'supabase_roles_with_grants', (SELECT count(*) FROM pg_class c, aclexplode(coalesce(c.relacl, acldefault('r', c.relowner))) x
              WHERE c.relnamespace = (SELECT oid FROM pub) AND x.grantee IN (SELECT oid FROM pg_roles WHERE rolname IN ('anon','authenticated','service_role','authenticator','supabase_admin'))), 0,
         'Supabase 角色在 public 物件上沒有任何權限'
  UNION ALL SELECT 'objects_not_owned_by_owner_role', (SELECT count(*) FROM pg_class WHERE relnamespace = (SELECT oid FROM pub) AND relkind IN ('r','p','v','m','S')
              AND pg_get_userbyid(relowner) <> :'owner_role')
            + (SELECT count(*) FROM pg_proc WHERE pronamespace = (SELECT oid FROM pub) AND pg_get_userbyid(proowner) <> :'owner_role'), 0,
         '表 / view / 序列 / 函式一律歸擁有者角色'
  UNION ALL SELECT 'app_role_missing_dml', (SELECT count(*) FROM pg_class c WHERE c.relnamespace = (SELECT oid FROM pub) AND c.relkind IN ('r','p')
              AND EXISTS (SELECT 1 FROM pg_roles WHERE rolname = :'app_role')
              AND NOT (has_table_privilege(:'app_role', c.oid, 'SELECT') AND has_table_privilege(:'app_role', c.oid, 'INSERT')
                       AND has_table_privilege(:'app_role', c.oid, 'UPDATE') AND has_table_privilege(:'app_role', c.oid, 'DELETE'))), 0,
         '網站角色對每張表都有 SELECT/INSERT/UPDATE/DELETE(bootstrap 之後才會成立)'
  UNION ALL SELECT 'app_role_has_ddl_or_truncate', (SELECT count(*) FROM pg_class c WHERE c.relnamespace = (SELECT oid FROM pub) AND c.relkind IN ('r','p')
              AND EXISTS (SELECT 1 FROM pg_roles WHERE rolname = :'app_role')
              AND (has_table_privilege(:'app_role', c.oid, 'TRUNCATE') OR pg_has_role(:'app_role', c.relowner, 'USAGE'))), 0,
         '網站角色不能 TRUNCATE、不是擁有者成員'
  UNION ALL SELECT 'app_role_missing_seq_usage', (SELECT count(*) FROM pg_class c WHERE c.relnamespace = (SELECT oid FROM pub) AND c.relkind = 'S'
              AND EXISTS (SELECT 1 FROM pg_roles WHERE rolname = :'app_role')
              AND NOT (CASE WHEN c.relkind = 'S' THEN has_sequence_privilege(:'app_role', c.oid, 'USAGE') ELSE true END)), 0, '網站角色能用每個序列'
  UNION ALL SELECT 'sequences_behind_max', (
      SELECT count(*) FROM owned_seqs o
      WHERE (xpath('/row/m/text()', query_to_xml(format('SELECT max(%I) AS m FROM public.%I', o.attname, o.relname), false, true, '')))[1]::text::numeric
            > coalesce(pg_sequence_last_value(o.soid), 0)), 0,
      '每個序列 last_value ≥ 擁有欄位的 max(否則下一筆 INSERT 撞主鍵)'
)
SELECT 'check', name, val, CASE WHEN val = want THEN 'OK' ELSE 'FAIL' END, note FROM checks;
