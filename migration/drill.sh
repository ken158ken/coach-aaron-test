#!/usr/bin/env bash
# =====================================================================
# drill.sh — 用真資料在**拋棄式**環境演練「匯入 → 驗證」(plans/66 W9;不碰正式 aaron-db)
#
#   bash migration/drill.sh all [--dump <目錄>|--export]   # up → import → grants → verify → (留著給後續步驟)
#   bash migration/drill.sh up                              # 起拋棄式 PG 18(與正式同映像)+ 角色模型 + 空的 aaron 庫
#   bash migration/drill.sh import [--dump <目錄>]          # import.sh --target drill --wipe + drill-bootstrap grants
#   bash migration/drill.sh verify [--dump <目錄>]          # verify.sh --target drill
#   bash migration/drill.sh psql                            # 演練庫 psql(superuser,容器內 socket)
#   bash migration/drill.sh down                            # 刪容器 + 網路 + 演練密碼(資料在 tmpfs,容器一刪就沒了)
#
# 拋棄式環境:
#   容器 aaron-mig-target:postgres:18(digest 同 aaron-db),**資料目錄是 tmpfs**(不落地、刪容器即消失),
#     只接 docker internal 網路 aaron-mig-net(不開任何主機埠、不能出網),以本機使用者 uid 跑。
#   角色模型照正式(sql/drill-bootstrap.sql = aaron-db.sh bootstrap 的演練版);密碼是隨機值,
#     放 ~/aaron-coach-migration/drill/secrets/(700/600),down 時刪除。
# =====================================================================
source "$(dirname "$0")/lib.sh"
ensure_home

CNAME=aaron-mig-target NET=aaron-mig-net
SEC="$MIG_HOME/drill/secrets"
DB_LOCALE="${AARON_DB_LOCALE:-$(grep -s '^AARON_DB_LOCALE=' "$HOME/aaron-coach/db/config.env" | cut -d= -f2- || echo en_US.UTF-8)}"
DB_PROV="${AARON_DB_LOCALE_PROVIDER:-$(grep -s '^AARON_DB_LOCALE_PROVIDER=' "$HOME/aaron-coach/db/config.env" | cut -d= -f2- || echo libc)}"
DB_ICU="${AARON_DB_ICU_LOCALE:-$(grep -s '^AARON_DB_ICU_LOCALE=' "$HOME/aaron-coach/db/config.env" | cut -d= -f2- || echo en-US)}"
cmd="${1:-help}"; shift || true
DUMP=""; DO_EXPORT=0
while [[ $# -gt 0 ]]; do
  case "$1" in
    --dump) DUMP="$2"; shift ;;
    --export) DO_EXPORT=1 ;;
    *) die "未知參數:$1" ;;
  esac
  shift
done

psql_super() { docker exec -i "$CNAME" psql -X -q -v ON_ERROR_STOP=1 -U postgres "$@"; }

do_up() {
  install -d -m 700 "$SEC"
  local r
  for r in postgres aaron_app aaron_migrate aaron_backup; do
    [[ -s "$SEC/$r.pw" ]] || (umask 077; openssl rand -hex 32 >"$SEC/$r.pw")
  done
  docker network inspect "$NET" >/dev/null 2>&1 || docker network create --internal --label aaron-migration=drill "$NET" >/dev/null
  if docker ps -a --format '{{.Names}}' | grep -qx "$CNAME"; then
    log "$CNAME 已存在(先 down 才會重建)"
  else
    step_begin "drill:起拋棄式 PG($CNAME,tmpfs,internal 網路)"
    docker run -d --name "$CNAME" --label aaron-migration=drill --network "$NET" \
      --user "$(id -u):$(id -g)" \
      --tmpfs /var/lib/postgresql:rw,uid="$(id -u)",gid="$(id -g)",mode=0700,size=2g \
      -v "$SEC:/run/drill-secrets:ro" \
      -e POSTGRES_PASSWORD_FILE=/run/drill-secrets/postgres.pw -e TZ=UTC -e PGTZ=UTC \
      --shm-size 256m "$PG_IMAGE" \
      postgres -c timezone=UTC -c log_timezone=UTC -c shared_buffers=256MB -c max_connections=100 >/dev/null
    for _ in $(seq 1 90); do docker exec "$CNAME" pg_isready -U postgres -q 2>/dev/null && break; sleep 1; done
    sleep 1; docker exec "$CNAME" pg_isready -U postgres -q || die "$CNAME 沒有 ready"
    step_end
  fi
  step_begin "drill:角色模型 + 空的 aaron 庫(drill-bootstrap cluster)"
  docker exec -i "$CNAME" psql -X -q -v ON_ERROR_STOP=1 -U postgres -d postgres \
    -v phase=cluster -v db=aaron -v loc="$DB_LOCALE" -v prov="$DB_PROV" -v icu="$DB_ICU" <"$MIG_DIR/sql/drill-bootstrap.sql"
  step_end
  log "演練庫:aaron(locale provider $DB_PROV / $DB_LOCALE${DB_ICU:+ / ICU $DB_ICU},與正式 config.env 相同)"
}

do_grants() {
  step_begin "drill:grants(= 切換日的 aaron-db.sh bootstrap)"
  psql_super -d aaron -v phase=grants <"$MIG_DIR/sql/drill-bootstrap.sql"
  step_end
}

do_down() {
  docker rm -f "$CNAME" >/dev/null 2>&1 && log "已刪 $CNAME(tmpfs 資料隨之消失)" || true
  docker network rm "$NET" >/dev/null 2>&1 && log "已刪網路 $NET" || true
  [[ -d "$SEC" ]] && rm -f "$SEC"/*.pw && rmdir "$SEC" && log "已刪演練密碼"
  true
}

case "$cmd" in
  up) do_up ;;
  import)
    bash "$MIG_DIR/import.sh" --dump "${DUMP:-$(latest_dump)}" --target drill --wipe
    do_grants ;;
  grants) do_grants ;;
  verify) bash "$MIG_DIR/verify.sh" --dump "${DUMP:-$(latest_dump)}" --target drill ;;
  psql) docker exec -it "$CNAME" psql -X -U postgres -d aaron ;;
  down) do_down ;;
  all)
    if [[ $DO_EXPORT == 1 ]]; then DUMP=$(bash "$MIG_DIR/export.sh" | tail -1); fi
    DUMP=$(readlink -f "${DUMP:-$(latest_dump)}")
    [[ -f "$DUMP/public.dump" ]] || die "沒有 dump(先 bash migration/export.sh 或加 --export)"
    do_up
    bash "$MIG_DIR/import.sh" --dump "$DUMP" --target drill --wipe
    do_grants
    bash "$MIG_DIR/verify.sh" --dump "$DUMP" --target drill ;;
  *) sed -n '2,19p' "$0" ;;
esac
