#!/usr/bin/env bash
# =====================================================================
# stats.sh — 演練庫上的統計 → 給規劃與檔案儲存組(pure-pg-st)的清單檔(**只有聚合,沒有網址與資料內容**)
#
#   bash migration/stats.sh [--dump <dump 目錄>]     # 演練庫(drill.sh up/import 之後)
#
# 輸出 ~/aaron-coach-migration/reports/:
#   db-stats-<時間>.md            列數級距、最大的表、超過 1000 列的表(KD-06 / P-13 / P-14 / P-21 相關)
#   storage-url-inventory-<時間>.md / .tsv
#                                 資料庫內 supabase.co 出現在哪些「表.欄」、各幾筆幾處、網址型態 / bucket 分布、
#                                 引用的物件是否在 storage.objects 清單裡(數量)
# =====================================================================
source "$(dirname "$0")/lib.sh"
ensure_home
DUMP=""
while [[ $# -gt 0 ]]; do case "$1" in --dump) DUMP="$2"; shift ;; *) die "未知參數:$1" ;; esac; shift; done
DUMP=$(readlink -f "${DUMP:-$(latest_dump)}")
[[ -f "$DUMP/storage-objects.tsv" ]] || die "找不到 $DUMP/storage-objects.tsv"
STAMP=$(date -u +%Y%m%dT%H%M%SZ)
RAW="$MIG_HOME/reports/.stats-$STAMP.tsv"
export TGT_NET=aaron-mig-net TGT_HOST=aaron-mig-target TGT_DB=aaron TGT_USER=postgres TGT_PWFILE="$MIG_HOME/drill/secrets/postgres.pw"
step_begin "stats:演練庫統計"
tgt_run 'psql -X -q -v ON_ERROR_STOP=1 -f /mig/sql/stats.sql' -v "$DUMP:/stats:ro" --user "$(id -u):$(id -g)" -e HOME=/tmp >"$RAW" \
  || { grep -v $'\t' "$RAW" >&2; rm -f "$RAW"; die "統計失敗"; }
step_end
sec() { awk -F'\t' -v k="$1" '$1==k' "$RAW"; }

DB="$MIG_HOME/reports/db-stats-$STAMP.md"
{
  echo "# 資料庫統計(真資料演練;只有聚合)"
  echo
  echo "- 來源快照:$(basename "$DUMP");資料庫大小(演練庫):$(sec db_bytes | awk -F'\t' '{printf "%.1f MB", $2/1048576}')"
  echo "- 表 $(awk -F'\t' '$1=="bucket"{s+=$3} END{print s}' "$RAW") 張、總列數 $(awk -F'\t' '$1=="bucket"{s+=$4} END{print s}' "$RAW")"
  echo
  echo "## 列數級距"
  echo
  echo "| 級距 | 表數 | 列數合計 |"; echo "|---|---:|---:|"
  sec bucket | awk -F'\t' '{printf "| %s | %s | %s |\n", $2, $3, $4}'
  echo
  echo "## 列數最多的 10 張表"
  echo
  echo "| 表 | 列數 | 大小 |"; echo "|---|---:|---:|"
  sec top_rows | awk -F'\t' '{printf "| %s | %s | %.0f KB |\n", $2, $3, $4/1024}'
  echo
  echo "## 佔空間最多的 10 張表"
  echo
  echo "| 表 | 列數 | 大小 |"; echo "|---|---:|---:|"
  sec top_bytes | awk -F'\t' '{printf "| %s | %s | %.0f KB |\n", $2, $3, $4/1024}'
  echo
  echo "## 超過 1000 列的表(PostgREST max-rows 1000;KD-06 / P-13 / P-14 / P-21)"
  echo
  if [[ -z "$(sec over_1000)" ]]; then echo "沒有。"; else
    echo "| 表 | 列數 |"; echo "|---|---:|"; sec over_1000 | awk -F'\t' '{printf "| %s | %s |\n", $2, $3}'; fi
} >"$DB"

INV="$MIG_HOME/reports/storage-url-inventory-$STAMP.md"
{
  echo "# 資料庫內 supabase.co 網址清單(給檔案儲存組;只有數量與型態,沒有網址本身)"
  echo
  echo "- 來源快照:$(basename "$DUMP")(與 storage.objects 清單同一快照)"
  read -r _ ncol nrow nocc < <(sec url_total | tr '\t' ' ')
  echo "- 出現在 **${ncol:-0} 個表.欄**、**${nrow:-0} 列**、共 **${nocc:-0} 處**"
  echo "- 不同的專案 ref:$(sec url_refs | cut -f2) 個;scheme:$(sec url_scheme | awk -F'\t' '{printf "https %s、http %s、其他(無 scheme / 相對)%s", $2, $3, $4}')"
  echo "- 對帳:regex 抓到 $(sec url_reconcile | cut -f2) 個網址 / 字樣 supabase.co 出現 $(sec url_reconcile | cut -f3) 次$(sec url_reconcile | awk -F'\t' '{print ($2==$3) ? "(一致,沒有抓不到的寫法)" : "(不一致!有非標準寫法,改寫工具要另外處理)"}')"
  echo
  echo "## 依表.欄"
  echo
  echo "| 表.欄 | 含網址的列數 | 出現次數 |"; echo "|---|---:|---:|"
  sec url_hits | awk -F'\t' '{printf "| %s | %s | %s |\n", $2, $3, $4}'
  echo
  echo "## 依型態 / bucket"
  echo
  echo "| 型態 | bucket | 網址數 | 帶查詢字串 | 非 https:// 開頭 | JSON 跳脫 \\/ | 含 %xx 編碼 |"; echo "|---|---|---:|---:|---:|---:|---:|"
  sec url_kind | awk -F'\t' '{printf "| %s | %s | %s | %s | %s | %s | %s |\n", $2, $3, $4, $5, $6, $7, $8}'
  echo
  echo "## 依表.欄 × 型態 × bucket"
  echo
  echo "| 表.欄 | 型態 | bucket | 網址數 |"; echo "|---|---|---|---:|"
  sec url_by_column | awk -F'\t' '{printf "| %s | %s | %s | %s |\n", $2, $3, $4, $5}'
  echo
  echo "## 引用 vs storage.objects(object/public 網址)"
  echo
  echo "| bucket | 引用的不同物件 | 清單裡有 | 清單裡沒有(破圖候選) |"; echo "|---|---:|---:|---:|"
  sec ref_vs_objects | awk -F'\t' '{printf "| %s | %s | %s | %s |\n", $2, $3, $4, $5}'
  echo
  echo "### storage.objects 各 bucket(export 同一快照)"
  echo
  echo "| bucket | 物件數 | 總大小 | 資料庫內容沒以網址引用 |"; echo "|---|---:|---:|---:|"
  join -t $'\t' -a1 -e 0 -o 0,1.2,1.3,2.2 <(sec objects | cut -f2- | LC_ALL=C sort) <(sec objects_unreferenced | cut -f2- | LC_ALL=C sort) \
    | awk -F'\t' '{printf "| %s | %s | %.1f MB | %s |\n", $1, $2, $3/1048576, $4}'
  echo
  echo "> 「沒以網址引用」不等於孤兒:有些欄位存的是 bucket 內路徑(如 image_path / file_path),不含 supabase.co。"
} >"$INV"
# 機器可讀(給 pure-pg-st 的工具當輸入):只有聚合列
grep -E $'^(url_hits|url_kind|url_by_column|url_total|url_refs|url_scheme|url_reconcile|ref_vs_objects|objects|objects_unreferenced)\t' "$RAW" >"${INV%.md}.tsv"
rm -f "$RAW"
chmod 600 "$DB" "$INV" "${INV%.md}.tsv"
log "寫入 $DB"
log "寫入 $INV(+ .tsv)"
