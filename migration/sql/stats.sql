-- =====================================================================
-- stats.sql — 給規劃 / 檔案儲存組用的統計(**只有聚合**:表名、欄名、筆數、型態;不輸出任何網址或資料內容)
-- 在演練庫以 superuser 跑(需要建暫存表放 storage.objects 清單做交叉比對;暫存表隨 session 消失)。
-- storage.objects 清單:export.sh 的 storage-objects.tsv,掛在容器內 /stats/storage-objects.tsv
-- 輸出 TSV:<區段>\t…
-- =====================================================================
\set ON_ERROR_STOP on
\pset format unaligned
\pset tuples_only on
\pset fieldsep '\t'
\pset null ''
SET search_path = public, pg_catalog;

-- 1. 列數與大小
CREATE TEMP TABLE _rows(t text, n bigint, bytes bigint);
SELECT format($q$INSERT INTO _rows SELECT %L, count(*), pg_total_relation_size(%L::regclass) FROM public.%I$q$, relname, 'public.' || quote_ident(relname), relname)
  FROM pg_class WHERE relnamespace = 'public'::regnamespace AND relkind = 'r' \gexec
SELECT 'bucket', b, count(*), coalesce(sum(n), 0) FROM (
  SELECT n, CASE WHEN n = 0 THEN '0' WHEN n < 10 THEN '1-9' WHEN n < 100 THEN '10-99' WHEN n < 1000 THEN '100-999'
                 WHEN n < 10000 THEN '1000-9999' ELSE '>=10000' END AS b FROM _rows) s
 GROUP BY b ORDER BY min(n);
SELECT 'top_rows', t, n, bytes FROM _rows ORDER BY n DESC, t LIMIT 10;
SELECT 'top_bytes', t, n, bytes FROM _rows ORDER BY bytes DESC, t LIMIT 10;
SELECT 'over_1000', t, n FROM _rows WHERE n > 1000 ORDER BY n DESC;
SELECT 'db_bytes', pg_database_size(current_database());

-- 2. 資料庫內容裡的 supabase.co(所有文字類欄位:text / varchar / char / json / jsonb / 以及它們的陣列)
CREATE TEMP TABLE _hits(tc text, rows_hit bigint, occ bigint);
CREATE TEMP TABLE _urls(tc text, url text);
SELECT format($q$INSERT INTO _hits SELECT %L, count(*), coalesce(sum((SELECT count(*) FROM regexp_matches(%I::text, 'supabase\.co', 'g'))), 0)
                 FROM public.%I WHERE %I::text LIKE '%%supabase.co%%'$q$, c.relname || '.' || a.attname, a.attname, c.relname, a.attname)
  FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid
 WHERE c.relnamespace = 'public'::regnamespace AND c.relkind = 'r' AND a.attnum > 0 AND NOT a.attisdropped
   AND (a.atttypid IN ('text'::regtype, 'varchar'::regtype, 'bpchar'::regtype, 'json'::regtype, 'jsonb'::regtype)
        OR a.atttypid IN ('text[]'::regtype, 'varchar[]'::regtype, 'jsonb[]'::regtype))
 ORDER BY 1 \gexec
SELECT format($q$INSERT INTO _urls SELECT %L, m[1] FROM public.%I, regexp_matches(%I::text, '((?:https?:)?(?:\\?/\\?/)?[a-z0-9-]+\.supabase\.co[^"''\s<>)\]\\,]*)', 'gi') AS m WHERE %I::text LIKE '%%supabase.co%%'$q$,
              split_part(tc, '.', 1) || '.' || split_part(tc, '.', 2), split_part(tc, '.', 1), split_part(tc, '.', 2), split_part(tc, '.', 2))
  FROM _hits WHERE rows_hit > 0 \gexec
SELECT 'url_hits', tc, rows_hit, occ FROM _hits WHERE rows_hit > 0 ORDER BY occ DESC, tc;
SELECT 'url_total', count(DISTINCT tc), (SELECT coalesce(sum(rows_hit), 0) FROM _hits), (SELECT coalesce(sum(occ), 0) FROM _hits) FROM _hits WHERE rows_hit > 0;

-- 型態:public / sign / render / authenticated / 其他;bucket;有無查詢字串;是不是標準絕對網址
CREATE TEMP TABLE _cls AS
SELECT tc, url,
       CASE WHEN url ~* '^https://[a-z0-9]+\.supabase\.co/storage/v1/object/public/' THEN 'object/public'
            WHEN url ~* '/storage/v1/object/sign/' THEN 'object/sign'
            WHEN url ~* '/storage/v1/render/image/' THEN 'render/image'
            WHEN url ~* '/storage/v1/object/authenticated/' THEN 'object/authenticated'
            WHEN url ~* '/storage/v1/' THEN 'storage 其他'
            WHEN url ~* '/rest/v1' THEN 'rest/v1'
            WHEN url ~* '/functions/v1' THEN 'functions/v1'
            ELSE '其他(非 storage)' END AS kind,
       substring(url from '/storage/v1/(?:object|render/image)/(?:public|sign|authenticated)/([^/?#]+)/') AS bucket,
       url ~ '\?' AS has_query,
       url ~* '^https://' AS is_abs_https,
       url ~* '^http://' AS is_http,
       url ~ '\\/' AS json_escaped,
       url ~ '%[0-9A-Fa-f]{2}' AS pct_encoded,
       substring(url from '(?i)^(?:https?:)?(?:\\?/\\?/)?([a-z0-9-]+)\.supabase\.co') AS ref,
       substring(url from '/storage/v1/object/public/[^/?#]+/([^?#]+)') AS objpath
  FROM _urls;
SELECT 'url_kind', kind, coalesce(bucket, '-'), count(*), count(*) FILTER (WHERE has_query), count(*) FILTER (WHERE NOT is_abs_https),
       count(*) FILTER (WHERE json_escaped), count(*) FILTER (WHERE pct_encoded)
  FROM _cls GROUP BY 2, 3 ORDER BY 4 DESC;
SELECT 'url_by_column', tc, kind, coalesce(bucket, '-'), count(*) FROM _cls GROUP BY 2, 3, 4 ORDER BY 2, 5 DESC;
SELECT 'url_refs', count(DISTINCT lower(ref)) FROM _cls;
SELECT 'url_scheme', count(*) FILTER (WHERE is_abs_https), count(*) FILTER (WHERE is_http), count(*) FILTER (WHERE NOT is_abs_https AND NOT is_http) FROM _cls;
-- 與 supabase.co 出現次數對帳(regex 抓到的網址數 vs 字樣出現數;不等 → 有抓不到的寫法)
SELECT 'url_reconcile', (SELECT count(*) FROM _cls), (SELECT coalesce(sum(occ), 0) FROM _hits);

-- 3. 引用的物件是否在 storage.objects 清單裡(以 export 時同一快照的清單為準)
CREATE TEMP TABLE _obj(bucket_id text, name text, size bigint, mimetype text, etag text, created_at timestamptz, updated_at timestamptz);
\copy _obj FROM '/stats/storage-objects.tsv' WITH (FORMAT csv, DELIMITER E'\t', HEADER)
SELECT 'objects', bucket_id, count(*), sum(size) FROM _obj GROUP BY 2 ORDER BY 2;
SELECT 'ref_vs_objects', c.bucket, count(DISTINCT c.objpath),
       count(DISTINCT c.objpath) FILTER (WHERE o.name IS NOT NULL),
       count(DISTINCT c.objpath) FILTER (WHERE o.name IS NULL)
  FROM _cls c LEFT JOIN _obj o ON o.bucket_id = c.bucket AND o.name = c.objpath
 WHERE c.kind = 'object/public' GROUP BY 2 ORDER BY 2;
-- 物件清單裡、但資料庫內容沒有引用到(可能是孤兒,或引用不是網址形式,例如 image_path 欄存相對路徑)
SELECT 'objects_unreferenced', o.bucket_id, count(*) FROM _obj o
 WHERE NOT EXISTS (SELECT 1 FROM _cls c WHERE c.bucket = o.bucket_id AND c.objpath = o.name) GROUP BY 2 ORDER BY 2;
