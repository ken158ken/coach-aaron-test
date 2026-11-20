#!/usr/bin/env bash
# 產生 database/migrations-pg/0000_baseline.sql(plans/66 §A.6.2 第 4 步 / §A.6.5)
#
# baseline = 目前的目標結構 = 對照環境 cand 的結構(雲端真實 public schema + 90-cand-strip-supabase.sql),
# 與 migration/import.sh 匯入真資料後的結構相同(migration/schema-diff.sh 驗證 0 差異)。
#
#   bash dev/scripts/make-baseline.sh            # 重新產生(雲端 schema 變了、strip 規則改了才需要)
#   bash dev/scripts/make-baseline.sh --check    # 只檢查 repo 裡那份是否仍等於現在產生的結果(verify 會跑)
#
# 作法:aaron_ref 樣板複製一個拋棄式庫 → 90-cand-strip → pg_dump --schema-only --schema=public --no-owner --no-privileges
#   → 去掉 psql 指令列(\restrict)與 public schema 本身的註解 → 檔頭寫入結構指紋(backend/db/migrate.ts fingerprint)。
# 0000 一旦在正式庫登記(切換日 baseline),就**不可再改**;之後的結構變更一律新增 0001、0002…。
source "$(dirname "$0")/lib.sh"
ensure_env
CHECK=0; [[ "${1:-}" == --check ]] && CHECK=1
OUT="$REPO_DIR/database/migrations-pg/0000_baseline.sql"
TMPDB=baseline_src
TMP="$(mktemp)"; trap 'rm -f "$TMP" "$TMP.body"' EXIT

psql_db postgres -c "DROP DATABASE IF EXISTS $TMPDB WITH (FORCE)" -c "CREATE DATABASE $TMPDB TEMPLATE aaron_ref" >/dev/null
psql_db "$TMPDB" -1 <"$DEV_DIR/schema/90-cand-strip-supabase.sql" >/dev/null
"${COMPOSE[@]}" exec -T pg pg_dump -U postgres -d "$TMPDB" --schema-only --schema=public --no-owner --no-privileges \
  --no-publications --no-subscriptions --no-security-labels --no-tablespaces \
  | grep -v -E '^\\(restrict|unrestrict) ' \
  | grep -v -E '^(COMMENT ON SCHEMA public IS |CREATE SCHEMA public;$)' \
  | grep -v -E '^-- Dumped (from|by) ' >"$TMP.body"
FP=$(cd "$REPO_DIR/backend" && DATABASE_URL="postgres://postgres:${PG_SUPERUSER_PASSWORD}@127.0.0.1:${PG_PORT}/$TMPDB" \
       node --import tsx db/migrate.ts fingerprint | sed -n 's/^structure-fingerprint: \([0-9a-f]*\).*/\1/p')
psql_db postgres -c "DROP DATABASE $TMPDB WITH (FORCE)" >/dev/null
[[ ${#FP} == 64 ]] || { echo "✗ 取不到結構指紋"; exit 1; }
SRC=$(basename "$(ls "$DEV_DIR"/schema/01-cloud-public-schema-*.sql | LC_ALL=C sort | tail -1)")
{
  echo "-- 0000_baseline — aaron-coach 純 PostgreSQL 的起始結構(plans/66 §A.6.2 / §A.6.5)"
  echo "-- 由 dev/scripts/make-baseline.sh 產生(來源:dev/schema/$SRC + dev/schema/90-cand-strip-supabase.sql);不要手改。"
  echo "-- 切換日:資料由 pg_dump 匯入(結構已在)→ \`migrate baseline\` 只登記、不執行;全新空庫(演練 / 重建)→ \`migrate up\` 會執行本檔。"
  echo "-- 之後的結構變更一律新增 0001_…、0002_…(docs/schema-migration.md)。"
  echo "-- structure-fingerprint: $FP"
  echo
  cat "$TMP.body"
} >"$TMP"
if [[ $CHECK == 1 ]]; then
  if cmp -s "$TMP" "$OUT"; then echo "✓ 0000_baseline.sql 與目前產生的結果相同(指紋 ${FP:0:12}…)"; exit 0; fi
  echo "✗ 0000_baseline.sql 與目前產生的結果不同(雲端 schema 或 strip 規則變了?):"
  diff <(grep -v '^-- structure-fingerprint' "$OUT") <(grep -v '^-- structure-fingerprint' "$TMP") | head -20
  exit 1
fi
mkdir -p "$(dirname "$OUT")"
cp "$TMP" "$OUT"
echo "✓ 已寫入 ${OUT#"$REPO_DIR"/}($(wc -l <"$OUT") 行;指紋 ${FP:0:12}…)"
