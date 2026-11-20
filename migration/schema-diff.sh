#!/usr/bin/env bash
# =====================================================================
# schema-diff.sh — 「切換日實際建出來的結構」=「對照測試驗證過的結構」?
#
#   bash migration/schema-diff.sh                 # 演練目標(aaron-mig-target 的 aaron 庫)vs 本 worktree 對照環境的 cand
#   bash migration/schema-diff.sh --cand-env <dev .env 檔>   # 指定對照環境(預設 dev/.env)
#
# 兩邊都 pg_dump --schema-only --schema=public --no-owner --no-privileges,去掉 SET / 註解行 / \restrict 後逐行 diff。
# 只有結構,沒有資料。結果寫 ~/aaron-coach-migration/reports/schema-diff-<時間>.txt;有差異 → 結束碼 1。
# 有差異時誰對:**以雲端為準**(import.sh 的產物);dev 要跟上 → 重跑 dev/scripts/extract-cloud-schema.sh(見 docs/資料搬移.md §4)。
# =====================================================================
source "$(dirname "$0")/lib.sh"
ensure_home
CAND_ENV="$REPO_DIR/dev/.env"
while [[ $# -gt 0 ]]; do
  case "$1" in
    --cand-env) CAND_ENV="$2"; shift ;;
    -h|--help) sed -n '2,12p' "$0"; exit 0 ;;
    *) die "未知參數:$1" ;;
  esac
  shift
done
[[ -f "$CAND_ENV" ]] || die "找不到對照環境設定 $CAND_ENV(先 bash dev/scripts/up.sh)"
slot=$(grep -s '^DEV_SLOT=' "$CAND_ENV" | cut -d= -f2 || true); proj=$(grep -s '^DEV_PROJECT=' "$CAND_ENV" | cut -d= -f2 || true)
proj=${proj:-aaron-pg-dev${slot/#0/}}
OUT="$MIG_HOME/reports/schema-diff-$(date -u +%Y%m%dT%H%M%SZ).txt"
DUMPOPT=(--schema-only --schema=public --no-owner --no-privileges --no-publications --no-subscriptions)
norm() { grep -vE '^(--|SET |SELECT pg_catalog\.set_config|\\(restrict|unrestrict) )' | grep -v '^$'; }
t=$(mktemp -d -p "$MIG_HOME/drill"); trap 'rm -rf "$t"' EXIT
docker exec aaron-mig-target pg_dump -U postgres -d aaron "${DUMPOPT[@]}" | norm >"$t/target.sql"
docker compose -p "$proj" -f "$REPO_DIR/dev/compose.yml" --env-file "$CAND_ENV" exec -T pg pg_dump -U postgres -d cand "${DUMPOPT[@]}" | norm >"$t/cand.sql"
{
  echo "# schema diff:cand(對照環境 $proj)vs 演練目標(import.sh 產物)$(date -u '+%F %T') UTC"
  echo "# 行數 cand $(wc -l <"$t/cand.sql")、target $(wc -l <"$t/target.sql")"
  diff -u "$t/cand.sql" "$t/target.sql" && echo "# 一致(0 行差異)"
} >"$OUT" || true
chmod 600 "$OUT"
n=$(grep -c '^[-+][^-+]' "$OUT" || true)
if [[ "$n" == 0 ]]; then log "✅ 結構一致(cand = 演練目標);$OUT"; else log "❌ $n 行差異,見 $OUT"; exit 1; fi
