#!/usr/bin/env bash
# =====================================================================
# cutover.sh — 切換日(plans/66 §C.2 / W12)資料庫 + 檔案部分
#
# ⚠ 2026-11-21:正式模式(--target prod,預設)**沒有對正式環境執行過**;演練模式(--target drill)已對拋棄式目標實跑。
#
#   bash migration/cutover.sh plan  [--target drill|prod]          # 列出步驟與每步狀態(不做任何事)
#   bash migration/cutover.sh run   [--target drill|prod] --dry-run # 每步只印要做什麼
#   bash migration/cutover.sh run   [--target drill|prod]           # 從第一個沒完成的步驟開始,失敗即停
#   bash migration/cutover.sh run   … --from <步驟> / --only <步驟> / --run <run id> / --media-root <目錄>
#   bash migration/cutover.sh unfreeze                              # 回退:雲端寫入權 GRANT 回去
#   bash migration/cutover.sh rollback-info                         # 印回退步驟
#
# --target prod(預設):正式 aaron-db 的 aaron 庫 + MEDIA_ROOT ~/aaron-data/media;危險步驟要輸入確認字(STOP / FREEZE / IMPORT)。
# --target drill:drill.sh 的拋棄式 aaron-mig-target(tmpfs、internal 網路)+ 演練 media 目錄
#   (預設 ~/aaron-coach-migration/drill/media-<run>);**stop-site / freeze 一律只印不做**(絕不停正式站、絕不寫 Supabase);
#   export 照做(對 Supabase 唯讀)。狀態檔分開:~/aaron-coach-migration/cutover-drill/<run>/。
#   演練完:bash migration/drill.sh down;rm -rf 演練 media 目錄(下載樹 ~/aaron-coach-migration/storage/cutover-<run>/ 保留)。
#
# 步驟(每步完成寫進 <cutover 目錄>/<run>/state;同一個 run 重跑會跳過已完成的步驟;耗時在 timings.tsv):
#   preflight    前置檢查:程式面(check:db、Supabase 殘留、工具齊全)、目標在跑、aaron 庫是空的、collation、連線字串檔、磁碟
#   stop-site    停 autodeploy timer + aaron-web(relay 維護頁自動接手)——要輸入 STOP(drill:只印)
#   freeze       凍結雲端:REVOKE 網站角色對 public 的寫入權(sql/freeze-cloud.sql)——要輸入 FREEZE(drill:只印)
#   export       最終匯出(export.sh;同一快照的指紋 + storage.objects / buckets 清單)
#   import       匯入目標 aaron 庫(import.sh;aaron_migrate;單一交易)——prod 要輸入 IMPORT
#   bootstrap    授權(prod:aaron-db.sh bootstrap;drill:drill.sh grants)
#   verify       verify.sh(列數 / 指紋 / 序列 / 結構 / aaron_app 可見列數)
#   storage      storage/fetch.sh(公開網址下載)→ storage/import.sh --apply(搬進 MEDIA_ROOT)→ storage/check.sh(清單 vs 落地 0 缺)
#   rewrite      storage/rewrite.sh dry-run → --apply(舊網址 → https://aaron-coach.com/media/)→ storage/check.sh --db(引用 vs 落地 0 缺)
#   residual     改寫後全庫 supabase.co 必須為 0(sql/residual-supabase.sql,aaron_backup 唯讀)
#   baseline     backend/db/migrate.ts:baseline(比對結構指紋後登記 0000)→ up(套 0001…)→ verify(aaron_migrate)
#   next         印下一步(.env、autodeploy、冒煙、備份)
# =====================================================================
source "$(dirname "$0")/lib.sh"
ensure_home

STEPS=(preflight stop-site freeze export import bootstrap verify storage rewrite residual baseline next)
AARON_DB_SH="${AARON_DB_SH:-$HOME/aaron-coach/db/bin/aaron-db.sh}"
PG_SECRETS="$HOME/.config/aaron-coach/pg"
AARON_STORAGE_FETCH="${AARON_STORAGE_FETCH:-$MIG_DIR/storage/fetch.sh}"
AARON_STORAGE_IMPORT="${AARON_STORAGE_IMPORT:-$MIG_DIR/storage/import.sh}"
AARON_STORAGE_CHECK="${AARON_STORAGE_CHECK:-$MIG_DIR/storage/check.sh}"
AARON_STORAGE_REWRITE="${AARON_STORAGE_REWRITE:-$MIG_DIR/storage/rewrite.sh}"
MIGRATE_TS="$REPO_DIR/backend/db/migrate.ts"

cmd="${1:-plan}"; shift || true
DRY=0 FROM="" ONLY="" RUN_ID="${CUTOVER_RUN:-}" TARGET="${CUTOVER_TARGET:-prod}" MEDIA_ROOT_ARG=""
while [[ $# -gt 0 ]]; do
  case "$1" in
    --dry-run) DRY=1 ;;
    --from) FROM="$2"; shift ;;
    --only) ONLY="$2"; shift ;;
    --run) RUN_ID="$2"; shift ;;
    --target) TARGET="$2"; shift ;;
    --media-root) MEDIA_ROOT_ARG="$2"; shift ;;
    *) die "未知參數:$1" ;;
  esac
  shift
done
case "$TARGET" in prod) CUT_HOME="$MIG_HOME/cutover" ;; drill) CUT_HOME="$MIG_HOME/cutover-drill" ;; *) die "--target 要 drill 或 prod" ;; esac
install -d -m 700 "$CUT_HOME"
RUN_ID="${RUN_ID:-$({ ls -1 "$CUT_HOME" 2>/dev/null | grep -v '^dryrun-' || true; } | LC_ALL=C sort | tail -1)}"   # dry-run 的目錄不當「上一個 run」
RUN_ID="${RUN_ID:-$(date -u +%Y%m%dT%H%M%SZ)}"
RUN_DIR="$CUT_HOME/$RUN_ID"; STATE="$RUN_DIR/state"
if [[ -n "$MEDIA_ROOT_ARG" ]]; then MEDIA_ROOT_DIR="$MEDIA_ROOT_ARG"
elif [[ $TARGET == prod ]]; then MEDIA_ROOT_DIR="$HOME/aaron-data/media"
else MEDIA_ROOT_DIR="$MIG_HOME/drill/media-$RUN_ID"; fi
STORAGE_OUT="$MIG_HOME/storage/cutover-$TARGET-$RUN_ID"
DRILL() { [[ $TARGET == drill ]]; }
done_step() { grep -qx "$1" "$STATE" 2>/dev/null; }
mark() { echo "$1" >>"$STATE"; }
confirm() { # confirm <字>:要人親手輸入(演練模式不需要)
  [[ $DRY == 1 ]] && { log "(dry-run:這步要輸入 $1)"; return 0; }
  DRILL && return 0
  local a; read -rp "輸入 $1 繼續(其他任何輸入 = 中止): " a; [[ "$a" == "$1" ]] || die "中止"
}
run_or_echo() { if [[ $DRY == 1 ]]; then log "(dry-run)$*"; else "$@"; fi; }
dump_dir() { cat "$RUN_DIR/dump" 2>/dev/null || die "還沒有 export(本 run 沒有 dump 目錄記錄)"; }
# migrate.ts 在目標網路上以 aaron_migrate 跑(結構指紋 / 登記 / 套用)
migrate_run() { set_target "$TARGET" aaron_migrate; tgt_node "node --import tsx db/migrate.ts $*"; }

# ---------------------------------------------------------------- 各步
PREREQ_MSG=()
s_preflight() {
  local ok=1
  # 1) 程式面
  ( cd "$REPO_DIR" && node scripts/check-db-calls.mjs --strict >/dev/null 2>&1 ) || { PREREQ_MSG+=("W4:check:db --strict 沒過"); ok=0; }
  ( cd "$REPO_DIR" && node scripts/check-no-supabase.mjs >/dev/null 2>&1 ) || { PREREQ_MSG+=("W7:正式程式還有 Supabase 相依(node scripts/check-no-supabase.mjs)"); ok=0; }
  local t; for t in "$AARON_STORAGE_FETCH" "$AARON_STORAGE_IMPORT" "$AARON_STORAGE_CHECK" "$AARON_STORAGE_REWRITE" "$MIGRATE_TS"; do
    [[ -e "$t" ]] || { PREREQ_MSG+=("缺工具:$t"); ok=0; }
  done
  ls "$REPO_DIR"/database/migrations-pg/0000_*.sql >/dev/null 2>&1 || { PREREQ_MSG+=("缺 database/migrations-pg/0000_baseline.sql"); ok=0; }
  [[ -d "$REPO_DIR/backend/node_modules/tsx" ]] || { PREREQ_MSG+=("backend/node_modules 沒裝(cd backend && npm ci)"); ok=0; }
  # 2) 環境
  [[ -r "$SRC_URL_FILE" ]] || { PREREQ_MSG+=("Supabase 連線字串檔不存在"); ok=0; }
  docker image inspect "$NODE_IMAGE" >/dev/null 2>&1 || { PREREQ_MSG+=("node 映像 $NODE_IMAGE 不在本機(docker pull)"); ok=0; }
  if DRILL; then
    if ! docker ps --format '{{.Names}}' | grep -qx aaron-mig-target; then
      if [[ $DRY == 1 ]]; then log "(dry-run)會起拋棄式演練目標:bash migration/drill.sh up"
      else log "起拋棄式演練目標(drill.sh up)"; bash "$MIG_DIR/drill.sh" up; fi
    fi
    if [[ -n "$(ls -A "$MEDIA_ROOT_DIR" 2>/dev/null)" ]]; then PREREQ_MSG+=("演練 media 目錄不是空的:$MEDIA_ROOT_DIR(重來請先刪)"); fi
  else
    docker ps --format '{{.Names}}' | grep -qx aaron-db || { PREREQ_MSG+=("aaron-db 沒在跑(bash $AARON_DB_SH up)"); ok=0; }
    # 正式 aaron 庫的檢查都是唯讀查詢 → dry-run 也照查
    if docker ps --format '{{.Names}}' | grep -qx aaron-db; then
      local n; n=$(docker exec aaron-db psql -X -At -h /var/run/postgresql -U postgres -d aaron \
        -c "SELECT count(*) FROM pg_class WHERE relnamespace = 'public'::regnamespace AND relkind IN ('r','v','S')" 2>/dev/null || echo "?")
      [[ "$n" == 0 ]] || PREREQ_MSG+=("正式 aaron 庫 public 不是空的($n 個物件)→ import 會停;確定要重來才用 --from import 並設 IMPORT_WIPE=1")
      local loc; loc=$(docker exec aaron-db psql -X -At -h /var/run/postgresql -U postgres -c "SELECT datlocprovider::text || ' ' || coalesce(datlocale, datcollate) FROM pg_database WHERE datname='aaron'" 2>/dev/null || true)
      [[ "$loc" == "i en-US" ]] || PREREQ_MSG+=("collation:aaron 庫是「$loc」,雲端是 ICU en-US(docs/資料搬移.md §6 風險 R1;空庫時可 recreate-db)")
      docker exec aaron-db psql -X -At -h /var/run/postgresql -U postgres -d aaron -c "SELECT has_parameter_privilege('aaron_owner','session_replication_role','SET')" 2>/dev/null | grep -qx t \
        || PREREQ_MSG+=("aaron_owner 沒有 SET session_replication_role 權(rewrite 步驟會失敗;aaron-db.sh bootstrap 要加 GRANT SET ON PARAMETER)")
    fi
    [[ -d "$MEDIA_ROOT_DIR" ]] || PREREQ_MSG+=("MEDIA_ROOT 不存在:$MEDIA_ROOT_DIR(aaron-db.sh init 會建)")
  fi
  local free; free=$(df -Pm "$MIG_HOME" | awk 'NR==2{print $4}'); [[ "$free" -gt 2048 ]] || { PREREQ_MSG+=("$MIG_HOME 剩不到 2 GB"); ok=0; }
  log "目標:$TARGET;MEDIA_ROOT:$MEDIA_ROOT_DIR;run:$RUN_ID"
  if [[ ${#PREREQ_MSG[@]} -gt 0 ]]; then printf '  - %s\n' "${PREREQ_MSG[@]}" >&2; fi
  [[ $ok == 1 ]] || die "前置檢查有阻擋項"
  if [[ ${#PREREQ_MSG[@]} -gt 0 ]]; then log "上面是警告(之後的步驟會用到;沒補齊時那幾步會停)"; DRILL || confirm CONTINUE; fi
}
s_stop_site() {
  if DRILL; then log "(演練:只印)會停 aaron-autodeploy.timer 並 docker stop -t 20 aaron-web(relay 維護頁接手)"; return; fi
  confirm STOP
  run_or_echo systemctl --user stop aaron-autodeploy.timer
  run_or_echo docker stop -t 20 aaron-web
  log "relay 維護頁應已接手:curl -sI https://aaron-coach.com/ 看 503 / 維護頁"
}
s_freeze() {
  if DRILL || [[ $DRY == 1 ]]; then log "(只印,目標 $TARGET)會對雲端跑 sql/freeze-cloud.sql(REVOKE anon / authenticated / service_role 對 public 的寫入權;正式要輸入 FREEZE)"; return; fi
  confirm FREEZE
  SRC_WRITE_PURPOSE=freeze-cloud src_run 'psql -X -q -v ON_ERROR_STOP=1 "$PGSRC" -f /mig/sql/freeze-cloud.sql -At' | tee "$RUN_DIR/freeze.out"
  [[ "$(grep -E '^[0-9]+$' "$RUN_DIR/freeze.out" | tail -1)" == 0 ]] || die "凍結後仍有可寫的表"
}
s_export() {
  if [[ $DRY == 1 ]]; then log "(dry-run)bash migration/export.sh --out $MIG_HOME/dumps/cutover-$TARGET-$RUN_ID"; return; fi
  local d; d=$(bash "$MIG_DIR/export.sh" --out "$MIG_HOME/dumps/cutover-$TARGET-$RUN_ID" | tail -1)
  echo "$d" >"$RUN_DIR/dump"
}
s_import() {
  confirm IMPORT
  if [[ $DRY == 1 ]]; then log "(dry-run)import.sh --dump <dump> --target $TARGET"; bash "$MIG_DIR/import.sh" --dump "$(dump_dir 2>/dev/null || latest_dump)" --target "$TARGET" --dry-run; return; fi
  if DRILL; then bash "$MIG_DIR/import.sh" --dump "$(dump_dir)" --target drill --wipe
  else AARON_CUTOVER_CONFIRMED=yes-import-into-production bash "$MIG_DIR/import.sh" --dump "$(dump_dir)" --target prod ${IMPORT_WIPE:+--wipe}; fi
}
s_bootstrap() {
  if DRILL; then run_or_echo bash "$MIG_DIR/drill.sh" grants; else run_or_echo bash "$AARON_DB_SH" bootstrap; fi
}
s_verify() {
  if [[ $DRY == 1 ]]; then log "(dry-run)verify.sh --dump <dump> --target $TARGET"; return; fi
  bash "$MIG_DIR/verify.sh" --dump "$(dump_dir)" --target "$TARGET" --report "$RUN_DIR/verify-report.md"
}
s_storage() {
  if [[ $DRY == 1 ]]; then
    log "(dry-run)storage/fetch.sh --dump <dump> --out $STORAGE_OUT"
    log "(dry-run)storage/import.sh --from $STORAGE_OUT --media-root $MEDIA_ROOT_DIR --apply"
    log "(dry-run)storage/check.sh --media-root $MEDIA_ROOT_DIR --from $STORAGE_OUT(清單 vs 落地 0 缺)"; return
  fi
  bash "$AARON_STORAGE_FETCH" --dump "$(dump_dir)" --out "$STORAGE_OUT" >/dev/null
  echo "$STORAGE_OUT" >"$RUN_DIR/storage"
  bash "$AARON_STORAGE_IMPORT" --from "$STORAGE_OUT" --media-root "$MEDIA_ROOT_DIR" --apply
  bash "$AARON_STORAGE_CHECK" --media-root "$MEDIA_ROOT_DIR" --from "$STORAGE_OUT"
}
s_rewrite() {
  if [[ $DRY == 1 ]]; then
    log "(dry-run)storage/rewrite.sh --target $TARGET(dry-run)→ --apply → storage/check.sh --db --target $TARGET(引用 vs 落地 0 缺)"; return
  fi
  bash "$AARON_STORAGE_REWRITE" --target "$TARGET"
  bash "$AARON_STORAGE_REWRITE" --target "$TARGET" --apply
  bash "$AARON_STORAGE_CHECK" --media-root "$MEDIA_ROOT_DIR" --db --target "$TARGET" --report-dir "$RUN_DIR"
}
s_residual() {
  if [[ $DRY == 1 ]]; then log "(dry-run)sql/residual-supabase.sql(aaron_backup)必須 0"; return; fi
  set_target "$TARGET" aaron_backup
  tgt_run 'psql -X -q -f /mig/sql/residual-supabase.sql' --user "$(id -u):$(id -g)" -e HOME=/tmp >"$RUN_DIR/residual.tsv"
  if awk -F'\t' '$1=="residual"{f=1} END{exit !f}' "$RUN_DIR/residual.tsv"; then
    awk -F'\t' '$1=="residual"{print "  殘留 "$2": "$3" 列"}' "$RUN_DIR/residual.tsv" >&2; die "資料庫內還有 supabase.co"
  fi
  log "殘留 supabase.co = 0"
}
s_baseline() {
  if [[ $DRY == 1 ]]; then log "(dry-run)migrate.ts baseline(比對結構指紋)→ up → verify(aaron_migrate @ $TARGET)"; return; fi
  migrate_run baseline | grep -v '^migration 目錄' >&2
  migrate_run up | grep -v '^migration 目錄' >&2
  migrate_run verify | grep -v '^migration 目錄' >&2
  migrate_run status | grep -v '^migration 目錄' >"$RUN_DIR/migrate-status.txt"
}
s_next() {
  if DRILL; then
    printf '\n演練完成(目標 aaron-mig-target、MEDIA_ROOT %s)。耗時:%s/timings.tsv\n收尾:bash migration/drill.sh down && rm -rf %q   (下載樹 %s 與 dump 保留)\n' \
      "$MEDIA_ROOT_DIR" "$RUN_DIR" "$MEDIA_ROOT_DIR" "$STORAGE_OUT" >&2
    return
  fi
  cat >&2 <<NEXT

資料庫 + 檔案部分完成。接下來(plans/66 §C.2 步驟 6–8 / 部署 repo docs/切換日.md):
  1. ~/aaron-coach/.env:拿掉 SUPABASE_* / VITE_SUPABASE_*;DATABASE_URL 由 ~/.config/aaron-coach/pg/app.env 提供、MEDIA_ROOT=/data/media
  2. 換上 pure-pg 程式與部署設定 → bash ~/aaron-coach/scripts/autodeploy.sh(green 驗過才換)
  3. 冒煙:smoke.sh + smoke-test.mjs + 人工清單(登入、預約、聊天即時、通知、回饋私有圖、上傳、匯出、cron)
  4. systemctl --user start aaron-autodeploy.timer;aaron-db.sh status(複寫 / 備份 timer)
  5. 保留:$(cat "$RUN_DIR/dump" 2>/dev/null || echo '<最後的 dump 目錄>')、$STORAGE_OUT(最後的雲端匯出;30 天後依 §C.3 收尾)
回退:bash migration/cutover.sh rollback-info
NEXT
}
fn_of() { echo "s_${1//-/_}"; }

case "$cmd" in
  plan)
    log "目標 $TARGET、run:$RUN_ID(狀態檔 $STATE)"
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
    DRILL && die "演練模式不對 Supabase 做任何寫入(unfreeze 只在 --target prod)"
    confirm UNFREEZE
    SRC_WRITE_PURPOSE=freeze-cloud src_run 'psql -X -q -v ON_ERROR_STOP=1 "$PGSRC" -f /mig/sql/unfreeze-cloud.sql -At' ;;
  rollback-info)
    cat <<'EOF'
回退(plans/66 §C.3;docs/資料搬移.md §7):
  0. 網站先停著(維護頁);切換後若已有新寫入要搬回雲端 → **在解凍之前**做(凍結只擋 anon / authenticated / service_role,
     雲端 postgres 角色照樣可寫;解凍前搬完,舊版網站一上來就是最新資料):
       AARON_REVERSE_CONFIRMED=yes-overwrite-cloud-public bash migration/reverse.sh run --from prod --to cloud \
         --media-root ~/aaron-data/media --storage <切換日的 storage 目錄>   # 輸入 REVERSE;docs/資料搬移.md §7.2
     檔案上傳要 service key 檔 ~/.config/aaron-coach/supabase-service-key(0600,read -rsp 存入;沿用舊值)
  1. bash migration/cutover.sh unfreeze                       # 雲端寫入權 GRANT 回去
  2. ~/aaron-coach/.env 改回舊值(SUPABASE_*),部署舊 tag(pre-pure-pg-20261121)→ autodeploy 一輪
  3. 正式 aaron 庫不用動(舊版不連它);要重來:cutover.sh run --from import(IMPORT_WIPE=1 會先清空 public)
  4. 檔案:~/aaron-data/media 留著無妨(舊版讀 Supabase Storage,不讀這裡)
EOF
    ;;
  *) sed -n '2,36p' "$0" ;;
esac
