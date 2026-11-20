#!/usr/bin/env bash
# =====================================================================
# verify.sh — 匯入後比對「來源清單(export 時同一快照算的)」與目標,輸出一頁報告
#
#   bash migration/verify.sh --dump <dump 目錄> --target drill|prod [--import-work <import 工作目錄>] [--report <檔>]
#
# 比對:
#   - 每張表列數 + 內容指紋(sql/manifest.sql,與來源同一支 SQL、同樣的 session 設定)
#   - view 能查、結果指紋相同
#   - 每個序列 last_value / is_called 相同,且 ≥ 擁有欄位 max
#   - 結構物件數:與來源相同,只差 import.sh 決策表捨棄的那些(policy / RLS / is_admin / auth 外鍵)
#   - 結構稽核(sql/audit-target.sql,含網站角色權限)
#   - 以**網站角色 aaron_app 實際登入**數每張表的列數 = 來源列數(證明 RLS 沒有擋掉任何列、權限齊全)
# 只讀:manifest 以 aaron_backup(default_transaction_read_only)跑;aaron_app 只做 SELECT count(*)。
# 報告只有聚合值(表名、列數、是否一致),不含資料內容。結束碼:全部一致 0,否則 1。
# =====================================================================
source "$(dirname "$0")/lib.sh"
ensure_home

DUMP="" TARGET="" IWORK="" REPORT=""
while [[ $# -gt 0 ]]; do
  case "$1" in
    --dump) DUMP="$2"; shift ;;
    --target) TARGET="$2"; shift ;;
    --import-work) IWORK="$2"; shift ;;
    --report) REPORT="$2"; shift ;;
    -h|--help) sed -n '2,18p' "$0"; exit 0 ;;
    *) die "未知參數:$1" ;;
  esac
  shift
done
[[ -n "$DUMP" ]] || DUMP=$(latest_dump)
DUMP=$(readlink -f "$DUMP")
[[ -f "$DUMP/manifest.tsv" ]] || die "找不到來源清單 $DUMP/manifest.tsv"
case "$TARGET" in
  drill) NET=aaron-mig-net HOST=aaron-mig-target SEC="$MIG_HOME/drill/secrets" ;;
  prod)  NET=aaron-db-net  HOST=aaron-db        SEC="$HOME/.config/aaron-coach/pg" ;;
  *) die "--target 要 drill 或 prod" ;;
esac
[[ -n "$IWORK" ]] || IWORK=$(ls -1d "$DUMP"/import-"$TARGET"-* 2>/dev/null | LC_ALL=C sort | tail -1 || true)
[[ -n "$IWORK" && -f "$IWORK/decisions.tsv" ]] || die "找不到 import 工作目錄(含 decisions.tsv);用 --import-work 指定"
OUT="$IWORK/verify-$(date -u +%Y%m%dT%H%M%SZ)"
install -d -m 700 "$OUT"
trap 'lock_down "$OUT"' EXIT
REPORT="${REPORT:-$OUT/report.md}"
export TIMINGS="$OUT/timings.tsv"; : >"$TIMINGS"
ME=(--user "$(id -u):$(id -g)" -e HOME=/tmp)
export TGT_NET="$NET" TGT_HOST="$HOST" TGT_DB=aaron TGT_PORT=5432

step_begin "verify:目標指紋(aaron_backup,唯讀)"
TGT_USER=aaron_backup TGT_PWFILE="$SEC/aaron_backup.pw" \
  tgt_run 'psql -X -q -v ON_ERROR_STOP=1 <<SQL
BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
\i /mig/sql/manifest.sql
COMMIT;
SQL' "${ME[@]}" >"$OUT/target-manifest.tsv" || { grep -v '^table' "$OUT/target-manifest.tsv" | head -5 >&2; die "目標指紋失敗"; }
step_end

step_begin "verify:結構稽核"
TGT_USER=aaron_backup TGT_PWFILE="$SEC/aaron_backup.pw" \
  tgt_run 'psql -X -q -v ON_ERROR_STOP=1 -f /mig/sql/audit-target.sql' "${ME[@]}" >"$OUT/audit.tsv" || { cat "$OUT/audit.tsv" >&2; die "稽核查詢失敗"; }
step_end

step_begin "verify:以 aaron_app 登入數列數"
TGT_USER=aaron_app TGT_PWFILE="$SEC/aaron_app.pw" \
  tgt_run 'psql -X -q -f /mig/sql/app-rows.sql' "${ME[@]}" >"$OUT/app-rows.tsv" || { grep -v '^app_rows' "$OUT/app-rows.tsv" | head -5 >&2; die "aaron_app 數列數失敗"; }
step_end

# ---------------------------------------------------------------- 比對
S="$DUMP/manifest.tsv" T="$OUT/target-manifest.tsv"
fails=()
cmp_kind() { # <kind> → 不一致的名稱列表
  { diff <(awk -F'\t' -v k="$1" '$1==k' "$S" | LC_ALL=C sort) <(awk -F'\t' -v k="$1" '$1==k' "$T" | LC_ALL=C sort) || true; } \
    | awk -F'\t' '/^[<>]/{sub(/^[<>] /,""); print $2}' | LC_ALL=C sort -u
}
for k in table view seq ident; do
  bad=$(cmp_kind "$k")
  [[ -z "$bad" ]] || fails+=("$k 不一致:$(tr '\n' ' ' <<<"$bad")")
done
# 結構物件數:預期差 = 決策表捨棄數
drop_of() { awk -F'\t' -v p="$1" '$1=="drop" && index($2, p)==1' "$IWORK/decisions.tsv" | wc -l; }
declare -A EXPECT_DROP=(
  [policies]=$(drop_of "POLICY ")
  [rls_enabled_tables]=$(drop_of "ROW SECURITY ")
  [functions]=$(drop_of "FUNCTION ")
  [constraint_f]=$(drop_of "FK CONSTRAINT ")
)
OBJ_TABLE=""
while IFS=$'\t' read -r _ k sv; do
  tv=$(awk -F'\t' -v k="$k" '$1=="obj" && $2==k{print $3}' "$T"); tv=${tv:-0}
  exp=$(( sv - ${EXPECT_DROP[$k]:-0} ))
  mark="✓"; [[ "$tv" == "$exp" ]] || { mark="✗"; fails+=("物件數 $k:來源 $sv、預期 $exp、目標 $tv"); }
  OBJ_TABLE+="| $k | $sv | ${EXPECT_DROP[$k]:-0} | $tv | $mark |"$'\n'
done < <(awk -F'\t' '$1=="obj"' "$S")
# 稽核
abad=$(awk -F'\t' '$1=="check" && $4!="OK"{print $2"="$3}' "$OUT/audit.tsv" | tr '\n' ' ')
[[ -z "$abad" ]] || fails+=("結構稽核 FAIL:$abad")
[[ $(awk -F'\t' '$1=="check"' "$OUT/audit.tsv" | wc -l) -gt 10 ]] || fails+=("結構稽核沒有輸出")
# aaron_app 看得到的列數 = 來源列數
appbad=$(join -t $'\t' -j1 <(awk -F'\t' '$1=="table"{print $2"\t"$3}' "$S" | LC_ALL=C sort) \
                          <(awk -F'\t' '$1=="app_rows"{print $2"\t"$3}' "$OUT/app-rows.tsv" | LC_ALL=C sort) -a1 \
         | awk -F'\t' '$2!=$3{print $1}' | tr '\n' ' ')
[[ -z "$appbad" ]] || fails+=("aaron_app 看到的列數與來源不同:$appbad")

# ---------------------------------------------------------------- 報告
ntab=$(awk -F'\t' '$1=="table"' "$S" | wc -l); nrows=$(awk -F'\t' '$1=="table"{s+=$3}END{print s+0}' "$S")
nseq=$(awk -F'\t' '$1=="seq"' "$S" | wc -l); nview=$(awk -F'\t' '$1=="view"' "$S" | wc -l)
verdict=$([[ ${#fails[@]} == 0 ]] && echo "✅ 全部一致" || echo "❌ 有 ${#fails[@]} 項不一致")
{
  echo "# 搬移驗證報告($TARGET)"
  echo
  echo "- 時間(UTC):$(date -u '+%Y-%m-%d %H:%M:%S')"
  echo "- 來源快照:$(basename "$DUMP")(dump sha256 $(cut -c1-12 "$DUMP/public.dump.sha256")…)"
  echo "- 結果:**$verdict**"
  echo "- 表 $ntab 張、總列數 $nrows、序列 $nseq 個、view $nview 個"
  echo
  if [[ ${#fails[@]} -gt 0 ]]; then echo "## 不一致"; printf -- '- %s\n' "${fails[@]}"; echo; fi
  echo "## 結構物件數"
  echo
  echo "| 種類 | 來源 | 決策表捨棄 | 目標 | |"
  echo "|---|---:|---:|---:|---|"
  printf '%s' "$OBJ_TABLE"
  echo
  echo "## 結構稽核(sql/audit-target.sql)"
  echo
  echo "| 檢查 | 值 | 結果 |"
  echo "|---|---:|---|"
  awk -F'\t' '$1=="check"{printf "| %s | %s | %s |\n", $2, $3, $4}' "$OUT/audit.tsv"
  echo
  echo "## 每張表(列數 / 內容指紋 / aaron_app 可見列數)"
  echo
  echo "| 表 | 列數 | 指紋 | aaron_app |"
  echo "|---|---:|---|---|"
  join -t $'\t' -j1 <(awk -F'\t' '$1=="table"{print $2"\t"$3"\t"$4}' "$S" | LC_ALL=C sort) \
                    <(awk -F'\t' '$1=="table"{print $2"\t"$3"\t"$4}' "$T" | LC_ALL=C sort) -a1 \
    | join -t $'\t' -j1 - <(awk -F'\t' '$1=="app_rows"{print $2"\t"$3}' "$OUT/app-rows.tsv" | LC_ALL=C sort) -a1 \
    | awk -F'\t' '{printf "| %s | %s | %s | %s |\n", $1, $2, ($3==$5 && $2==$4 ? "✓" : "✗"), ($6==$2 ? "✓" : "✗ " $6)}'
  echo
  echo "## 序列"
  echo
  echo "序列 $nseq 個:$([[ -z "$(cmp_kind seq)" ]] && echo '值全部相同' || echo "不同:$(cmp_kind seq | tr '\n' ' ')");擁有欄位 max ≤ 序列值:$(awk -F'\t' '$2=="sequences_behind_max"{print ($4=="OK"?"✓":"✗ "$3" 個落後")}' "$OUT/audit.tsv")"
  echo
  echo "## 耗時"
  echo
  awk -F'\t' '{printf "- %s:%s 秒\n", $1, $2}' "$TIMINGS"
} >"$REPORT"
chmod 600 "$REPORT"
log "$verdict(報告 $REPORT)"
[[ ${#fails[@]} == 0 ]]
