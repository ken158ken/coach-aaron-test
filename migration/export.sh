#!/usr/bin/env bash
# =====================================================================
# export.sh — 從 Supabase 唯讀匯出 public schema(結構 + 資料)+ 同一快照的指紋清單
#
#   bash migration/export.sh                # 輸出到 ~/aaron-coach-migration/dumps/<UTC 時間戳>/
#   bash migration/export.sh --out <目錄>   # 指定輸出目錄(必須在 ~/aaron-coach-migration 底下)
#
# 產出(目錄 700、檔案 600;**真實資料,不進 git、不複製到別處**):
#   public.dump           pg_dump -Fc(只有 public;--no-owner --no-privileges --no-publications --no-subscriptions --no-statistics;
#                         RLS / policy **保留在 dump 裡**——oracle 庫要用;純 PG 目標由 import.sh 用清單過濾掉)
#   public.dump.sha256
#   manifest.tsv          每表列數 + 內容指紋、序列值、序列欄位 max、結構物件數(sql/manifest.sql;**與 pg_dump 同一個快照**)
#   storage-objects.tsv   storage.objects 清單(bucket、name、size、mimetype、eTag、時間;給檔案儲存組;同一快照)
#   storage-buckets.tsv   storage.buckets 的 id / public(storage/fetch.sh 據此判斷能不能用公開網址下載)
#   source-info.txt       版本 / collation / 角色設定 / 擁有者與授權者 / extension / bucket 統計(只有 catalog)
#   toc.list              pg_restore -l(物件清單)
#   export.log、timings.tsv
#
# 一致性:一個 psql session 開 REPEATABLE READ READ ONLY 交易並 pg_export_snapshot(),pg_dump --snapshot 與
#   指紋 / storage 清單的 session 都 SET TRANSACTION SNAPSHOT 同一個 → 三者看到的是同一瞬間。
# 唯讀:每個連線 default_transaction_read_only=on(lib.sh src_run);只有 pg_dump 與 SELECT。
# 祕密:連線字串檔唯讀掛進容器、容器內拆出密碼放 PGPASSWORD;不在指令列、不 echo;輸出一律經 mask。
# =====================================================================
source "$(dirname "$0")/lib.sh"
ensure_home

OUT=""
while [[ $# -gt 0 ]]; do
  case "$1" in
    --out) OUT="$2"; shift ;;
    -h|--help) sed -n '2,25p' "$0"; exit 0 ;;
    *) die "未知參數:$1" ;;
  esac
  shift
done
STAMP=$(date -u +%Y%m%dT%H%M%SZ)
OUT="${OUT:-$MIG_HOME/dumps/$STAMP}"
case "$(readlink -m "$OUT")" in "$(readlink -m "$MIG_HOME")"/*) ;; *) die "輸出目錄必須在 $MIG_HOME 底下" ;; esac
[[ -e "$OUT/public.dump" ]] && die "$OUT 已有 dump,不覆蓋"
install -d -m 700 "$OUT"
trap 'lock_down "$OUT"' EXIT
export TIMINGS="$OUT/timings.tsv"; : >"$TIMINGS"
exec > >(tee -a "$OUT/export.log") 2>&1

log "匯出到 $OUT(映像 ${PG_IMAGE%%@*})"
step_begin "export:pg_dump + 指紋(同一快照)"
src_run '
cd /out
mkfifo /tmp/ctl
# 1) 持有快照的 session(交易開著直到最後)
psql -X -q -v ON_ERROR_STOP=1 "$PGSRC" </tmp/ctl >/tmp/holder.log 2>&1 &
HOLDER=$!
exec 3>/tmp/ctl
printf "%s\n" "BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;" "\\o /tmp/snap" "\\pset tuples_only on" "\\pset format unaligned" \
  "SELECT pg_export_snapshot();" "\\o" "\\o /tmp/snap.ready" "SELECT 1;" "\\o" >&3
for i in $(seq 1 150); do [ -s /tmp/snap.ready ] && break; kill -0 $HOLDER 2>/dev/null || { cat /tmp/holder.log >&2; exit 3; }; sleep 0.2; done
SNAP=$(tr -d "[:space:]" </tmp/snap)
[ -n "$SNAP" ] || { echo "沒拿到快照" >&2; cat /tmp/holder.log >&2; exit 3; }
echo "快照已建立(REPEATABLE READ READ ONLY)"
t0=$(date +%s.%N)
# 2) pg_dump(同一快照)
pg_dump -d "$PGSRC" --snapshot="$SNAP" -Fc -Z 6 --schema=public \
  --no-owner --no-privileges --no-publications --no-subscriptions --no-statistics --no-security-labels \
  -f /out/public.dump
t1=$(date +%s.%N)
# 3) 指紋 + storage 清單(同一快照)
psql -X -q -v ON_ERROR_STOP=1 "$PGSRC" >/out/manifest.tsv <<SQL
BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET TRANSACTION SNAPSHOT '"'"'$SNAP'"'"';
\\i /mig/sql/manifest.sql
COMMIT;
SQL
t2=$(date +%s.%N)
psql -X -q -v ON_ERROR_STOP=1 "$PGSRC" >/dev/null <<SQL
BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET TRANSACTION SNAPSHOT '"'"'$SNAP'"'"';
\\copy (SELECT id, public FROM storage.buckets ORDER BY id) TO '"'"'/out/storage-buckets.tsv'"'"' WITH (FORMAT csv, DELIMITER E'"'"'\\t'"'"', HEADER)
\\copy (SELECT bucket_id, name, (metadata->>'"'"'size'"'"')::bigint AS size, metadata->>'"'"'mimetype'"'"' AS mimetype, metadata->>'"'"'eTag'"'"' AS etag, created_at, updated_at FROM storage.objects ORDER BY bucket_id, name) TO '"'"'/out/storage-objects.tsv'"'"' WITH (FORMAT csv, DELIMITER E'"'"'\\t'"'"', HEADER)
COMMIT;
SQL
t3=$(date +%s.%N)
# 4) 放掉快照
printf "%s\n" "COMMIT;" "\\q" >&3; exec 3>&-; wait $HOLDER || true
# 5) 來源資訊(只有 catalog,不需同一快照)
psql -X -q "$PGSRC" -f /mig/sql/source-info.sql >/out/source-info.txt 2>&1 || echo "(source-info 有查詢失敗,見檔內)"
t4=$(date +%s.%N)
pg_restore -l /out/public.dump >/out/toc.list
sha256sum /out/public.dump | sed "s#/out/##" >/out/public.dump.sha256
awk -v a=$t0 -v b=$t1 -v c=$t2 -v d=$t3 -v e=$t4 "BEGIN{printf \"pg_dump\t%.1f\nmanifest\t%.1f\nstorage-list\t%.1f\nsource-info\t%.1f\n\", b-a, c-b, d-c, e-d}" >/out/.inner-timings
' -v "$OUT:/out" --user "$(id -u):$(id -g)" -e HOME=/tmp
step_end
cat "$OUT/.inner-timings" >>"$TIMINGS"; rm -f "$OUT/.inner-timings"
lock_down "$OUT"

# 摘要(只有聚合)
tables=$(awk -F'\t' '$1=="table"' "$OUT/manifest.tsv" | wc -l)
rows=$(awk -F'\t' '$1=="table"{s+=$3} END{print s+0}' "$OUT/manifest.tsv")
seqs=$(awk -F'\t' '$1=="seq"' "$OUT/manifest.tsv" | wc -l)
[[ "$tables" -gt 0 ]] || die "manifest 沒有任何表(匯出失敗?看 $OUT/export.log)"
log "完成:$tables 張表、$rows 列、$seqs 個序列;dump $(du -h "$OUT/public.dump" | cut -f1)"
log "下一步:bash migration/import.sh --dump $OUT …(見 docs/資料搬移.md)"
echo "$OUT"
