-- =====================================================================
-- manifest.sql — 「這份資料長什麼樣」的指紋(來源與目標跑**同一支**,結果逐行比對)
--
-- 輸出:TSV,每行 <種類>\t<名稱>\t<值…>。只有聚合值(筆數、md5、序列值、物件數),**不含任何資料列內容**。
--   table <表> <列數> <內容指紋>   內容指紋 = md5(依 md5 排序後串接的 md5(row::text)) —— 與實體列順序無關
--   view  <view> <列數> <內容指紋>  view 能查、結果相同
--   seq   <序列> <last_value> <is_called>
--   ident <表.欄> <max(欄)>        每個序列擁有的欄位目前最大值(驗證序列 ≥ max)
--   obj   <種類> <數量>             結構物件數(表 / view / 函式 / trigger / index / 各類約束 / policy / RLS 表)
--
-- row::text 的輸出受 session 設定影響 → 這裡固定(來源 PG 17.6 與目標 PG 18 的輸出格式在這些設定下相同)。
-- 在交易內跑(匯出時 = 與 pg_dump 同一個快照:export.sh 用 SET TRANSACTION SNAPSHOT)。
-- 對來源唯讀:只有 SELECT(\gexec 產生的也只有 SELECT)。
-- =====================================================================
\set ON_ERROR_STOP on
\pset format unaligned
\pset tuples_only on
\pset fieldsep '\t'
\pset null ''
SET LOCAL TimeZone = 'UTC';
SET LOCAL DateStyle = 'ISO, MDY';
SET LOCAL IntervalStyle = 'postgres';
SET LOCAL extra_float_digits = 1;
SET LOCAL bytea_output = 'hex';
SET LOCAL search_path = pg_catalog;

-- 表內容
SELECT format(
  $q$SELECT 'table', %L, count(*), md5(coalesce(string_agg(h, '' ORDER BY h COLLATE "C"), '')) FROM (SELECT md5(t::text) AS h FROM public.%I t) s$q$,
  c.relname, c.relname)
FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p')
ORDER BY c.relname COLLATE "C" \gexec

-- view(能查 + 結果指紋)
SELECT format(
  $q$SELECT 'view', %L, count(*), md5(coalesce(string_agg(h, '' ORDER BY h COLLATE "C"), '')) FROM (SELECT md5(t::text) AS h FROM public.%I t) s$q$,
  c.relname, c.relname)
FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = 'public' AND c.relkind IN ('v', 'm')
ORDER BY c.relname COLLATE "C" \gexec

-- 序列目前值
SELECT format($q$SELECT 'seq', %L, last_value, is_called FROM public.%I$q$, c.relname, c.relname)
FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = 'public' AND c.relkind = 'S'
ORDER BY c.relname COLLATE "C" \gexec

-- 序列擁有的欄位(serial / identity)的 max
SELECT format($q$SELECT 'ident', %L, max(%I) FROM public.%I$q$, t.relname || '.' || a.attname, a.attname, t.relname)
FROM pg_class s
JOIN pg_namespace n ON n.oid = s.relnamespace AND n.nspname = 'public'
JOIN pg_depend d ON d.objid = s.oid AND d.classid = 'pg_class'::regclass AND d.refclassid = 'pg_class'::regclass AND d.deptype IN ('a', 'i')
JOIN pg_class t ON t.oid = d.refobjid
JOIN pg_attribute a ON a.attrelid = t.oid AND a.attnum = d.refobjsubid
WHERE s.relkind = 'S'
ORDER BY t.relname COLLATE "C", a.attname COLLATE "C" \gexec

-- 結構物件數(只看 public)
WITH ns AS (SELECT oid FROM pg_namespace WHERE nspname = 'public')
SELECT 'obj', k, v FROM (
  SELECT 'tables' AS k, count(*) AS v FROM pg_class WHERE relnamespace = (SELECT oid FROM ns) AND relkind IN ('r', 'p')
  UNION ALL SELECT 'views', count(*) FROM pg_class WHERE relnamespace = (SELECT oid FROM ns) AND relkind IN ('v', 'm')
  UNION ALL SELECT 'sequences', count(*) FROM pg_class WHERE relnamespace = (SELECT oid FROM ns) AND relkind = 'S'
  UNION ALL SELECT 'indexes', count(*) FROM pg_class WHERE relnamespace = (SELECT oid FROM ns) AND relkind IN ('i', 'I')
  UNION ALL SELECT 'columns', count(*) FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid
            WHERE c.relnamespace = (SELECT oid FROM ns) AND c.relkind IN ('r', 'p') AND a.attnum > 0 AND NOT a.attisdropped
  UNION ALL SELECT 'functions', count(*) FROM pg_proc WHERE pronamespace = (SELECT oid FROM ns)
  UNION ALL SELECT 'triggers', count(*) FROM pg_trigger tg JOIN pg_class c ON c.oid = tg.tgrelid
            WHERE c.relnamespace = (SELECT oid FROM ns) AND NOT tg.tgisinternal
  UNION ALL SELECT 'constraint_' || contype::text, count(*) FROM pg_constraint
            WHERE connamespace = (SELECT oid FROM ns) AND contype IN ('p', 'u', 'f', 'c', 'x') GROUP BY contype
  UNION ALL SELECT 'policies', count(*) FROM pg_policy p JOIN pg_class c ON c.oid = p.polrelid WHERE c.relnamespace = (SELECT oid FROM ns)
  UNION ALL SELECT 'rls_enabled_tables', count(*) FROM pg_class WHERE relnamespace = (SELECT oid FROM ns) AND relkind IN ('r', 'p') AND relrowsecurity
) x ORDER BY k COLLATE "C";
