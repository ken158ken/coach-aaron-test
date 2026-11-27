#!/usr/bin/env bash
# =====================================================================
# storage/fetch.sh — 依 dump 的 storage.objects 清單,把 Supabase Storage 的公開物件下載成目錄樹(plans/66 §A.5 / W8)
#
#   bash migration/storage/fetch.sh [--dump <dump 目錄>] [--out <目錄>] [--jobs 4] [--verify-etag auto|all|off]
#
#   --dump  export.sh 的產物(預設最新一份);讀 storage-objects.tsv + storage-buckets.tsv(舊 dump 沒有後者 → 從 source-info.txt 取)
#   --out   輸出目錄(預設 ~/aaron-coach-migration/storage/<UTC 時間戳>/;給既有目錄 = 續傳)。必須在 ~/aaron-coach-migration 底下
#
# 產出(700 / 600,真實資料):<out>/tree/<bucket>/<物件路徑>(media-import 的下載樹)、<out>/objects.jsonl(media-import --manifest)、
#   <out>/fetch-report.json(聚合)、<out>/fetch.log;有失敗時 <out>/fetch-failures.tsv。最後一行印 <out>。
# 下載只走公開網址(不用金鑰);私有 bucket 有物件 → 結束碼 3、什麼都不下載(要另行處理)。細節見 fetch.mjs 檔頭。
# 專案代號(ref)由連線字串檔推得、寫進暫存檔交給 node,不經指令列、不印出;所有輸出經 mask。
# =====================================================================
source "$(dirname "$0")/../lib.sh"
ensure_home
DUMP="" OUT="" JOBS=4 VERIFY=auto
while [[ $# -gt 0 ]]; do
  case "$1" in
    --dump) DUMP="$2"; shift ;;
    --out) OUT="$2"; shift ;;
    --jobs) JOBS="$2"; shift ;;
    --verify-etag) VERIFY="$2"; shift ;;
    -h|--help) sed -n '2,16p' "$0"; exit 0 ;;
    *) die "未知參數:$1" ;;
  esac
  shift
done
DUMP=$(readlink -f "${DUMP:-$(latest_dump)}")
[[ -f "$DUMP/storage-objects.tsv" ]] || die "dump 沒有 storage-objects.tsv:$DUMP"
OUT="${OUT:-$MIG_HOME/storage/$(date -u +%Y%m%dT%H%M%SZ)}"
case "$(readlink -m "$OUT")" in "$(readlink -m "$MIG_HOME")"/*) ;; *) die "輸出目錄必須在 $MIG_HOME 底下" ;; esac
install -d -m 700 "$MIG_HOME/storage" "$OUT"
TMPD=$(mktemp -d); trap 'rm -rf "$TMPD"; lock_down "$OUT"' EXIT

# bucket → public
if [[ -s "$DUMP/storage-buckets.tsv" ]]; then cp "$DUMP/storage-buckets.tsv" "$TMPD/buckets.tsv"
else
  awk -F'\t' 'f && /^[a-z0-9_-]+\t[tf]$/ {print; next} f {exit} /^id\tpublic$/ {f=1; print}' "$DUMP/source-info.txt" >"$TMPD/buckets.tsv"
fi
[[ $(wc -l <"$TMPD/buckets.tsv") -ge 2 ]] || die "找不到 bucket 公開設定(storage-buckets.tsv / source-info.txt)"

# 專案代號:direct(db.<ref>.supabase.co)或 pooler(使用者 postgres.<ref>)
ref_to_file "$TMPD/ref"

log "下載 → $OUT(dump $(basename "$DUMP"),並行 $JOBS,eTag 驗證 $VERIFY)"
set +e
node "$MIG_DIR/storage/fetch.mjs" --objects "$DUMP/storage-objects.tsv" --buckets "$TMPD/buckets.tsv" --ref-file "$TMPD/ref" \
  --out "$OUT" --jobs "$JOBS" --verify-etag "$VERIFY" 2>&1 | mask | tee -a "$OUT/fetch.log" >&2
rc=${PIPESTATUS[0]}
set -e
case $rc in
  0) ;;
  3) die "私有 bucket 有物件:公開網址下載不到,需另行處理(見 fetch.log)" ;;
  *) die "下載有失敗 / 不符(結束碼 $rc;清單在 $OUT/fetch-failures.tsv)" ;;
esac
echo "$OUT"
