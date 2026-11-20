#!/usr/bin/env bash
# =====================================================================
# cutover.sh — 切換日(plans/66 §C.2 / W12)資料庫部分的腳本**骨架**
#
# ⚠ 2026-11-21:只寫好、**沒有對正式環境執行過**。真資料演練用的是 drill.sh(拋棄式),步驟與工具相同。
#
#   bash migration/cutover.sh plan                     # 列出步驟與每步狀態(預設;不做任何事)
#   bash migration/cutover.sh run --dry-run            # 每步只印要做什麼
#   bash migration/cutover.sh run                      # 從第一個沒完成的步驟開始,失敗即停
#   bash migration/cutover.sh run --from <步驟>        # 從指定步驟開始(重跑)
#   bash migration/cutover.sh run --only <步驟>        # 只跑一步
#   bash migration/cutover.sh unfreeze                 # 回退:雲端寫入權 GRANT 回去
#   bash migration/cutover.sh rollback-info            # 印回退步驟
#
# 步驟(每步完成寫進 ~/aaron-coach-migration/cutover/<run>/state;同一個 run 重跑會跳過已完成的步驟):
#   preflight    前置檢查:其他工作包是否已合併(見 PREREQ)、aaron-db 在跑、aaron 庫是空的、連線字串檔、磁碟
#   stop-site    停 autodeploy timer + aaron-web(relay 維護頁自動接手)——要輸入 STOP
#   freeze       凍結雲端:REVOKE 網站角色對 public 的寫入權(sql/freeze-cloud.sql)——要輸入 FREEZE
#   export       最終匯出(export.sh;同一快照的指紋 + storage.objects 清單)
#   import       匯入正式 aaron 庫(import.sh --target prod;aaron_migrate;單一交易)——要輸入 IMPORT
#   bootstrap    bash ~/aaron-coach/db/bin/aaron-db.sh bootstrap(補 aaron_app 等授權)
#   verify       verify.sh --target prod(列數 / 指紋 / 序列 / 結構 / aaron_app 可見列數)
#   storage      【等 pure-pg-st 合併】檔案下載 + 落地核對(AARON_STORAGE_FETCH / AARON_STORAGE_CHECK)
#   rewrite      【等 pure-pg-st 合併】資料庫內網址改寫(AARON_STORAGE_REWRITE)
#   residual     改寫後全庫 supabase.co 必須為 0(sql/residual-supabase.sql)
#   baseline     【等 W1 migrate.ts】把目前結構登記為 schema_migrations baseline
#   next         印下一步(.env、合併、autodeploy、冒煙、備份)
# =====================================================================
source "$(dirname "$0")/lib.sh"
ensure_home

STEPS=(preflight stop-site freeze export import bootstrap verify storage rewrite residual baseline next)
AARON_DB_SH="$HOME/aaron-coach/db/bin/aaron-db.sh"
PG_SECRETS="$HOME/.config/aaron-coach/pg"
# 其他工作包提供的介面(合併後才存在;路徑可用環境變數覆寫)
AARON_STORAGE_FETCH="${AARON_STORAGE_FETCH:-$MIG_DIR/storage/fetch.sh}"     # 參數:--dump <dump 目錄>;下載全部物件到 ~/aaron-data/media
AARON_STORAGE_CHECK="${AARON_STORAGE_CHECK:-$MIG_DIR/storage/check.sh}"     # 參數:--dump <dump 目錄>;storage.objects 清單 vs 落地檔案,缺漏 0 才 exit 0
AARON_STORAGE_REWRITE="${AARON_STORAGE_REWRITE:-$MIG_DIR/storage/rewrite.sh}" # 參數:--target prod;資料庫內網址改寫(改前改後報表)
AARON_MIGRATE_BASELINE="${AARON_MIGRATE_BASELINE:-}"                         # W1 的 migrate.ts baseline 指令(還沒有)

cmd="${1:-plan}"; shift || true
DRY=0 FROM="" ONLY="" RUN_ID="${CUTOVER_RUN:-}"
while [[ $# -gt 0 ]]; do
  case "$1" in
    --dry-run) DRY=1 ;;
    --from) FROM="$2"; shift ;;
    --only) ONLY="$2"; shift ;;
    --run) RUN_ID="$2"; shift ;;
    *) die "未知參數:$1" ;;
  esac
  shift
done
CUT_HOME="$MIG_HOME/cutover"; install -d -m 700 "$CUT_HOME"
RUN_ID="${RUN_ID:-$(ls -1 "$CUT_HOME" 2>/dev/null | LC_ALL=C sort | tail -1)}"
RUN_ID="${RUN_ID:-$(date -u +%Y%m%dT%H%M%SZ)}"
RUN_DIR="$CUT_HOME/$RUN_ID"; STATE="$RUN_DIR/state"
done_step() { grep -qx "$1" "$STATE" 2>/dev/null; }
mark() { echo "$1" >>"$STATE"; }
confirm() { # confirm <字>:要人親手輸入
  [[ $DRY == 1 ]] && { log "(dry-run:這步要輸入 $1)"; return 0; }
  local a; read -rp "輸入 $1 繼續(其他任何輸入 = 中止): " a; [[ "$a" == "$1" ]] || die "中止"
}
run_or_echo() { if [[ $DRY == 1 ]]; then log "(dry-run)$*"; else "$@"; fi; }
dump_dir() { cat "$RUN_DIR/dump" 2>/dev/null || die "還沒有 export(本 run 沒有 dump 目錄記錄)"; }

# ---------------------------------------------------------------- 各步
PREREQ_MSG=()
s_preflight() {
  local ok=1
  # 1) 程式面:其他工作包是否已合併進目前分支
  ( cd "$REPO_DIR" && node scripts/check-db-calls.mjs --strict >/dev/null 2>&1 ) || { PREREQ_MSG+=("W4:check:db --strict 沒過(還有 from 鏈)"); ok=0; }
  grep -rqs "supabase" "$REPO_DIR/backend/config/supabase.ts" 2>/dev/null && PREREQ_MSG+=("W7:backend/config/supabase.ts 還在(殘留清理未合併)")
  [[ -x "$AARON_STORAGE_FETCH" && -x "$AARON_STORAGE_CHECK" && -x "$AARON_STORAGE_REWRITE" ]] \
    || PREREQ_MSG+=("W6(pure-pg-st):檔案下載 / 核對 / 網址改寫工具不在 $MIG_DIR/storage/(或設 AARON_STORAGE_* 指到它們)")
  [[ -n "$AARON_MIGRATE_BASELINE" ]] || PREREQ_MSG+=("W1:migrate.ts baseline 指令未提供(AARON_MIGRATE_BASELINE)")
  # 2) 環境
  [[ -r "$SRC_URL_FILE" ]] || { PREREQ_MSG+=("Supabase 連線字串檔不存在"); ok=0; }
  docker ps --format '{{.Names}}' | grep -qx aaron-db || { PREREQ_MSG+=("aaron-db 沒在跑(bash $AARON_DB_SH up)"); ok=0; }
  if [[ $DRY == 1 ]]; then log "(dry-run)不查正式 aaron 庫(會檢查:public 是空的、collation = ICU en-US)"
  elif docker ps --format '{{.Names}}' | grep -qx aaron-db; then
    local n; n=$(docker exec aaron-db psql -X -At -h /var/run/postgresql -U postgres -d aaron \
      -c "SELECT count(*) FROM pg_class WHERE relnamespace = 'public'::regnamespace AND relkind IN ('r','v','S')" 2>/dev/null || echo "?")
    [[ "$n" == 0 ]] || PREREQ_MSG+=("正式 aaron 庫 public 不是空的($n 個物件)→ import 會停;確定要重來才用 --from import 並在 import 步驟加 --wipe")
    local loc; loc=$(docker exec aaron-db psql -X -At -h /var/run/postgresql -U postgres -c "SELECT datlocprovider || ' ' || coalesce(datlocale, datcollate) FROM pg_database WHERE datname='aaron'" 2>/dev/null || true)
    [[ "$loc" == "i en-US" ]] || PREREQ_MSG+=("collation:aaron 庫是「$loc」,雲端是 ICU en-US(docs/資料搬移.md §6 風險 R1;空庫時可 recreate-db)")
  fi
  local free; free=$(df -Pm "$MIG_HOME" | awk 'NR==2{print $4}'); [[ "$free" -gt 2048 ]] || { PREREQ_MSG+=("$MIG_HOME 剩不到 2 GB"); ok=0; }
  if [[ ${#PREREQ_MSG[@]} -gt 0 ]]; then printf '  - %s\n' "${PREREQ_MSG[@]}" >&2; fi
  [[ $ok == 1 ]] || die "前置檢查有阻擋項"
  [[ ${#PREREQ_MSG[@]} == 0 ]] || { log "上面是警告(之後的步驟會用到;沒補齊時那幾步會停)"; confirm CONTINUE; }
}
s_stop_site() {
  confirm STOP
  run_or_echo systemctl --user stop aaron-autodeploy.timer
  run_or_echo docker stop -t 20 aaron-web
  log "relay 維護頁應已接手:curl -sI https://aaron-coach.com/ 看 503 / 維護頁"
}
s_freeze() {
  confirm FREEZE
  if [[ $DRY == 1 ]]; then log "(dry-run)對雲端跑 sql/freeze-cloud.sql"; return; fi
  SRC_WRITE_PURPOSE=freeze-cloud src_run 'psql -X -q -v ON_ERROR_STOP=1 "$PGSRC" -f /mig/sql/freeze-cloud.sql -At' | tee "$RUN_DIR/freeze.out"
  [[ "$(grep -E '^[0-9]+$' "$RUN_DIR/freeze.out" | tail -1)" == 0 ]] || die "凍結後仍有可寫的表"
}
s_export() {
  if [[ $DRY == 1 ]]; then log "(dry-run)bash migration/export.sh --out $MIG_HOME/dumps/cutover-$RUN_ID"; return; fi
  local d; d=$(bash "$MIG_DIR/export.sh" --out "$MIG_HOME/dumps/cutover-$RUN_ID" | tail -1)
  echo "$d" >"$RUN_DIR/dump"
}
s_import() {
  confirm IMPORT
  if [[ $DRY == 1 ]]; then log "(dry-run)import.sh --dump <dump> --target prod"; bash "$MIG_DIR/import.sh" --dump "$(dump_dir 2>/dev/null || latest_dump)" --target prod --dry-run; return; fi
  AARON_CUTOVER_CONFIRMED=yes-import-into-production bash "$MIG_DIR/import.sh" --dump "$(dump_dir)" --target prod ${IMPORT_WIPE:+--wipe}
}
s_bootstrap() { run_or_echo bash "$AARON_DB_SH" bootstrap; }
s_verify() {
  if [[ $DRY == 1 ]]; then log "(dry-run)verify.sh --dump <dump> --target prod"; return; fi
  bash "$MIG_DIR/verify.sh" --dump "$(dump_dir)" --target prod --report "$RUN_DIR/verify-report.md"
}
s_storage() {
  [[ -x "$AARON_STORAGE_FETCH" && -x "$AARON_STORAGE_CHECK" ]] || die "等 pure-pg-st 合併:找不到 $AARON_STORAGE_FETCH / $AARON_STORAGE_CHECK"
  run_or_echo bash "$AARON_STORAGE_FETCH" --dump "$(dump_dir)"
  run_or_echo bash "$AARON_STORAGE_CHECK" --dump "$(dump_dir)"
}
s_rewrite() {
  [[ -x "$AARON_STORAGE_REWRITE" ]] || die "等 pure-pg-st 合併:找不到 $AARON_STORAGE_REWRITE"
  run_or_echo bash "$AARON_STORAGE_REWRITE" --target prod
}
s_residual() {
  if [[ $DRY == 1 ]]; then log "(dry-run)sql/residual-supabase.sql(aaron_backup)必須 0"; return; fi
  TGT_NET=aaron-db-net TGT_HOST=aaron-db TGT_DB=aaron TGT_USER=aaron_backup TGT_PWFILE="$PG_SECRETS/aaron_backup.pw" \
    tgt_run 'psql -X -q -f /mig/sql/residual-supabase.sql' --user "$(id -u):$(id -g)" -e HOME=/tmp >"$RUN_DIR/residual.tsv"
  if [[ -s "$RUN_DIR/residual.tsv" ]]; then awk -F'\t' '{print "  殘留 "$2": "$3" 列"}' "$RUN_DIR/residual.tsv" >&2; die "資料庫內還有 supabase.co"; fi
  log "殘留 supabase.co = 0"
}
s_baseline() {
  [[ -n "$AARON_MIGRATE_BASELINE" ]] || die "等 W1:migrate.ts baseline 指令(AARON_MIGRATE_BASELINE)"
  run_or_echo bash -c "$AARON_MIGRATE_BASELINE"
}
s_next() {
  cat >&2 <<EOF

資料庫部分完成。接下來(plans/66 §C.2 步驟 6–8,不在這支腳本):
  1. ~/aaron-coach/.env:拿掉 SUPABASE_* / VITE_SUPABASE_*;加 ~/.config/aaron-coach/pg/app.env 的 DATABASE_URL、MEDIA_ROOT、PUBLIC_MEDIA_BASE
  2. 合併 pure-pg(含 W4–W7)→ bash ~/aaron-coach/scripts/autodeploy.sh(green 驗過才換)
  3. 冒煙:smoke.sh + smoke-test.mjs + 人工清單(登入、預約、聊天即時、通知、回饋私有圖、上傳、匯出、4 支 cron)
  4. systemctl --user start aaron-autodeploy.timer;確認 aaron-db 複寫 / 備份 timer(aaron-db.sh status)
  5. 保留:$(dump_dir 2>/dev/null || echo '<dump>')(最後的雲端匯出;30 天後依 §C.3 收尾)
回退:bash migration/cutover.sh rollback-info
EOF
}
fn_of() { echo "s_${1//-/_}"; }

case "$cmd" in
  plan)
    log "run:$RUN_ID(狀態檔 $STATE)"
    for s in "${STEPS[@]}"; do printf '  %-10s %s\n' "$s" "$(done_step "$s" && echo '✓ 完成' || echo '·')"; done ;;
  run)
    install -d -m 700 "$RUN_DIR"; touch "$STATE"
    export TIMINGS="$RUN_DIR/timings.tsv"
    exec > >(tee -a "$RUN_DIR/cutover.log") 2>&1
    started=0; [[ -z "$FROM" ]] && started=1
    for s in "${STEPS[@]}"; do
      [[ -n "$ONLY" && "$s" != "$ONLY" ]] && continue
      [[ "$s" == "$FROM" ]] && started=1
      [[ $started == 1 || -n "$ONLY" ]] || continue
      if [[ -z "$ONLY" && -z "$FROM" ]] && done_step "$s"; then log "· $s 已完成(跳過)"; continue; fi
      step_begin "cutover:$s"
      "$(fn_of "$s")"
      step_end
      [[ $DRY == 1 ]] || mark "$s"
    done ;;
  unfreeze)
    confirm UNFREEZE
    SRC_WRITE_PURPOSE=freeze-cloud src_run 'psql -X -q -v ON_ERROR_STOP=1 "$PGSRC" -f /mig/sql/unfreeze-cloud.sql -At' ;;
  rollback-info)
    cat <<'EOF'
回退(plans/66 §C.3;docs/資料搬移.md §7):
  1. bash migration/cutover.sh unfreeze                       # 雲端寫入權 GRANT 回去
  2. ~/aaron-coach/.env 改回舊值(SUPABASE_*),部署舊 tag(pre-pure-pg-20261121)→ autodeploy 一輪
  3. 正式 aaron 庫不用動(舊版不連它);要重來:cutover.sh run --from import(IMPORT_WIPE=1 會先清空 public)
  4. 切換後若已有新寫入要搬回雲端:反向工具尚未實作(docs/資料搬移.md §8 沒做的)
EOF
    ;;
  *) sed -n '2,32p' "$0" ;;
esac
