-- =====================================================================
-- residual-supabase.sql — 切換後:資料庫內容裡還有沒有 supabase.co(唯讀,不建暫存表;aaron_backup 可跑)
-- 輸出 TSV:residual <表.欄> <含 supabase.co 的列數>(只列 > 0 的)+ residual_total <列數合計>
-- plans/66 §A.5:網址改寫後**必須為 0**(含 render/image、sign/ 等變體)。
-- =====================================================================
\set ON_ERROR_STOP on
\pset format unaligned
\pset tuples_only on
\pset fieldsep '\t'
BEGIN READ ONLY;
SELECT format($q$SELECT 'residual', %L, count(*) FROM public.%I WHERE %I::text ILIKE '%%supabase.co%%' HAVING count(*) > 0$q$,
              c.relname || '.' || a.attname, c.relname, a.attname)
  FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid
 WHERE c.relnamespace = 'public'::regnamespace AND c.relkind = 'r' AND a.attnum > 0 AND NOT a.attisdropped
   AND a.atttypid IN ('text'::regtype, 'varchar'::regtype, 'bpchar'::regtype, 'json'::regtype, 'jsonb'::regtype,
                      'text[]'::regtype, 'varchar[]'::regtype, 'jsonb[]'::regtype)
 ORDER BY 1 \gexec
COMMIT;
