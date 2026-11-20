# shellcheck shell=bash
# 共用:路徑、.env、psql 包裝。由其他 dev/scripts/*.sh source。
set -euo pipefail
DEV_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
REPO_DIR="$(cd "$DEV_DIR/.." && pwd)"
ENV_FILE="$DEV_DIR/.env"
COMPOSE=(docker compose -f "$DEV_DIR/compose.yml" --env-file "$ENV_FILE")

gen_secret() { head -c 48 /dev/urandom | base64 | tr -dc 'A-Za-z0-9' | head -c "${1:-40}"; }

ensure_env() {
  if [[ ! -f "$ENV_FILE" ]]; then
    umask 077
    cat >"$ENV_FILE" <<EOF
# aaron-coach pure-pg 對照環境(拋棄式)。由 dev/scripts/up.sh 產生,0600,不進 git。
PG_PORT=55432
PGRST_PORT=55433
PGRST_CAND_PORT=55435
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
