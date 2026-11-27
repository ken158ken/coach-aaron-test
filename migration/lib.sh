# shellcheck shell=bash
# migration/ 共用:路徑、映像、遮蔽、log、來源 / 目標連線包裝。由 migration/*.sh source。
#
# 規矩(plans/66 W8/W9;docs/資料搬移.md §0):
#   - 這裡**沒有任何祕密或真實資料**。祕密只從檔案讀(容器內 cat),不經指令列、不 echo、不進 log。
#   - 真實資料(dump、清單、報告、演練庫)只放 $MIG_HOME(預設 ~/aaron-coach-migration,目錄 700、檔案 600)
#     與只綁 127.0.0.1 / docker internal 網路的拋棄式容器。
#   - 對 Supabase(來源)只讀:pg_dump 與 SELECT,且每個 session 都 default_transaction_read_only=on。
set -Eeuo pipefail
umask 077

MIG_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_DIR="$(cd "$MIG_DIR/.." && pwd)"
MIG_HOME="${AARON_MIGRATION_DIR:-$HOME/aaron-coach-migration}"
SRC_URL_FILE="${AARON_SUPABASE_URL_FILE:-$HOME/.config/aaron-coach/supabase-db-url}"
# 映像:與正式 aaron-db 同一顆(digest 鎖定,讀 ~/aaron-coach/db/config.env;讀不到用 postgres:18)
PG_IMAGE="${AARON_PG_IMAGE:-$(grep -s '^AARON_PG_IMAGE=' "$HOME/aaron-coach/db/config.env" | cut -d= -f2- || true)}"
PG_IMAGE="${PG_IMAGE:-postgres:18}"

ts() { date '+%H:%M:%S'; }
log() { printf '%s %s\n' "$(ts)" "$*" >&2; }
die() { printf '%s ✗ %s\n' "$(ts)" "$*" >&2; exit 1; }

# 遮蔽:連線字串、password=…、Supabase 專案 ref。所有可能含連線資訊的輸出都經過它。
mask() {
  sed -E \
    -e 's#(postgres(ql)?://)[^[:space:]"'"'"']+#\1***#g' \
    -e 's#(password[=:])[^[:space:]]+#\1***#Ig' \
    -e 's#[a-z0-9]{20}(\.supabase\.(co|com))#<ref>\1#g' \
    -e 's#(db\.)[a-z0-9]{20}#\1<ref>#g'
}

ensure_home() {
  install -d -m 700 "$MIG_HOME" "$MIG_HOME/dumps" "$MIG_HOME/reports" "$MIG_HOME/drill"
  chmod 700 "$MIG_HOME"
}

# 計時:step_begin <名稱>;step_end → 寫進 $TIMINGS(若有設)
_STEP_NAME=""; _STEP_T0=0
step_begin() { _STEP_NAME="$1"; _STEP_T0=$(date +%s.%N); log "▶ $1"; }
step_end() {
  local dt; dt=$(awk -v a="$_STEP_T0" -v b="$(date +%s.%N)" 'BEGIN{printf "%.1f", b-a}')
  log "✓ $_STEP_NAME(${dt}s)"
  if [[ -n "${TIMINGS:-}" ]]; then printf '%s\t%s\n' "$_STEP_NAME" "$dt" >>"$TIMINGS"; fi
}

# ---------------------------------------------------------------- 來源(Supabase,唯讀)
# src_run <bash 腳本字串> [docker run 額外參數…]
#   在拋棄式 postgres 容器(--network host;走 IPv6 直連)裡執行腳本。連線字串檔唯讀掛進 /run/src/url,
#   容器內拆成「不含密碼的 URL」(PGSRC)+ PGPASSWORD(只在容器內行程環境,不在指令列、不在 docker inspect)。
#   腳本裡用:psql "$PGSRC" …、pg_dump -d "$PGSRC" …。所有輸出經 mask。
# 來源連線一律唯讀;例外只有切換日的 freeze / unfreeze(cutover.sh 設 SRC_WRITE_PURPOSE=freeze-cloud)
# 與退路的反向搬回(reverse.sh --to cloud 設 SRC_WRITE_PURPOSE=reverse-cloud,另要確認環境變數 + 輸入 REVERSE)
_src_pgoptions() {
  if [[ "${SRC_WRITE_PURPOSE:-}" == freeze-cloud ]]; then echo '-c statement_timeout=60s -c TimeZone=UTC'
  elif [[ "${SRC_WRITE_PURPOSE:-}" == reverse-cloud ]]; then echo '-c statement_timeout=0 -c TimeZone=UTC'   # reverse.sh --to cloud(退路)
  else echo '-c default_transaction_read_only=on -c statement_timeout=0 -c TimeZone=UTC'; fi
}
src_run() {
  local script="$1"; shift
  [[ -r "$SRC_URL_FILE" ]] || die "找不到來源連線字串檔(預設 ~/.config/aaron-coach/supabase-db-url)"
  local perm; perm=$(stat -c %a "$SRC_URL_FILE")
  [[ "$perm" == 600 || "$perm" == 400 ]] || die "來源連線字串檔權限應為 600(目前 $perm)"
  docker run --rm -i --network host \
    -v "$SRC_URL_FILE:/run/src/url:ro" \
    -v "$MIG_DIR/sql:/mig/sql:ro" \
    "$@" \
    -e PGSSLMODE=require -e PGCONNECT_TIMEOUT=15 -e PGAPPNAME=aaron-migration-readonly \
    -e PGOPTIONS="$(_src_pgoptions)" \
    --entrypoint bash "$PG_IMAGE" -c '
set -Eeuo pipefail
umask 077
url=$(head -n1 /run/src/url | tr -d "\r")
case "$url" in postgres://*|postgresql://*) ;; *) echo "連線字串格式不對(應為 postgresql://…)" >&2; exit 2;; esac
rest=${url#*://}; creds=${rest%@*}; hostpart=${rest##*@}
user=${creds%%:*}; pw=${creds#*:}; [ "$pw" = "$creds" ] && pw=""
pw=$(printf "%b" "${pw//%/\\x}")
export PGPASSWORD="$pw"; unset url pw creds rest
export PGSRC="postgresql://${user}@${hostpart}"
'"$script" 2>&1 | mask
  return "${PIPESTATUS[0]}"
}

# ---------------------------------------------------------------- 目標(拋棄式演練庫或正式 aaron-db)
# 目標以「docker 網路 + 主機 + 埠 + 庫 + 角色 + 密碼檔」描述;客戶端一律是同映像的拋棄式容器,
# 密碼檔唯讀掛進去、容器內組 pgpass(值不經指令列)。
#   TGT_NET  docker 網路(演練:aaron-mig-net;切換日:aaron-db-net)
#   TGT_HOST 主機名(演練:aaron-mig-target;切換日:aaron-db)
#   TGT_PORT 5432
#   TGT_DB   庫名(演練:aaron;切換日:aaron)
#   TGT_USER 角色(匯入:aaron_migrate;驗證:aaron_backup 或 aaron_migrate)
#   TGT_PWFILE 密碼檔(主機路徑)
# tgt_run <bash 腳本字串> [docker run 額外參數…]  —— 腳本裡用 psql / pg_restore(PG* 環境變數已設好)
tgt_run() {
  local script="$1"; shift
  : "${TGT_NET:?}" "${TGT_HOST:?}" "${TGT_DB:?}" "${TGT_USER:?}" "${TGT_PWFILE:?}"
  [[ -r "$TGT_PWFILE" ]] || die "目標密碼檔讀不到:$TGT_PWFILE"
  docker run --rm -i --network "$TGT_NET" \
    -v "$TGT_PWFILE:/run/tgt/pw:ro" \
    -v "$MIG_DIR/sql:/mig/sql:ro" \
    "$@" \
    -e PGHOST="$TGT_HOST" -e PGPORT="${TGT_PORT:-5432}" -e PGDATABASE="$TGT_DB" -e PGUSER="$TGT_USER" \
    -e PGAPPNAME=aaron-migration -e PGOPTIONS='-c TimeZone=UTC -c statement_timeout=0' \
    --entrypoint bash "$PG_IMAGE" -c '
set -Eeuo pipefail
umask 077
printf "*:*:*:*:%s\n" "$(head -n1 /run/tgt/pw | tr -d "\r\n")" > /tmp/.pgpass; export PGPASSFILE=/tmp/.pgpass
'"$script" 2>&1 | mask
  return "${PIPESTATUS[0]}"
}

latest_dump() { ls -1d "$MIG_HOME"/dumps/2* 2>/dev/null | LC_ALL=C sort | tail -1; }

# 檔案權限收斂(真實資料:目錄 700、檔案 600)
lock_down() { local d="$1"; find "$d" -type d -exec chmod 700 {} + ; find "$d" -type f -exec chmod 600 {} + ; }

# ---------------------------------------------------------------- 在目標網路上跑 backend 的 node 工具(切換日 / 演練)
# 目標庫只在 docker internal 網路上(沒有主機埠)→ 用拋棄式 node 容器接上 TGT_NET 執行 backend/scripts/*.ts、backend/db/migrate.ts。
#   tgt_node <sh 腳本字串> [docker run 額外參數…]
#   - repo 唯讀掛在 /repo(工作目錄 /repo/backend;用 repo 的 node_modules,tsx 直接跑 .ts)
#   - DATABASE_URL 在容器內由密碼檔組出(postgres://$TGT_USER:<pw>@$TGT_HOST:5432/$TGT_DB),不經指令列;輸出經 mask
#   - 需要專案代號的工具:REF_FILE=<主機檔>(唯讀掛 /run/tgt/ref,腳本裡 "$(cat /run/tgt/ref)")
NODE_IMAGE="${AARON_NODE_IMAGE:-node:22-alpine}"
tgt_node() {
  local script="$1"; shift
  : "${TGT_NET:?}" "${TGT_HOST:?}" "${TGT_DB:?}" "${TGT_USER:?}" "${TGT_PWFILE:?}"
  [[ -r "$TGT_PWFILE" ]] || die "目標密碼檔讀不到:$TGT_PWFILE"
  local extra=()
  [[ -n "${REF_FILE:-}" ]] && extra+=(-v "$REF_FILE:/run/tgt/ref:ro")
  docker run --rm -i --network "$TGT_NET" --user "$(id -u):$(id -g)" -e HOME=/tmp \
    -v "$REPO_DIR:/repo:ro" -v "$TGT_PWFILE:/run/tgt/pw:ro" "${extra[@]}" \
    -e TGT_USER="$TGT_USER" -e TGT_HOST="$TGT_HOST" -e TGT_DB="$TGT_DB" -e TZ=UTC \
    -w /repo/backend "$@" --entrypoint sh "$NODE_IMAGE" -c '
set -eu
umask 077
export DATABASE_URL="postgres://${TGT_USER}:$(head -n1 /run/tgt/pw | tr -d "\r\n")@${TGT_HOST}:5432/${TGT_DB}"
'"$script" 2>&1 | mask
  return "${PIPESTATUS[0]}"
}

# 專案代號(ref)→ 0600 暫存檔(不印出);用完由呼叫端刪
ref_to_file() { # <輸出檔>
  [[ -r "$SRC_URL_FILE" ]] || die "找不到來源連線字串檔"
  (umask 077; grep -oE '(postgres\.|db\.)[a-z0-9]{20}' "$SRC_URL_FILE" | head -1 | sed -E 's/^(postgres|db)\.//' >"$1")
  [[ $(tr -d '\n' <"$1" | wc -c) == 20 ]] || die "無法從連線字串推得專案代號(不印出)"
}

# 目標設定:set_target drill|prod <角色>  → TGT_* 變數(drill = drill.sh 的拋棄式庫;prod = 正式 aaron-db)
set_target() {
  local t="$1" role="$2"
  case "$t" in
    drill) TGT_NET=aaron-mig-net TGT_HOST=aaron-mig-target TGT_PWFILE="$MIG_HOME/drill/secrets/$role.pw" ;;
    prod)  TGT_NET=aaron-db-net  TGT_HOST=aaron-db         TGT_PWFILE="$HOME/.config/aaron-coach/pg/$role.pw" ;;
    *) die "目標要 drill 或 prod(得到「$t」)" ;;
  esac
  TGT_DB=aaron TGT_USER="$role" TGT_PORT=5432
  export TGT_NET TGT_HOST TGT_DB TGT_USER TGT_PWFILE TGT_PORT
}
