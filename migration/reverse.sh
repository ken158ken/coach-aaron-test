#!/usr/bin/env bash
# =====================================================================
# reverse.sh — 反向搬回:自家 aaron 庫 + 檔案 → Supabase(plans/66 §C.3 退路 ③;docs/資料搬移.md §7.2)
#
#   切換後若要退回 Supabase,而切換後已有新寫入:把自家 public 的**全部資料**蓋回雲端(結構不動),網址反向改寫,新檔傳回 Storage。
#
#   bash migration/reverse.sh fakecloud-up --dump <切換日 dump 目錄>   # 演練用「假雲端」:Supabase stub + 那份 dump 原樣(RLS / policy / auth 外鍵都在)
#   bash migration/reverse.sh run --from drill|prod --to fakecloud [--media-root <目錄> --storage <fetch.sh 輸出目錄>]
#   bash migration/reverse.sh run --from prod --to cloud …            # ⚠ 真的寫 Supabase:要 AARON_REVERSE_CONFIRMED=yes-overwrite-cloud-public + 輸入 REVERSE
#   bash migration/reverse.sh down                                     # 刪 stage / 假雲端容器、網路、密碼
#
# 步驟(run):
#   1 export   自家庫 pg_dump -Fc --schema=public(aaron_backup,唯讀)
#   2 stage    拋棄式 aaron-rev-stage(tmpfs、internal 網路)還原 → media-url-rewrite.ts --reverse(新網址 → https://<ref>.supabase.co/storage/v1/object/public/,
#              session_replication_role=replica,updated_at 不變)→ manifest(= 雲端最後應該長的樣子)→ pg_dump --data-only(plain)
#   3 check    目標 public 的表 / 欄(名稱、型態、順序)= stage;不同就停(例如切換後 migrate 加了欄位 → 雲端要先補同樣的 ALTER)
#   4 load     單一交易:對有 trigger 的表 DISABLE TRIGGER USER(只要表擁有者權限;不碰 RI 系統 trigger)→ TRUNCATE 全部 public 表 →
#              COPY 全部資料(pg_dump 依外鍵相依排序;自我參照外鍵在同一個 COPY 結束時才檢查)→ setval → ENABLE TRIGGER USER → COMMIT
#              (任何一列違反雲端的約束 → 整筆回滾,雲端維持原狀)
#   5 verify   目標 manifest(表列數 + 內容指紋、序列)= stage manifest
#   6 media    (有給 --media-root / --storage 才做)backend/scripts/media-reverse.ts:plan → push(假雲端:本機假 Storage;雲端:service key 檔)
#
# 對 Supabase 的寫入只在 --to cloud(這支腳本唯一會寫雲端的路徑),11-27 只對假雲端跑過。
# =====================================================================
source "$(dirname "$0")/lib.sh"
ensure_home

NET=aaron-rev-net STAGE=aaron-rev-stage CLOUD=aaron-rev-cloud
SEC="$MIG_HOME/reverse/secrets"
REV_HOME="$MIG_HOME/reverse"
NEW_BASE="${AARON_MEDIA_PUBLIC_BASE:-https://aaron-coach.com/media/}"
cmd="${1:-help}"; shift || true
FROM="" TO="" DUMP="" MEDIA_ROOT_ARG="" STORAGE_DIR="" RUN_ID=""
while [[ $# -gt 0 ]]; do
  case "$1" in
    --from) FROM="$2"; shift ;;
    --to) TO="$2"; shift ;;
    --dump) DUMP="$2"; shift ;;
    --media-root) MEDIA_ROOT_ARG="$2"; shift ;;
    --storage) STORAGE_DIR="$2"; shift ;;
    --run) RUN_ID="$2"; shift ;;
    --new-base) NEW_BASE="$2"; shift ;;
    *) die "未知參數:$1" ;;
  esac
  shift
done
install -d -m 700 "$REV_HOME"

pw() { [[ -s "$SEC/$1.pw" ]] || (umask 077; install -d -m 700 "$SEC"; openssl rand -hex 32 >"$SEC/$1.pw"); }
start_pg() { # start_pg <容器名>:拋棄式 PG(tmpfs、internal 網路、本機 uid)
  local name="$1"
  docker network inspect "$NET" >/dev/null 2>&1 || docker network create --internal --label aaron-migration=reverse "$NET" >/dev/null
  docker ps -a --format '{{.Names}}' | grep -qx "$name" && return 0
  pw postgres
  docker run -d --name "$name" --label aaron-migration=reverse --network "$NET" --user "$(id -u):$(id -g)" \
    --tmpfs /var/lib/postgresql:rw,uid="$(id -u)",gid="$(id -g)",mode=0700,size=2g \
    -v "$SEC:/run/rev-secrets:ro" -e POSTGRES_PASSWORD_FILE=/run/rev-secrets/postgres.pw -e TZ=UTC -e PGTZ=UTC \
    --shm-size 256m "$PG_IMAGE" postgres -c timezone=UTC -c shared_buffers=128MB >/dev/null
  for _ in $(seq 1 90); do docker exec "$name" pg_isready -U postgres -q 2>/dev/null && break; sleep 1; done
  sleep 1; docker exec "$name" pg_isready -U postgres -q || die "$name 沒有 ready"
}
sql_in() { local c="$1" db="$2"; shift 2; docker exec -i "$c" psql -X -q -v ON_ERROR_STOP=1 -U postgres -d "$db" "$@"; }
manifest_of() { # manifest_of <容器> <庫> → stdout(只留 table / seq 行,排序)
  sql_in "$1" "$2" -c "BEGIN" -f - -c "COMMIT" <"$MIG_DIR/sql/manifest.sql" | awk -F'\t' '$1=="table"||$1=="seq"' | LC_ALL=C sort
}
columns_sql="SELECT c.relname, string_agg(a.attname || ':' || format_type(a.atttypid, a.atttypmod), ',' ORDER BY a.attnum)
  FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
 WHERE n.nspname = 'public' AND c.relkind IN ('r','p') GROUP BY 1 ORDER BY 1"

# ---------------------------------------------------------------- 假雲端
do_fakecloud_up() {
  local D; D=$(readlink -f "${DUMP:-$(latest_dump)}"); [[ -f "$D/public.dump" ]] || die "找不到 dump"
  start_pg "$CLOUD"
  step_begin "reverse:假雲端(Supabase stub + dump 原樣,擁有者 = 非超級使用者 cloud_owner,同雲端的 postgres 角色)"
  sql_in "$CLOUD" postgres <<'SQL'
DO $$BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='anon') THEN CREATE ROLE anon NOLOGIN NOINHERIT; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='authenticated') THEN CREATE ROLE authenticated NOLOGIN NOINHERIT; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='service_role') THEN CREATE ROLE service_role NOLOGIN NOINHERIT BYPASSRLS; END IF;
  -- 雲端登入角色 postgres 不是 superuser,但有 BYPASSRLS / CREATEROLE、是 public 物件擁有者(docs/資料搬移.md §6)
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='cloud_owner') THEN CREATE ROLE cloud_owner LOGIN NOSUPERUSER BYPASSRLS CREATEROLE; END IF;
END$$;
DROP DATABASE IF EXISTS cloud WITH (FORCE);
CREATE DATABASE cloud;
SQL
  sql_in "$CLOUD" cloud -1 <"$REPO_DIR/dev/schema/00-supabase-stubs.sql" >/dev/null
  sql_in "$CLOUD" cloud <<'SQL'
GRANT USAGE ON SCHEMA auth, storage, extensions TO cloud_owner;
GRANT REFERENCES, SELECT ON auth.users TO cloud_owner;
GRANT ALL ON SCHEMA public TO cloud_owner;
ALTER SCHEMA public OWNER TO cloud_owner;
GRANT anon, authenticated, service_role TO cloud_owner;
SQL
  docker cp "$D/public.dump" "$CLOUD:/tmp/public.dump" >/dev/null
  docker exec "$CLOUD" sh -c 'pg_restore -l /tmp/public.dump | grep -vE " SCHEMA - public | COMMENT - SCHEMA public " > /tmp/full.list'
  docker exec "$CLOUD" pg_restore -U postgres -d cloud -L /tmp/full.list --section=pre-data --no-owner --no-privileges --role=cloud_owner --single-transaction --exit-on-error /tmp/public.dump
  docker exec "$CLOUD" pg_restore -U postgres -d cloud -L /tmp/full.list --section=data --no-owner --no-privileges --role=cloud_owner --single-transaction --exit-on-error /tmp/public.dump
  sql_in "$CLOUD" cloud -c "INSERT INTO auth.users(id) SELECT DISTINCT auth_id FROM public.users WHERE auth_id IS NOT NULL ON CONFLICT DO NOTHING" >/dev/null
  docker exec "$CLOUD" pg_restore -U postgres -d cloud -L /tmp/full.list --section=post-data --no-owner --no-privileges --role=cloud_owner --single-transaction --exit-on-error /tmp/public.dump
  docker exec "$CLOUD" rm -f /tmp/public.dump /tmp/full.list
  pw cloud_owner
  sql_in "$CLOUD" postgres >/dev/null <<'SQL'
\set p `cat /run/rev-secrets/cloud_owner.pw`
ALTER ROLE cloud_owner PASSWORD :'p';
SQL
  step_end
  manifest_of "$CLOUD" cloud >"$REV_HOME/fakecloud-initial.manifest"
  if diff -q <(awk -F'\t' '$1=="table"||$1=="seq"' "$D/manifest.tsv" | LC_ALL=C sort) "$REV_HOME/fakecloud-initial.manifest" >/dev/null; then
    log "假雲端資料指紋 = 來源 dump($(awk -F'\t' '$1=="table"' "$REV_HOME/fakecloud-initial.manifest" | wc -l) 表、$(awk -F'\t' '$1=="seq"' "$REV_HOME/fakecloud-initial.manifest" | wc -l) 序列)"
  else die "假雲端的指紋與來源 dump 不同"; fi
  sql_in "$CLOUD" cloud -Atc "SELECT '假雲端:RLS 開著 '||count(*) FILTER (WHERE relrowsecurity)||' 表、policy '||(SELECT count(*) FROM pg_policies)||'、表擁有者 '||string_agg(DISTINCT pg_get_userbyid(relowner), ',') FROM pg_class WHERE relnamespace='public'::regnamespace AND relkind='r'"
}

# ---------------------------------------------------------------- run
do_run() {
  [[ "$FROM" == drill || "$FROM" == prod ]] || die "--from drill|prod"
  [[ "$TO" == fakecloud || "$TO" == cloud ]] || die "--to fakecloud|cloud"
  if [[ "$TO" == cloud ]]; then
    [[ "${AARON_REVERSE_CONFIRMED:-}" == yes-overwrite-cloud-public ]] || die "--to cloud 會覆蓋 Supabase 的 public 資料:要 AARON_REVERSE_CONFIRMED=yes-overwrite-cloud-public"
    local a; read -rp "輸入 REVERSE 繼續(其他任何輸入 = 中止): " a; [[ "$a" == REVERSE ]] || die "中止"
  else
    docker ps --format '{{.Names}}' | grep -qx "$CLOUD" || die "假雲端沒在跑(先 reverse.sh fakecloud-up --dump <切換日 dump>)"
  fi
  RUN_ID="${RUN_ID:-$(date -u +%Y%m%dT%H%M%SZ)}"
  local R="$REV_HOME/$RUN_ID"; install -d -m 700 "$R"
  export TIMINGS="$R/timings.tsv"
  exec > >(tee -a "$R/reverse.log") 2>&1
  log "反向搬回:$FROM → $TO(run $RUN_ID)"

  step_begin "reverse:1 export(自家 $FROM,aaron_backup 唯讀)"
  set_target "$FROM" aaron_backup
  tgt_run 'pg_dump -Fc -Z 6 --schema=public --no-owner --no-privileges --no-publications --no-subscriptions --no-statistics -f /out/self.dump' \
    -v "$R:/out" --user "$(id -u):$(id -g)" -e HOME=/tmp
  step_end

  step_begin "reverse:2 stage(還原 → 網址反向改寫 → manifest → 純資料 dump)"
  start_pg "$STAGE"
  sql_in "$STAGE" postgres -c "DROP DATABASE IF EXISTS stage WITH (FORCE)" -c "CREATE DATABASE stage" >/dev/null
  docker cp "$R/self.dump" "$STAGE:/tmp/self.dump" >/dev/null
  docker exec "$STAGE" sh -c 'pg_restore -l /tmp/self.dump | grep -vE " SCHEMA - public | COMMENT - SCHEMA public " > /tmp/self.list'
  docker exec "$STAGE" pg_restore -U postgres -d stage -L /tmp/self.list --no-owner --no-privileges --single-transaction --exit-on-error /tmp/self.dump
  docker exec "$STAGE" rm -f /tmp/self.dump /tmp/self.list
  local tmpd; tmpd=$(mktemp -d); ref_to_file "$tmpd/ref"
  TGT_NET=$NET TGT_HOST=$STAGE TGT_DB=stage TGT_USER=postgres TGT_PWFILE="$SEC/postgres.pw" REF_FILE="$tmpd/ref" \
    tgt_node "node --import tsx scripts/media-url-rewrite.ts --ref \"\$(cat /run/tgt/ref)\" --to '$NEW_BASE' --reverse --apply --report /out/rewrite-reverse.json" \
      -v "$R:/out" >"$R/rewrite-reverse.log" 2>&1 || { rm -rf "$tmpd"; die "反向網址改寫失敗(明細 $R/rewrite-reverse.log)"; }
  rm -rf "$tmpd"
  grep -v '^    ' "$R/rewrite-reverse.log" | mask | head -8 >&2
  manifest_of "$STAGE" stage >"$R/expected.manifest"
  docker exec "$STAGE" pg_dump -U postgres -d stage --data-only --schema=public --no-owner --no-privileges >"$R/data.sql"
  sql_in "$STAGE" stage -At -F $'\t' -c "$columns_sql" >"$R/stage.columns"
  sql_in "$STAGE" stage -At -c "SELECT DISTINCT format('public.%I', c.relname) FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid WHERE NOT t.tgisinternal AND c.relnamespace = 'public'::regnamespace ORDER BY 1" >"$R/trigger-tables"
  sql_in "$STAGE" stage -At -c "SELECT string_agg(format('public.%I', relname), ', ' ORDER BY relname) FROM pg_class WHERE relnamespace='public'::regnamespace AND relkind IN ('r','p')" >"$R/all-tables"
  step_end

  # 目標連線
  target_psql() { # target_psql <psql 參數字串>(stdin = SQL)
    if [[ "$TO" == fakecloud ]]; then
      docker run --rm -i --network "$NET" -v "$SEC/cloud_owner.pw:/run/p:ro" -v "$R:/rev:ro" --user "$(id -u):$(id -g)" -e HOME=/tmp \
        -e PGHOST=$CLOUD -e PGDATABASE=cloud -e PGUSER=cloud_owner -e PGOPTIONS='-c TimeZone=UTC -c statement_timeout=0' \
        --entrypoint bash "$PG_IMAGE" -c 'printf "*:*:*:*:%s\n" "$(cat /run/p)" >/tmp/.pgpass; chmod 600 /tmp/.pgpass; export PGPASSFILE=/tmp/.pgpass; psql -X -q -v ON_ERROR_STOP=1 '"$1"
    else
      SRC_WRITE_PURPOSE=reverse-cloud src_run 'psql -X -q -v ON_ERROR_STOP=1 "$PGSRC" '"$1" -v "$R:/rev:ro"
    fi
  }

  step_begin "reverse:3 check(目標的表 / 欄 = stage)"
  target_psql "-At -F \$'\\t'" <<<"$columns_sql" >"$R/target.columns"
  if ! diff -u "$R/target.columns" "$R/stage.columns" >"$R/columns.diff"; then
    sed -n '1,40p' "$R/columns.diff" | cut -c1-200 >&2
    die "目標與自家的表 / 欄不同(明細 $R/columns.diff):先在目標補上同樣的結構變更再跑"
  fi
  log "$(wc -l <"$R/stage.columns") 張表的欄位名稱 / 型態 / 順序相同"
  step_end

  step_begin "reverse:4 load(單一交易:停 trigger → TRUNCATE → COPY → setval → 開 trigger)"
  {
    echo '\set ON_ERROR_STOP on'
    echo 'BEGIN;'
    echo "SET LOCAL lock_timeout = '30s';"
    while read -r t; do [[ -n "$t" ]] && echo "ALTER TABLE $t DISABLE TRIGGER USER;"; done <"$R/trigger-tables"
    echo "TRUNCATE $(cat "$R/all-tables");"
    echo '\i /rev/data.sql'
    while read -r t; do [[ -n "$t" ]] && echo "ALTER TABLE $t ENABLE TRIGGER USER;"; done <"$R/trigger-tables"
    echo 'COMMIT;'
  } >"$R/load.sql"
  target_psql "-o /dev/null -f /rev/load.sql" </dev/null
  step_end

  step_begin "reverse:5 verify(目標 manifest = stage)"
  if [[ "$TO" == fakecloud ]]; then manifest_of "$CLOUD" cloud >"$R/target.manifest"
  else target_psql "-c BEGIN -f /mig/sql/manifest.sql -c COMMIT" </dev/null | awk -F'\t' '$1=="table"||$1=="seq"' | LC_ALL=C sort >"$R/target.manifest"; fi
  if diff -u "$R/expected.manifest" "$R/target.manifest" >"$R/manifest.diff"; then
    log "✓ 目標 = 自家(網址反向改寫後):$(awk -F'\t' '$1=="table"' "$R/target.manifest" | wc -l) 表、$(awk -F'\t' '$1=="table"{s+=$3} END{print s}' "$R/target.manifest") 列、$(awk -F'\t' '$1=="seq"' "$R/target.manifest" | wc -l) 序列"
  else
    awk '/^[-+][a-z]/' "$R/manifest.diff" | cut -f1-3 | head -20 >&2; die "目標與自家不一致(明細 $R/manifest.diff)"
  fi
  step_end

  if [[ -n "$MEDIA_ROOT_ARG" && -n "$STORAGE_DIR" ]]; then
    step_begin "reverse:6 media(MEDIA_ROOT 對切換日清單 → 只傳新增 / 改過的)"
    if [[ "$TO" == fakecloud ]]; then
      log "(假雲端)檔案部分由 npm run test:storage 的 reverse.test.ts 對假 Storage 實傳驗證;這裡只出計畫"
      (cd "$REPO_DIR/backend" && node --import tsx scripts/media-reverse.ts plan --media-root "$MEDIA_ROOT_ARG" --manifest "$STORAGE_DIR/objects.jsonl" --report "$R/media-plan.json")
    else
      local kf="$HOME/.config/aaron-coach/supabase-service-key"
      [[ -r "$kf" ]] || die "雲端檔案上傳要 service key 檔 $kf(0600;read -rsp 存入)"
      local ep; ep="https://$(grep -oE '(postgres\.|db\.)[a-z0-9]{20}' "$SRC_URL_FILE" | head -1 | sed -E 's/^(postgres|db)\.//').supabase.co"
      (cd "$REPO_DIR/backend" && node --import tsx scripts/media-reverse.ts push --media-root "$MEDIA_ROOT_ARG" --manifest "$STORAGE_DIR/objects.jsonl" \
        --endpoint "$ep" --key-file "$kf" --apply --report "$R/media-push.json") 2>&1 | mask
    fi
    step_end
  fi
  lock_down "$R"
  log "完成:$R"
}

do_down() {
  docker rm -f "$STAGE" "$CLOUD" >/dev/null 2>&1 && log "已刪 $STAGE / $CLOUD(tmpfs)" || true
  docker network rm "$NET" >/dev/null 2>&1 || true
  [[ -d "$SEC" ]] && rm -f "$SEC"/*.pw && rmdir "$SEC"
  true
}

case "$cmd" in
  fakecloud-up) do_fakecloud_up ;;
  run) do_run ;;
  down) do_down ;;
  *) sed -n '2,27p' "$0" ;;
esac
