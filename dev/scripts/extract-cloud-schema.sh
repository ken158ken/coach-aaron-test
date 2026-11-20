#!/usr/bin/env bash
# 從主 session 匯出的「雲端完整 schema dump」擷取 public 部分,存成 dev/schema/01-cloud-public-schema-<日期>.sql
#
# 用法:dev/scripts/extract-cloud-schema.sh /path/to/supabase-full-schema-YYYYMMDD.sql
#   - 輸入檔 = `pg_dump --schema-only --no-owner --no-privileges` 雲端匯出(只有結構、沒有資料);
#     內含 auth / storage / realtime 等 Supabase 內部 schema → **不進 git**,只擷取 public。
#   - 做法:整份載入拋棄式 scratch 庫(supabase_vault 擴充載不進來,無妨)→ pg_dump --schema=public。
#   - 雲端 schema 有變(之後又有人在 SQL Editor 改了東西)就重跑這支 + build-db.sh + 全部對照測試。
#   - 這支**不連 Supabase**,只讀本機檔。
source "$(dirname "$0")/lib.sh"
ensure_env
IN="${1:?用法: extract-cloud-schema.sh <supabase-full-schema-YYYYMMDD.sql>}"
STAMP=$(basename "$IN" | grep -oE '[0-9]{8}' | head -1); STAMP=${STAMP:-$(date +%Y%m%d)}
OUT="$DEV_DIR/schema/01-cloud-public-schema-$STAMP.sql"
"${COMPOSE[@]}" up -d pg >/dev/null
psql_db postgres -c "DROP DATABASE IF EXISTS scratch_real WITH (FORCE)" -c "CREATE DATABASE scratch_real" >/dev/null
"${COMPOSE[@]}" exec -T pg psql -X -q -U postgres -d scratch_real <"$IN" 2>&1 | grep ERROR | grep -v supabase_vault || true
{
  echo "-- ====================================================================="
  echo "-- 雲端 Supabase 的 public schema(只有結構,沒有任何資料)"
  echo "-- 來源:$(basename "$IN")(主 session $STAMP 以 pg_dump --schema-only --no-owner --no-privileges 匯出)"
  echo "-- 由 dev/scripts/extract-cloud-schema.sh 擷取 public 部分;auth/storage/realtime 等內部 schema 不收錄。"
  echo "-- 雲端:PostgreSQL 17.6、TimeZone=UTC、collation en_US.UTF-8(主 session 實測)。"
  echo "-- 依賴(由 00-supabase-stubs.sql 提供):auth.uid()/auth.email()(policy 與 is_admin() 用)、auth.users(id)(users.auth_id 外鍵)。"
  echo "-- ====================================================================="
  "${COMPOSE[@]}" exec -T pg pg_dump -U postgres -d scratch_real --schema-only --schema=public \
    --no-owner --no-privileges --no-publications --no-subscriptions \
    | grep -vE '^\\(restrict|unrestrict) ' | grep -v '^CREATE SCHEMA public;' | grep -v "^COMMENT ON SCHEMA public IS 'standard public schema';"
} >"$OUT"
psql_db postgres -c "DROP DATABASE scratch_real WITH (FORCE)" >/dev/null
echo "已寫入 ${OUT#"$REPO_DIR"/}($(grep -c '^CREATE TABLE' "$OUT") 張表、$(grep -c '^CREATE VIEW' "$OUT") 個 view)"
