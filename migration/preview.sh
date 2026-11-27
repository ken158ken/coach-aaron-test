#!/usr/bin/env bash
# =====================================================================
# preview.sh — pure-pg 預覽站(plans/66 W9 人工冒煙;不影響線上 aaron-web)
#
#   bash migration/preview.sh build            # 用目前 HEAD(git archive)+ 部署 repo pure-pg 分支(~/aaron-coach-next)建映像 aaron-coach/web-pgpreview:<sha>
#   bash migration/preview.sh up [--rebuild]   # 演練庫(真資料拋棄式副本)+ 預覽容器 aaron-pgpreview;--rebuild = 重跑一次演練(重新從雲端唯讀匯出)
#   bash migration/preview.sh status           # 容器 / 演練庫 / 冒煙
#   bash migration/preview.sh down             # 刪預覽容器(演練庫另用 drill.sh down)
#
# 形狀:
#   你的電腦 hosts(aaron-coach.com → 100.74.148.92)→ kenlab-internal-tls
#     ├─ 沒帶 cookie → aaron-web(正式站,照舊)
#     └─ cookie aaron_preview=pure-pg(開:https://aaron-coach.com/__preview/pure-pg;關:/__preview/off)→ aaron-pgpreview
#   aaron-pgpreview:pure-pg 映像(aaron-coach/web-pgpreview:<sha>),網路 aaron-mig-net(演練庫,internal)+ aaron-egress(Google / LINE 登入)
#     + aaron-preview(internal-tls);**不在 aaron-net**(cloudflared 碰不到 → 公網零曝露)
#   資料庫 = cutover.sh --target drill 的產物(匯入 + 網址改寫 + baseline,= 切換日的樣子);檔案 = 該次演練下載的真實檔案
# 刻意關掉的外部副作用:沒有 RESEND_API_KEY(不寄信)、沒有 VAPID / FCM(不推播)、教練的 Google 日曆 refresh token 在預覽庫清掉
#   (預約不會寫進真的日曆)、cron 關。JWT_SECRET 另產一把(預覽登入與正式站互不通用)。
# 祕密:~/aaron-coach-migration/preview/preview.env(0600;Google / LINE 兩組登入金鑰從 ~/aaron-coach/.env 原樣複製,不輪換)
# =====================================================================
source "$(dirname "$0")/lib.sh"
ensure_home
NAME=aaron-pgpreview
P="$MIG_HOME/preview"; install -d -m 700 "$P"
cmd="${1:-status}"; shift || true
REBUILD=0; [[ "${1:-}" == --rebuild ]] && REBUILD=1

latest_drill_run() { ls -1 "$MIG_HOME/cutover-drill" 2>/dev/null | LC_ALL=C sort | tail -1; }

do_up() {
  local run
  if [[ $REBUILD == 1 ]] || ! docker ps --format '{{.Names}}' | grep -qx aaron-mig-target; then
    docker rm -f "$NAME" >/dev/null 2>&1 || true
    bash "$MIG_DIR/drill.sh" down >/dev/null 2>&1 || true
    run="preview-$(date -u +%Y%m%dT%H%M%SZ)"
    log "重建演練庫(cutover.sh --target drill,run $run;對 Supabase 只讀)"
    bash "$MIG_DIR/cutover.sh" run --target drill --run "$run" >"$P/drill-$run.log" 2>&1 || die "演練失敗(看 $P/drill-$run.log)"
    # 預覽庫:清掉會打真實外部服務的權杖(預約 → Google 日曆)
    docker exec -i aaron-mig-target psql -X -q -v ON_ERROR_STOP=1 -U postgres -d aaron \
      -c "UPDATE coach_profile SET google_refresh_token = NULL WHERE google_refresh_token IS NOT NULL" >/dev/null
  fi
  run="$(latest_drill_run)"; local media="$MIG_HOME/drill/media-$run"
  [[ -d "$media" ]] || die "找不到演練 media 目錄 $media(preview.sh up --rebuild)"
  local tag; tag="$(docker images aaron-coach/web-pgpreview --format '{{.Tag}}' | head -1)"
  [[ -n "$tag" ]] || die "沒有映像 aaron-coach/web-pgpreview(先 bash migration/preview.sh build)"
  # 環境檔(每次重寫;JWT / CRON 隨機、DATABASE_URL 指演練庫)
  ( umask 077
    { echo "# aaron-pgpreview(preview.sh 產生;0600)"
      grep -E '^(GOOGLE_CLIENT_ID|GOOGLE_CLIENT_SECRET|LINE_CHANNEL_ID|LINE_CHANNEL_SECRET|COOKIE_DOMAIN|COACH_EMAIL|DEVELOPER_EMAIL)=' "$HOME/aaron-coach/.env" || true
      echo "JWT_SECRET=$(openssl rand -hex 32)"; echo "CRON_SECRET=$(openssl rand -hex 24)"
      echo "SITE_URL=https://aaron-coach.com"; echo "FRONTEND_URL=https://aaron-coach.com"; echo "OAUTH_CALLBACK_BASE_URL=https://aaron-coach.com"
      echo "INDEXNOW_DISABLED=true"; echo "AARON_CRON_ENABLED=0"; echo "CANONICAL_HOST=aaron-coach.com"; echo "MEDIA_ROOT=/data/media"
      echo "DATABASE_URL=postgres://aaron_app:$(cat "$MIG_HOME/drill/secrets/aaron_app.pw")@aaron-mig-target:5432/aaron"
    } >"$P/preview.env" )
  docker rm -f "$NAME" >/dev/null 2>&1 || true
  docker run -d --name "$NAME" --label aaron-migration=preview --restart unless-stopped \
    --network aaron-mig-net --env-file "$P/preview.env" -e NODE_ENV=production -e NODE_OPTIONS=--max-old-space-size=1024 \
    -v "$media:/data/media" --read-only --tmpfs /tmp:size=256m,mode=1777 --cap-drop ALL --security-opt no-new-privileges:true \
    --cpus 2 --memory 1g --memory-swap 1g --pids-limit 512 --log-opt max-size=10m --log-opt max-file=3 \
    "aaron-coach/web-pgpreview:$tag" >/dev/null
  docker network connect aaron-egress "$NAME"
  docker network connect aaron-preview "$NAME"
  aaron_wait() { for _ in $(seq 1 60); do [[ "$(docker inspect -f '{{.State.Health.Status}}' "$NAME" 2>/dev/null)" == healthy ]] && return 0; sleep 2; done; return 1; }
  aaron_wait || { docker logs --tail 20 "$NAME" >&2; die "$NAME 沒有 healthy"; }
  log "✓ $NAME($tag)+ 演練庫 run $run"
  do_status
}

do_status() {
  docker ps -a --filter "name=^$NAME$" --format '{{.Names}} {{.Image}} {{.Status}}'
  docker ps --filter name=aaron-mig-target --format '{{.Names}} {{.Status}}'
  curl -sk --resolve aaron-coach.com:443:100.74.148.92 -H "Cookie: aaron_preview=pure-pg" "https://aaron-coach.com/healthz?deep=1"; echo
  if [[ -x "$HOME/aaron-coach-next/scripts/smoke.sh" || -f "$HOME/aaron-coach-next/scripts/smoke.sh" ]]; then
    (cd "$HOME/aaron-coach-next" && SMOKE_NET=aaron-preview SMOKE_TARGET=$NAME bash scripts/smoke.sh | tail -1)
  fi
}

do_build() {
  local deploy="${AARON_DEPLOY_PUREPG:-$HOME/aaron-coach-next}" ctx; ctx=$(mktemp -d)
  [[ "$(git -C "$deploy" rev-parse --abbrev-ref HEAD)" == pure-pg ]] || die "$deploy 不是部署 repo 的 pure-pg 分支"
  cp "$deploy/Dockerfile" "$deploy/.dockerignore" "$ctx/"; cp -r "$deploy/server" "$ctx/"; mkdir "$ctx/src"
  git -C "$REPO_DIR" archive HEAD | tar -x -C "$ctx/src"
  local sha; sha="$(git -C "$REPO_DIR" rev-parse HEAD)"
  log "建置 aaron-coach/web-pgpreview:${sha:0:7}(約 2 分鐘)"
  (cd "$ctx" && nice -n 10 docker build -q --build-arg VITE_SITE_URL=https://aaron-coach.com --build-arg GIT_SHA="$sha" -t "aaron-coach/web-pgpreview:${sha:0:7}" .) >/dev/null
  rm -rf "$ctx"
  log "✓ aaron-coach/web-pgpreview:${sha:0:7};bash migration/preview.sh up 換上"
}

case "$cmd" in
  build) do_build ;;
  up) do_up ;;
  status) do_status ;;
  down) docker rm -f "$NAME" >/dev/null 2>&1 && log "已刪 $NAME" || log "$NAME 不在" ;;
  *) sed -n '2,22p' "$0" ;;
esac
