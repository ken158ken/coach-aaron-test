#!/usr/bin/env bash
# =====================================================================
# storage/rewrite.sh — 資料庫內容的舊 Supabase Storage 網址 → 自家 /media/(backend/scripts/media-url-rewrite.ts)
#
#   bash migration/storage/rewrite.sh --target drill|prod [--apply] [--to https://aaron-coach.com/media/]
#
#   預設 dry-run(統計 + 預計殘留);--apply = 單一交易寫入,寫完全庫再掃一次。結束碼 0 = 沒有 supabase.co 殘留。
#   以 aaron_migrate(= aaron_owner)在目標 docker 網路上的拋棄式 node 容器跑。工具預設 SET LOCAL session_replication_role = replica
#   (不觸發 updated_at trigger)→ 目標要有 `GRANT SET ON PARAMETER session_replication_role TO aaron_owner`(PG 15+;
#   drill-bootstrap.sql / aaron-db.sh bootstrap 都有)。
#   --to 預設 $AARON_MEDIA_PUBLIC_BASE 或 https://aaron-coach.com/media/。專案代號由連線字串檔推得(唯讀掛入,不印出)。
#   終端只印摘要與各欄統計;改前 / 改後抽樣(真實網址)只在報表與 log(~/aaron-coach-migration/reports/)。
# =====================================================================
source "$(dirname "$0")/../lib.sh"
ensure_home
TARGET="" APPLY="" TO="${AARON_MEDIA_PUBLIC_BASE:-https://aaron-coach.com/media/}"
while [[ $# -gt 0 ]]; do
  case "$1" in
    --target) TARGET="$2"; shift ;;
    --apply) APPLY=--apply ;;
    --to) TO="$2"; shift ;;
    -h|--help) sed -n '2,14p' "$0"; exit 0 ;;
    *) die "未知參數:$1" ;;
  esac
  shift
done
[[ "$TO" =~ ^https://[a-z0-9.-]+/media/$ ]] || die "--to 要 https://<網域>/media/"
set_target "$TARGET" aaron_migrate
TMPD=$(mktemp -d); trap 'rm -rf "$TMPD"' EXIT
ref_to_file "$TMPD/ref"; export REF_FILE="$TMPD/ref"
STAMP=$(date -u +%Y%m%dT%H%M%SZ)
R="$MIG_HOME/reports/rewrite-$TARGET-$STAMP${APPLY:+-apply}.json"; LOGF="${R%.json}.log"
set +e
tgt_node "node --import tsx scripts/media-url-rewrite.ts --ref \"\$(cat /run/tgt/ref)\" --to '$TO' $APPLY --report /out/r.json" -v "$TMPD:/out" >"$LOGF" 2>&1
rc=$?
set -e
[[ -f "$TMPD/r.json" ]] && cp "$TMPD/r.json" "$R"; chmod 600 "$R" "$LOGF" 2>/dev/null || true
grep -v '^    ' "$LOGF" | mask >&2
[[ $rc == 0 ]] || die "網址改寫:還有 supabase.co 殘留或錯誤(結束碼 $rc;明細 $R)"
