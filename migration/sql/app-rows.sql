-- app-rows.sql — 以網站角色(aaron_app)登入後數每張表的列數:RLS 若沒關,這裡會是 0(verify.sh 比對來源列數)
\set ON_ERROR_STOP on
\pset format unaligned
\pset tuples_only on
\pset fieldsep '\t'
BEGIN READ ONLY;
SELECT format($q$SELECT 'app_rows', %L, count(*) FROM public.%I$q$, c.relname, c.relname)
  FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
 WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p') ORDER BY c.relname COLLATE "C" \gexec
COMMIT;
