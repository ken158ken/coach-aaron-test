#!/usr/bin/env bash
# =====================================================================
# storage/check.sh — 檔案落地核對(切換日 storage / rewrite 步驟的關卡)
#
#   bash migration/storage/check.sh --media-root <目錄> --from <fetch.sh 輸出目錄>          # ① 清單 vs 落地
#   bash migration/storage/check.sh --media-root <目錄> --db --target drill|prod [--legacy]  # ② 資料庫引用 vs 落地
#
#   ① storage.objects 清單(objects.jsonl)的每個物件都已在 MEDIA_ROOT、內容與下載樹相同(media-import import 的 dry-run:
#      要搬 0、衝突 0、清單有但沒下載 0、大小不符 0)
#   ② backend/scripts/media-import.ts check(aaron_backup 唯讀,在目標 docker 網路上的拋棄式 node 容器跑,MEDIA_ROOT 唯讀掛入):
#      資料庫引用的每個檔都在磁碟上(缺 0)。--legacy = 改寫前也把舊 supabase.co 網址算成引用(--legacy-ref,代號不印)
#   新網址前綴 = $AARON_MEDIA_PUBLIC_BASE(預設 https://aaron-coach.com/media/;要與 rewrite.sh 的 --to 相同)
#   0 = 通過;非 0 = 不通過。終端只印摘要;明細(含物件路徑)寫在 --report-dir(預設 <media-root 旁>/…)
# =====================================================================
source "$(dirname "$0")/../lib.sh"
ROOT="" FROM="" DB=0 TARGET="" LEGACY=0 RDIR=""
while [[ $# -gt 0 ]]; do
  case "$1" in
    --media-root) ROOT="$2"; shift ;;
    --from) FROM="$2"; shift ;;
    --db) DB=1 ;;
    --target) TARGET="$2"; shift ;;
    --legacy) LEGACY=1 ;;
    --report-dir) RDIR="$2"; shift ;;
    -h|--help) sed -n '2,15p' "$0"; exit 0 ;;
    *) die "未知參數:$1" ;;
  esac
  shift
done
[[ -d "$ROOT" ]] || die "--media-root 不存在:$ROOT"
ROOT=$(readlink -f "$ROOT")
STAMP=$(date -u +%Y%m%dT%H%M%SZ)
if [[ $DB == 0 ]]; then
  [[ -n "$FROM" ]] || die "① 要 --from <fetch.sh 輸出目錄>"
  RDIR="${RDIR:-$FROM}"
  R="$RDIR/check-files-$STAMP.json"
  bash "$MIG_DIR/storage/import.sh" --from "$FROM" --media-root "$ROOT" --report "$R" || die "清單 vs 落地:有缺 / 不符"
  n=$(node -e 'const r=require(process.argv[1]);process.stdout.write(String(r.placed.length+r.conflicts.length+r.missingFromDownload.length+r.sizeMismatch.length+r.notInManifest.length))' "$R")
  ok=$(node -e 'process.stdout.write(String(require(process.argv[1]).identical.length))' "$R")
  [[ "$n" == 0 ]] || die "清單 vs 落地:$n 個不一致(未落地 / 衝突 / 缺 / 大小 / 清單外;明細 $R)"
  log "✓ 清單 vs 落地:$ok 個物件全部在 MEDIA_ROOT 且內容相同"
else
  [[ -n "$TARGET" ]] || die "② 要 --target drill|prod"
  set_target "$TARGET" aaron_backup
  RDIR="${RDIR:-$MIG_HOME/reports}"; install -d -m 700 "$RDIR"
  R="$RDIR/media-check-$TARGET-$STAMP.json"; LOGF="${R%.json}.log"
  TMPD=$(mktemp -d); trap 'rm -rf "$TMPD"' EXIT
  args=""
  if [[ $LEGACY == 1 ]]; then ref_to_file "$TMPD/ref"; export REF_FILE="$TMPD/ref"; args='--legacy-ref "$(cat /run/tgt/ref)"'; fi
  set +e
  tgt_node "node --import tsx scripts/media-import.ts check $args --report /out/r.json" \
    -v "$ROOT:/media:ro" -e MEDIA_ROOT=/media -e PUBLIC_MEDIA_BASE="${AARON_MEDIA_PUBLIC_BASE:-https://aaron-coach.com/media/}" -v "$TMPD:/out" >"$LOGF" 2>&1
  rc=$?
  set -e
  [[ -f "$TMPD/r.json" ]] && cp "$TMPD/r.json" "$R"; chmod 600 "$R" "$LOGF" 2>/dev/null || true
  grep -v '^  ' "$LOGF" >&2
  [[ $rc == 0 ]] || die "資料庫引用 vs 落地:有缺檔或錯誤(結束碼 $rc;明細 $R)"
  log "✓ 資料庫引用 vs 落地:缺 0"
fi
