# shellcheck shell=bash
# 共用:路徑、.env、psql 包裝。由其他 dev/scripts/*.sh source。
set -euo pipefail
DEV_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
REPO_DIR="$(cd "$DEV_DIR/.." && pwd)"
# DEV_ENV_FILE:改用別的設定檔(真資料唯讀對照 migration/realdata-contract.sh 用,檔案放 ~/aaron-coach-migration/,不在 repo)
ENV_FILE="${DEV_ENV_FILE:-$DEV_DIR/.env}"
# 平行改寫時每個 worktree 用不同的 DEV_SLOT(0–4):compose 專案名與所有埠都錯開,互不干擾。
# 第一次 up 時寫進 dev/.env,之後以 .env 為準。
DEV_SLOT_FROM_ENV=$(grep -s '^DEV_SLOT=' "$ENV_FILE" | cut -d= -f2 || true)
DEV_SLOT="${DEV_SLOT_FROM_ENV:-${DEV_SLOT:-0}}"
# DEV_PROJECT(設定檔裡):compose 專案名;預設 aaron-pg-dev<slot>
DEV_PROJECT=$(grep -s '^DEV_PROJECT=' "$ENV_FILE" | cut -d= -f2 || true)
COMPOSE=(docker compose -p "${DEV_PROJECT:-aaron-pg-dev${DEV_SLOT/#0/}}" -f "$DEV_DIR/compose.yml" --env-file "$ENV_FILE")

gen_secret() { head -c 48 /dev/urandom | base64 | tr -dc 'A-Za-z0-9' | head -c "${1:-40}"; }

ensure_env() {
  if [[ ! -f "$ENV_FILE" ]]; then
    umask 077
    cat >"$ENV_FILE" <<EOF
# aaron-coach pure-pg 對照環境(拋棄式)。由 dev/scripts/up.sh 產生,0600,不進 git。
DEV_SLOT=${DEV_SLOT}
PG_PORT=$((55432 + DEV_SLOT * 100))
PGRST_PORT=$((55433 + DEV_SLOT * 100))
PGRST_CAND_PORT=$((55435 + DEV_SLOT * 100))
# 對照測試 runner 用的埠:OLD/NEW 後端 = +9/+10、假閘道 = +19/+20
CONTRACT_PORT_BASE=$((55432 + DEV_SLOT * 100))
PG_SUPERUSER_PASSWORD=$(gen_secret 40)
AUTHENTICATOR_PASSWORD=$(gen_secret 40)
APP_PASSWORD=$(gen_secret 40)
PGRST_JWT_SECRET=$(gen_secret 48)
APP_JWT_SECRET=$(gen_secret 48)
EOF
    chmod 600 "$ENV_FILE"
    echo "已產生 $ENV_FILE(0600)"
  fi
  # shellcheck disable=SC1090
  set -a; source "$ENV_FILE"; set +a
}

# psql_db <db> [psql args...]  —— 以 superuser 在容器內執行(走 unix socket,不需要密碼)
psql_db() {
  local db="$1"; shift
  "${COMPOSE[@]}" exec -T pg psql -v ON_ERROR_STOP=1 -X -q -U postgres -d "$db" "$@"
}
