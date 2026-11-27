#!/usr/bin/env bash
# =====================================================================
# storage/import.sh — 下載樹(fetch.sh 的產物)搬進 MEDIA_ROOT(backend/scripts/media-import.ts import)
#
#   bash migration/storage/import.sh --from <fetch.sh 的輸出目錄> --media-root <目錄> [--apply] [--report <檔>]
#
#   正式:--media-root ~/aaron-data/media(aaron-web 容器內 /data/media);演練:拋棄式目錄(cutover.sh --target drill 會給)
#   預設 dry-run;--apply 才寫。已存在且相同 → 略過(可重跑);已存在但不同 → 衝突、不覆寫;清單有但沒下載 / 大小不符 → 結束碼 2。
#   檔案時間設成雲端 created_at;.emptyFolderPlaceholder 不搬(與 fetch.sh 不下載一致)。
#   終端只印摘要;逐檔明細(含物件路徑)只在 --report / <from>/import-*.log。
# =====================================================================
source "$(dirname "$0")/../lib.sh"
FROM="" ROOT="" APPLY="" REPORT=""
while [[ $# -gt 0 ]]; do
  case "$1" in
    --from) FROM="$2"; shift ;;
    --media-root) ROOT="$2"; shift ;;
    --apply) APPLY=--apply ;;
    --report) REPORT="$2"; shift ;;
    -h|--help) sed -n '2,12p' "$0"; exit 0 ;;
    *) die "未知參數:$1" ;;
  esac
  shift
done
[[ -d "$FROM/tree" && -s "$FROM/objects.jsonl" ]] || die "--from 要 fetch.sh 的輸出目錄(有 tree/ 與 objects.jsonl)"
[[ -n "$ROOT" ]] || die "缺 --media-root"
FROM=$(readlink -f "$FROM"); ROOT=$(readlink -m "$ROOT")
[[ -n "$APPLY" ]] && install -d -m 750 "$ROOT"
REPORT="${REPORT:-$FROM/import-$(date -u +%Y%m%dT%H%M%SZ)${APPLY:+-apply}.json}"
LOGF="${REPORT%.json}.log"
set +e
( cd "$REPO_DIR/backend" && MEDIA_ROOT="$ROOT" node --import tsx scripts/media-import.ts import --from "$FROM/tree" --manifest "$FROM/objects.jsonl" $APPLY --report "$REPORT" ) >"$LOGF" 2>&1
rc=$?
set -e
chmod 600 "$REPORT" "$LOGF" 2>/dev/null || true
grep -v '^  ' "$LOGF" | mask >&2
[[ $rc == 0 ]] || die "搬移有衝突 / 缺檔 / 大小不符(結束碼 $rc;明細 $LOGF)"
