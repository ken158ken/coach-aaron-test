#!/usr/bin/env bash
# =====================================================================
# local-preview.sh — 切換後(pure-pg 已上線)的本機預覽:拋棄式資料庫副本 + 預覽容器,不碰正式站
#
#   bash dev/scripts/local-preview.sh db [--refresh]        # 拋棄式 PG 副本 aaron-seo-pg(從 aaron-db 唯讀 pg_dump;--refresh 重抓)
#   bash dev/scripts/local-preview.sh build [<src-dir>] [<tag>]  # 用 <src-dir>(預設本 repo)的「工作樹」建映像 aaron-coach/web-seopreview:<tag>
#   bash dev/scripts/local-preview.sh up [<tag>] [<name>] [<port>]  # 起預覽容器(預設 aaron-seo-preview,127.0.0.1:18930)
#   bash dev/scripts/local-preview.sh gzip <name> <port>        # 在預覽容器前面加 nginx gzip(模擬 Cloudflare 壓縮,Lighthouse 量測用)
#   bash dev/scripts/local-preview.sh smoke [<name>]          # 部署 repo 的 scripts/smoke.sh 打預覽容器
#   bash dev/scripts/local-preview.sh down [<name>]           # 刪預覽容器(db 另用 db-down)
#   bash dev/scripts/local-preview.sh db-down                 # 刪拋棄式資料庫
#
# 形狀:
#   aaron-seo-pg(postgres:18,網路 aaron-seo-net internal)← pg_dump 自 aaron-db(唯讀,不改正式庫)
#   預覽容器:aaron-seo-net(只連副本)+ aaron-seo-pub(只為了 -p 127.0.0.1:<port>,只綁 loopback)
#   刻意關掉:沒有 RESEND / VAPID / FCM(不寄信不推播)、Google 日曆 refresh token 在副本清掉、cron 關、
#            Google / LINE 登入金鑰不給(預覽不做真人登入)、JWT_SECRET 另產(與正式站不通)。
#   /media:~/aaron-data/media 複製一份到 $W/media(預覽寫入不影響正式檔案)
#   瀏覽:http://127.0.0.1:<port>/(只在 hello 本機;tailnet 外看不到)
# =====================================================================
set -euo pipefail
REPO_DIR="$(cd "$(dirname "$0")/../.." && pwd)"
DEPLOY="${AARON_DEPLOY:-$HOME/aaron-coach}"   # 部署 repo(Dockerfile / server/ / smoke.sh);測部署 repo 分支時指向它的 worktree
W="${AARON_SEO_HOME:-$HOME/aaron-preview-seo}"; install -d -m 700 "$W" "$W/secrets"
DB=aaron-seo-pg; NET=aaron-seo-net; PUB=aaron-seo-pub
log() { echo "[local-preview] $*" >&2; }; die() { log "✗ $*"; exit 1; }
cmd="${1:-help}"; shift || true

do_db() {
  local refresh=0; [[ "${1:-}" == --refresh ]] && refresh=1
  docker network inspect "$NET" >/dev/null 2>&1 || docker network create --internal "$NET" >/dev/null
  docker network inspect "$PUB" >/dev/null 2>&1 || docker network create "$PUB" >/dev/null
  if [[ $refresh == 1 || ! -s "$W/secrets/aaron.dump" ]]; then
    log "從 aaron-db 唯讀匯出(pg_dump / pg_dumpall --roles-only --no-role-passwords)"
    ( umask 077
      docker exec aaron-db pg_dumpall -U postgres --roles-only --no-role-passwords >"$W/secrets/roles.sql"
      docker exec aaron-db pg_dump -U postgres -d aaron -Fc >"$W/secrets/aaron.dump" )
  fi
  docker rm -f "$DB" >/dev/null 2>&1 || true
  ( umask 077; openssl rand -hex 24 >"$W/secrets/pg.pw"; openssl rand -hex 24 >"$W/secrets/app.pw" )
  docker run -d --name "$DB" --label aaron-preview=seo --network "$NET" \
    -e POSTGRES_PASSWORD_FILE=/run/s/pg.pw -v "$W/secrets/pg.pw:/run/s/pg.pw:ro" \
    --tmpfs /var/lib/postgresql:size=1g --memory 512m postgres:18 >/dev/null
  for _ in $(seq 1 60); do docker exec "$DB" pg_isready -U postgres -q 2>/dev/null && break; sleep 1; done
  sleep 2
  grep -v -E '^CREATE ROLE postgres;|^ALTER ROLE postgres ' "$W/secrets/roles.sql" | docker exec -i "$DB" psql -X -q -U postgres >/dev/null
  docker exec "$DB" psql -X -q -U postgres -c "CREATE DATABASE aaron OWNER aaron_owner" >/dev/null
  docker exec -i "$DB" pg_restore -U postgres -d aaron --exit-on-error <"$W/secrets/aaron.dump"
  docker exec -i "$DB" psql -X -q -v ON_ERROR_STOP=1 -U postgres -d aaron >/dev/null <<SQL
ALTER ROLE aaron_app PASSWORD '$(cat "$W/secrets/app.pw")';
UPDATE coach_profile SET google_refresh_token = NULL WHERE google_refresh_token IS NOT NULL;
SQL
  rm -rf "$W/media"; cp -a "$HOME/aaron-data/media" "$W/media"
  log "✓ $DB(拋棄式副本;正式 aaron-db 未改)+ media 副本 $W/media"
}

do_build() {
  local src="${1:-$REPO_DIR}" tag="${2:-}" ctx; ctx=$(mktemp -d)
  [[ -z "$tag" ]] && tag="$(git -C "$src" rev-parse --short HEAD)-wt$(date +%H%M%S)"
  cp "$DEPLOY/Dockerfile" "$ctx/"; [[ -f "$DEPLOY/.dockerignore" ]] && cp "$DEPLOY/.dockerignore" "$ctx/"
  cp -r "$DEPLOY/server" "$ctx/"; mkdir "$ctx/src"
  # 工作樹(含未 commit 的改動;排除 node_modules / dist / .git)
  tar -C "$src" --exclude=node_modules --exclude=.git --exclude='frontend/dist' --exclude='backend/dist' \
      --exclude='dev/out' --exclude='docs/pagespeed-*' -cf - . | tar -x -C "$ctx/src"
  log "建置 aaron-coach/web-seopreview:$tag(約 2~4 分鐘)"
  (cd "$ctx" && nice -n 10 docker build -q --build-arg VITE_SITE_URL=https://aaron-coach.com \
     --build-arg GIT_SHA="$tag" -t "aaron-coach/web-seopreview:$tag" .) >/dev/null
  rm -rf "$ctx"
  echo "$tag"
}

do_up() {
  local tag="${1:-}" name="${2:-aaron-seo-preview}" port="${3:-18930}"
  [[ -z "$tag" ]] && tag="$(docker images aaron-coach/web-seopreview --format '{{.Tag}}' | head -1)"
  [[ -n "$tag" ]] || die "沒有映像(先 build)"
  docker ps --format '{{.Names}}' | grep -qx "$DB" || die "$DB 沒在跑(先 db)"
  local envf="$W/secrets/$name.env"
  ( umask 077
    { echo "JWT_SECRET=$(openssl rand -hex 32)"; echo "CRON_SECRET=$(openssl rand -hex 24)"
      echo "SITE_URL=https://aaron-coach.com"; echo "FRONTEND_URL=https://aaron-coach.com"; echo "OAUTH_CALLBACK_BASE_URL=https://aaron-coach.com"
      echo "INDEXNOW_DISABLED=true"; echo "AARON_CRON_ENABLED=0"; echo "CANONICAL_HOST=aaron-coach.com"; echo "MEDIA_ROOT=/data/media"
      echo "COOKIE_SECURE=false"
      echo "DATABASE_URL=postgres://aaron_app:$(cat "$W/secrets/app.pw")@$DB:5432/aaron"
    } >"$envf" )
  docker rm -f "$name" >/dev/null 2>&1 || true
  docker run -d --name "$name" --label aaron-preview=seo --network "$PUB" -p "127.0.0.1:$port:3000" \
    --env-file "$envf" -e NODE_ENV=production -e NODE_OPTIONS=--max-old-space-size=1024 \
    -v "$W/media:/data/media" $( [[ -d "$W/assets-archive" ]] && echo "-v $W/assets-archive:/data/assets-archive:ro" ) --read-only --tmpfs /tmp:size=256m,mode=1777 \
    --cap-drop ALL --security-opt no-new-privileges:true --cpus 2 --memory 1g --pids-limit 512 \
    "aaron-coach/web-seopreview:$tag" >/dev/null
  docker network connect "$NET" "$name"
  for _ in $(seq 1 60); do curl -fs "http://127.0.0.1:$port/healthz" >/dev/null 2>&1 && break; sleep 2; done
  curl -s "http://127.0.0.1:$port/healthz?deep=1"; echo
  log "✓ $name($tag)→ http://127.0.0.1:$port/"
}

do_gzip() {
  local name="${1:?容器名}" port="${2:?埠}"; local conf="$W/nginx-$name.conf"
  cat >"$conf" <<NGX
server {
  listen 80;
  gzip on; gzip_comp_level 6; gzip_min_length 256; gzip_proxied any; gzip_vary on;
  gzip_types text/css application/javascript text/javascript application/json image/svg+xml application/xml text/xml text/plain application/manifest+json;
  location / { proxy_pass http://$name:3000; proxy_set_header Host aaron-coach.com; proxy_set_header X-Forwarded-Proto https; proxy_http_version 1.1; }
}
NGX
  docker rm -f "$name-gz" >/dev/null 2>&1 || true
  docker run -d --name "$name-gz" --label aaron-preview=seo --network "$PUB" -p "127.0.0.1:$port:80" \
    -v "$conf:/etc/nginx/conf.d/default.conf:ro" nginx:alpine >/dev/null
  log "✓ $name-gz → http://127.0.0.1:$port/(gzip)"
}

do_smoke() {
  local name="${1:-aaron-seo-preview}"
  (cd "$DEPLOY" && SMOKE_NET="$PUB" SMOKE_TARGET="$name" bash scripts/smoke.sh)
}

case "$cmd" in
  db) do_db "$@" ;;
  build) do_build "$@" ;;
  up) do_up "$@" ;;
  smoke) do_smoke "$@" ;;
  gzip) do_gzip "$@" ;;
  down) docker rm -f "${1:-aaron-seo-preview}" >/dev/null 2>&1 && log "已刪 ${1:-aaron-seo-preview}" || true ;;
  db-down) docker rm -f "$DB" >/dev/null 2>&1 && log "已刪 $DB" || true ;;
  *) sed -n '2,22p' "$0" ;;
esac
