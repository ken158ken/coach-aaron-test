#!/usr/bin/env bash
# =====================================================================
# realdata-contract.sh — 真資料上的**唯讀**對照(plans/66 W9 b):舊程式(supabase-js → PostgREST → oracle)
#   vs 新程式(直連純 PG → cand),兩個庫都由同一份真資料 dump 建立。
#
#   bash migration/realdata-contract.sh up   [--dump <目錄>] [--media <fetch.sh 輸出目錄>]   # 起一組拋棄式對照環境並載入真資料
#        --media(第二次演練起):cand 的舊網址用 media-url-rewrite.ts 改寫成新網址(= 切換日 rewrite 步驟),
#        真實 Storage 下載樹用 media-import.ts 搬成種子 MEDIA_ROOT → runner 兩邊的檔案樹都從真實檔案還原、逐檔比對;
#        OLD 的真實前綴(含專案代號)只放在 0600 檔,由 CONTRACT_OLD_MEDIA_BASES_FILE 交給 runner(lib/media.ts)
#   bash migration/realdata-contract.sh run  [runner 參數…]    # npm run contract -- --real --readonly --redact
#   bash migration/realdata-contract.sh check-db               # check:db --prepare:每條 SQL 在真資料庫上 PREPARE
#   bash migration/realdata-contract.sh down                   # 整組刪除(容器 + volume + 設定檔)
#
# 環境:沿用 dev/compose.yml(PG 18 + PostgREST 14.18 ×2,**只綁 127.0.0.1**),但
#   - compose 專案 aaron-mig-real、埠 56232/56233/56235(不撞各 worktree 的 dev slot 0–4)
#   - 設定檔(隨機密碼)放 ~/aaron-coach-migration/drill/contract-real.env,不在 repo
#   - oracle = Supabase stub + 真資料 dump 原樣(含 RLS / policy / is_admin / auth 外鍵);cand = 同一份樣板複製後
#     跑 dev/schema/90-cand-strip-supabase.sql(與對照環境同一支;結構 = import.sh 產物,schema-diff.sh 驗過)
#   - runner 報表與後端 log 寫 ~/aaron-coach-migration/reports/contract-real-<時間>/(含資料值,600);
#     終端機與 contract-redacted.md 只有端點、差異類型、欄位路徑
#   寫入類端點不跑(--readonly);會寫入的 GET(cron、OAuth)也跳過(backend/__contract__/realdata/cases.ts)。
# =====================================================================
source "$(dirname "$0")/lib.sh"
ensure_home
export DEV_ENV_FILE="$MIG_HOME/drill/contract-real.env"
cmd="${1:-help}"; shift || true

write_env() {
  [[ -f "$DEV_ENV_FILE" ]] && return 0
  gen() { head -c 48 /dev/urandom | base64 | tr -dc 'A-Za-z0-9' | head -c "${1:-40}"; }
  cat >"$DEV_ENV_FILE" <<EOF
# 真資料唯讀對照(migration/realdata-contract.sh)。隨機密碼,0600;down 時刪除。
DEV_SLOT=8
DEV_PROJECT=aaron-mig-real
PG_PORT=56232
PGRST_PORT=56233
PGRST_CAND_PORT=56235
CONTRACT_PORT_BASE=56232
PG_SUPERUSER_PASSWORD=$(gen 40)
AUTHENTICATOR_PASSWORD=$(gen 40)
APP_PASSWORD=$(gen 40)
PGRST_JWT_SECRET=$(gen 48)
APP_JWT_SECRET=$(gen 48)
EOF
  chmod 600 "$DEV_ENV_FILE"
}

dev_lib() { # 在子 shell 裡載入 dev/scripts/lib.sh(讀 DEV_ENV_FILE)
  # shellcheck disable=SC1091
  source "$REPO_DIR/dev/scripts/lib.sh"; ensure_env
}

MEDIA_SEED="$MIG_HOME/drill/contract-real-media-seed"     # 真實檔案(種子 MEDIA_ROOT)
MEDIA_WORK="$MIG_HOME/drill/contract-real-media-work"     # runner 兩邊的工作樹(old/ new/)
OLD_BASES="$MIG_HOME/drill/contract-real-old-bases"       # OLD 真實前綴(含專案代號,0600)
NEW_BASE_CONTRACT="https://aaron-coach.example.test/media/"  # = backend/__contract__/lib/media.ts NEW_MEDIA_BASE

do_up() {
  local DUMP="${1:-$(latest_dump)}" MEDIA_FROM="${2:-}"; DUMP=$(readlink -f "$DUMP")
  [[ -f "$DUMP/public.dump" ]] || die "找不到 dump"
  write_env
  (
    dev_lib
    step_begin "realdata:起 PG(aaron-mig-real,127.0.0.1:56232)"
    "${COMPOSE[@]}" up -d pg >/dev/null 2>&1
    for _ in $(seq 1 60); do "${COMPOSE[@]}" exec -T pg pg_isready -U postgres -q 2>/dev/null && break; sleep 1; done
    step_end
    step_begin "realdata:角色 + aaron_ref(stub + 真資料原樣)"
    psql_db postgres <<SQL
DO \$\$BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='anon') THEN CREATE ROLE anon NOLOGIN NOINHERIT; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='authenticated') THEN CREATE ROLE authenticated NOLOGIN NOINHERIT; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='service_role') THEN CREATE ROLE service_role NOLOGIN NOINHERIT BYPASSRLS; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='authenticator') THEN CREATE ROLE authenticator LOGIN NOINHERIT; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='aaron_app_dev') THEN CREATE ROLE aaron_app_dev LOGIN; END IF;
END\$\$;
ALTER ROLE authenticator PASSWORD '${AUTHENTICATOR_PASSWORD}';
ALTER ROLE aaron_app_dev PASSWORD '${APP_PASSWORD}';
GRANT anon, authenticated, service_role TO authenticator;
SQL
    "${COMPOSE[@]}" stop postgrest postgrest-cand >/dev/null 2>&1 || true
    for db in oracle cand aaron_ref; do psql_db postgres -c "DROP DATABASE IF EXISTS $db WITH (FORCE)" >/dev/null; done
    psql_db postgres -c "CREATE DATABASE aaron_ref" -c "ALTER DATABASE aaron_ref SET timezone TO 'UTC'" >/dev/null
    psql_db aaron_ref -1 <"$REPO_DIR/dev/schema/00-supabase-stubs.sql" >/dev/null
    # dump 暫放進容器 /tmp(拋棄式容器的檔案層;載完就刪)
    "${COMPOSE[@]}" cp "$DUMP/public.dump" pg:/tmp/public.dump >/dev/null
    "${COMPOSE[@]}" exec -T pg sh -c 'pg_restore -l /tmp/public.dump | grep -vE " SCHEMA - public | COMMENT - SCHEMA public " > /tmp/full.list'
    for sec in pre-data data; do
      "${COMPOSE[@]}" exec -T pg pg_restore -U postgres -d aaron_ref -L /tmp/full.list --section=$sec --no-owner --no-privileges \
        --single-transaction --exit-on-error /tmp/public.dump
    done
    # auth.users stub 補上 users.auth_id 引用的 id(oracle 要保留 users_auth_id_fkey,跟雲端一樣)
    psql_db aaron_ref -c "INSERT INTO auth.users(id) SELECT DISTINCT auth_id FROM public.users WHERE auth_id IS NOT NULL ON CONFLICT DO NOTHING" >/dev/null
    "${COMPOSE[@]}" exec -T pg pg_restore -U postgres -d aaron_ref -L /tmp/full.list --section=post-data --no-owner --no-privileges \
      --single-transaction --exit-on-error /tmp/public.dump
    "${COMPOSE[@]}" exec -T pg rm -f /tmp/public.dump /tmp/full.list
    step_end
    step_begin "realdata:授權 + 快照 + ANALYZE → oracle / cand"
    psql_db aaron_ref -1 <"$REPO_DIR/dev/schema/80-grants-and-snapshot.sql" >/dev/null
    psql_db aaron_ref -c "SELECT _dev.take_snapshot()" -c "ANALYZE" >/dev/null
    psql_db postgres -c "CREATE DATABASE oracle TEMPLATE aaron_ref" -c "CREATE DATABASE cand TEMPLATE aaron_ref" \
      -c "ALTER DATABASE oracle SET timezone TO 'UTC'" -c "ALTER DATABASE cand SET timezone TO 'UTC'" >/dev/null
    psql_db cand -1 <"$REPO_DIR/dev/schema/90-cand-strip-supabase.sql" >/dev/null 2>&1
    psql_db cand -c "SELECT _dev.take_snapshot()" >/dev/null
    "${COMPOSE[@]}" up -d postgrest postgrest-cand >/dev/null 2>&1
    step_end
    step_begin "realdata:兩庫資料 = 來源指紋"
    for db in oracle cand; do
      psql_db "$db" -c "BEGIN" -f - -c "COMMIT" <"$MIG_DIR/sql/manifest.sql" | awk -F'\t' '$1=="table"' | LC_ALL=C sort >"$MIG_HOME/drill/.m-$db"
      if ! diff -q <(awk -F'\t' '$1=="table"' "$DUMP/manifest.tsv" | LC_ALL=C sort) "$MIG_HOME/drill/.m-$db" >/dev/null; then
        rm -f "$MIG_HOME"/drill/.m-*; die "$db 的資料指紋與來源不同"
      fi
    done
    rm -f "$MIG_HOME"/drill/.m-*
    step_end
    if [[ -n "$MEDIA_FROM" ]]; then
      step_begin "realdata:cand 網址改寫(= 切換日 rewrite)+ 真實檔案種子"
      local tmpd; tmpd=$(mktemp -d); ref_to_file "$tmpd/ref"
      printf 'https://%s.supabase.co/storage/v1/object/public/\n' "$(cat "$tmpd/ref")" >"$OLD_BASES"; chmod 600 "$OLD_BASES"
      ( cd "$REPO_DIR/backend" && DATABASE_URL="postgres://postgres:${PG_SUPERUSER_PASSWORD}@127.0.0.1:${PG_PORT}/cand" \
          node --import tsx scripts/media-url-rewrite.ts --ref "$(cat "$tmpd/ref")" --to "$NEW_BASE_CONTRACT" --apply --report "$tmpd/rw.json" ) 2>&1 | grep -v "^    " | mask
      [[ -s "$tmpd/rw.json" ]] || die "cand 網址改寫失敗"
      rm -rf "$tmpd"
      [[ -d "$MEDIA_SEED" ]] && rm -rf "$MEDIA_SEED"
      install -d -m 700 "$MEDIA_SEED" "$MEDIA_WORK"
      ( cd "$REPO_DIR/backend" && MEDIA_ROOT="$MEDIA_SEED" node --import tsx scripts/media-import.ts import \
          --from "$MEDIA_FROM/tree" --manifest "$MEDIA_FROM/objects.jsonl" --apply --quiet ) || die "種子 MEDIA_ROOT 搬移失敗"
      lock_down "$MEDIA_SEED"
      psql_db cand -c "SELECT _dev.take_snapshot()" >/dev/null   # runner 的 reset 還原到「改寫後」
      step_end
    fi
    psql_db cand -Atc "SELECT 'cand:   '||count(*)||' 張表, RLS 開著 '||count(*) FILTER (WHERE c.relrowsecurity)||', policy '||(SELECT count(*) FROM pg_policies) FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relkind='r'"
    psql_db oracle -Atc "SELECT 'oracle: '||count(*)||' 張表, RLS 開著 '||count(*) FILTER (WHERE c.relrowsecurity)||', policy '||(SELECT count(*) FROM pg_policies) FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relkind='r'"
  )
}

do_run() {
  [[ -f "$DEV_ENV_FILE" ]] || die "先 up"
  local out="$MIG_HOME/reports/contract-real-$(date -u +%Y%m%dT%H%M%SZ)"
  install -d -m 700 "$out"
  export CONTRACT_OUT_DIR="$out"
  if [[ -s "$OLD_BASES" && -d "$MEDIA_SEED" ]]; then
    export CONTRACT_MEDIA_SEED_DIR="$MEDIA_SEED" CONTRACT_MEDIA_OUT_DIR="$MEDIA_WORK" CONTRACT_OLD_MEDIA_BASES_FILE="$OLD_BASES"
    log "含檔案:種子 $(find "$MEDIA_SEED" -type f | wc -l) 個真實檔案;cand 已改寫成新網址"
  fi
  step_begin "realdata:對照 runner(--real --readonly --redact)"
  local rc=0
  (cd "$REPO_DIR/backend" && umask 077 && node --import tsx __contract__/run.ts --real --readonly --redact "$@") || rc=$?
  step_end
  lock_down "$out"
  # 真資料形狀自動沿用的 KD-03 / KD-23:逐案確認差異真的只是那一種(輸出不含資料值)
  node "$MIG_DIR/contract-shape-check.mjs" "$out/contract-latest.json" | tee "$out/shape-check.txt" >&2 || rc=1
  chmod 600 "$out/shape-check.txt"
  log "遮蔽版報表 $out/contract-redacted.md;完整版(含資料值)同目錄 contract-latest.*"
  return $rc
}

do_checkdb() {
  [[ -f "$DEV_ENV_FILE" ]] || die "先 up"
  local url; url=$(set -a; . "$DEV_ENV_FILE"; echo "postgres://aaron_app_dev:${APP_PASSWORD}@127.0.0.1:${PG_PORT}/cand")
  local out="$MIG_HOME/reports/check-db-prepare-real-$(date -u +%Y%m%dT%H%M%SZ).txt"
  (cd "$REPO_DIR/backend" && CHECK_DB_PREPARE_URL="$url" node ../scripts/check-db-calls.mjs --prepare) >"$out" 2>&1 || true
  chmod 600 "$out"
  tail -n 25 "$out"
  log "完整結果 $out"
}

do_down() {
  [[ -f "$DEV_ENV_FILE" ]] || { log "沒有在跑"; return 0; }
  ( dev_lib; "${COMPOSE[@]}" down -v --remove-orphans >/dev/null 2>&1 )
  rm -f "$DEV_ENV_FILE" "$OLD_BASES"
  rm -rf "$MEDIA_SEED" "$MEDIA_WORK"
  log "已刪除 aaron-mig-real(容器 + volume)與設定檔"
}

case "$cmd" in
  up)
    D="" M=""
    while [[ $# -gt 0 ]]; do case "$1" in --dump) D="$2"; shift ;; --media) M=$(readlink -f "$2"); shift ;; *) die "未知參數:$1" ;; esac; shift; done
    do_up "${D:-$(latest_dump)}" "$M" ;;
  run) do_run "$@" ;;
  check-db) do_checkdb ;;
  down) do_down ;;
  *) sed -n '2,20p' "$0" ;;
esac
