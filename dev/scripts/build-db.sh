#!/usr/bin/env bash
# 建立對照環境的資料庫(拋棄式):
#   aaron_ref  —— 樣板:schema + 測試資料(唯讀,不直接連)
#   oracle     —— 標準答案庫:保留 Supabase stub / RLS / policy,PostgREST 連這裡,舊程式(supabase-js)用
#   cand       —— 候選庫:移除所有 Supabase 物件、RLS 關閉(= 正式架構的樣子),新程式直連
# 兩庫資料完全相同;每個寫入類測試前用 _dev.reset() 還原到同一狀態(不需斷線、PostgREST 不受影響)。
#
# schema 來源:dev/schema/01-cloud-public-schema-<日期>.sql(雲端真實 public 結構,見 extract-cloud-schema.sh)。
# repo 的 database/schema.sql + migrations/ **不用**(不完整:缺 users 等表、有雲端不存在的 course_packages 等;見 dev/README.md)。
source "$(dirname "$0")/lib.sh"
ensure_env

echo "== 角色(叢集層級)"
psql_db postgres <<SQL
DO \$\$BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='anon') THEN CREATE ROLE anon NOLOGIN NOINHERIT; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='authenticated') THEN CREATE ROLE authenticated NOLOGIN NOINHERIT; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='service_role') THEN CREATE ROLE service_role NOLOGIN NOINHERIT BYPASSRLS; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='authenticator') THEN CREATE ROLE authenticator LOGIN NOINHERIT; END IF;
  -- 候選庫的網站角色:只有 DML,沒有 DDL / BYPASSRLS(比照 plans/66 §A.6.4 aaron_app;正式角色由 W1 建,這是 dev 版)
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='aaron_app_dev') THEN CREATE ROLE aaron_app_dev LOGIN; END IF;
END\$\$;
ALTER ROLE authenticator PASSWORD '${AUTHENTICATOR_PASSWORD}';
ALTER ROLE aaron_app_dev PASSWORD '${APP_PASSWORD}';
GRANT anon, authenticated, service_role TO authenticator;
SQL

echo "== 重建 aaron_ref / oracle / cand"
"${COMPOSE[@]}" stop postgrest postgrest-cand >/dev/null 2>&1 || true
for db in oracle cand aaron_ref; do
  psql_db postgres -c "DROP DATABASE IF EXISTS $db WITH (FORCE)"
done
psql_db postgres -c "CREATE DATABASE aaron_ref"
psql_db postgres -c "ALTER DATABASE aaron_ref SET timezone TO 'UTC'"

load() { # load <file>
  local f="$1"
  if ! out=$(psql_db aaron_ref -1 <"$f" 2>&1); then
    echo "✗ 載入失敗:$f"; echo "$out" | grep -m5 -E "ERROR|錯誤" ; exit 1
  fi
  echo "  ✓ ${f#"$REPO_DIR"/}"
}

load "$DEV_DIR/schema/00-supabase-stubs.sql"
CLOUD_SCHEMA=$(ls "$DEV_DIR"/schema/01-cloud-public-schema-*.sql | LC_ALL=C sort | tail -1)
load "$CLOUD_SCHEMA"   # 雲端真實 public schema(extract-cloud-schema.sh 產生,取日期最新的一份)

echo "== 測試資料(全部假資料)"
# seed.sql / test_data_rich.sql 的 DO 區塊會找第一個 user 當作者 → 先放假使用者
load "$DEV_DIR/fixtures/10-fake-users.sql"
load "$REPO_DIR/database/seed.sql"
load "$REPO_DIR/database/test_data_rich.sql"
for f in "$DEV_DIR"/fixtures/2*.sql; do load "$f"; done
# 各組補的假資料(docs/改寫分工.md §2:fixtures/3N-<組>-*.sql);沒有檔案時 glob 不展開 → 跳過
for f in "$DEV_DIR"/fixtures/3*.sql; do [[ -e "$f" ]] || continue; load "$f"; done

echo "== 授權與快照"
load "$DEV_DIR/schema/80-grants-and-snapshot.sql"
psql_db aaron_ref -c "SELECT _dev.take_snapshot()" >/dev/null
# 統計只在這裡算一次(compose 已關 autovacuum),oracle / cand 由樣板複製 → 兩邊統計與查詢計畫相同
psql_db aaron_ref -c "ANALYZE" >/dev/null

echo "== 由樣板複製 oracle / cand"
psql_db postgres -c "CREATE DATABASE oracle TEMPLATE aaron_ref"
psql_db postgres -c "CREATE DATABASE cand TEMPLATE aaron_ref"
psql_db postgres -c "ALTER DATABASE oracle SET timezone TO 'UTC'" -c "ALTER DATABASE cand SET timezone TO 'UTC'"
# oracle 記錄每條 SQL:改寫者可以看 PostgREST(標準答案)實際跑了什麼(規範 §1)
psql_db postgres -c "ALTER DATABASE oracle SET log_statement TO 'all'"
psql_db cand -1 <"$DEV_DIR/schema/90-cand-strip-supabase.sql"
# cand = 正式架構:資料庫內容裡的自家檔案網址改寫成新網址(= 切換日步驟;W6,docs/檔案儲存.md)。
# 假資料的舊網址一律是 https://contractref.supabase.co/storage/v1/object/public/…(= 對照環境 OLD 的公開網址)。
echo "== cand:自家檔案網址改寫(backend/scripts/media-url-rewrite.ts)"
( cd "$REPO_DIR/backend" && DATABASE_URL="postgres://postgres:${PG_SUPERUSER_PASSWORD}@127.0.0.1:${PG_PORT}/cand" \
    node --import tsx scripts/media-url-rewrite.ts --ref contractref --to https://aaron-coach.example.test/media/ --apply \
    | sed -n '1p' | sed 's/^/  /' ) || { echo "✗ 網址改寫失敗(或改寫後仍有 supabase.co 殘留)"; exit 1; }
# cand = 正式架構:結構變更走 schema migration(backend/db/migrate.ts;= 切換日「匯入 → baseline 登記 → up」)。
# oracle 不套用(= 雲端原狀;修既有問題的結構變更在對照測試裡是刻意差異)。
echo "== cand:schema migration(baseline 登記 + 套用 database/migrations-pg/0001…)"
( cd "$REPO_DIR/backend" && export DATABASE_URL="postgres://postgres:${PG_SUPERUSER_PASSWORD}@127.0.0.1:${PG_PORT}/cand" \
    && node --import tsx db/migrate.ts baseline --allow-role postgres | grep -v '^migration 目錄' | sed 's/^/  /' \
    && node --import tsx db/migrate.ts up --allow-role postgres | grep -v '^migration 目錄' | sed 's/^/  /' ) || { echo "✗ schema migration 失敗(cand 結構與 0000_baseline 不同?bash dev/scripts/make-baseline.sh --check)"; exit 1; }
psql_db cand -c "GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO aaron_app_dev" \
             -c "GRANT USAGE, SELECT, UPDATE ON ALL SEQUENCES IN SCHEMA public TO aaron_app_dev" >/dev/null
psql_db cand -c "SELECT _dev.take_snapshot()" >/dev/null

"${COMPOSE[@]}" up -d postgrest postgrest-cand >/dev/null 2>&1
echo "== 完成"
psql_db cand -Atc "SELECT 'cand:   '||count(*)||' 張表, RLS 開著的表 '||count(*) FILTER (WHERE c.relrowsecurity)||', policy '||(SELECT count(*) FROM pg_policies) FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relkind='r'"
psql_db oracle -Atc "SELECT 'oracle: '||count(*)||' 張表, RLS 開著的表 '||count(*) FILTER (WHERE c.relrowsecurity)||', policy '||(SELECT count(*) FROM pg_policies) FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relkind='r'"
