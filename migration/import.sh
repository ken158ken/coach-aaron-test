#!/usr/bin/env bash
# =====================================================================
# import.sh — 把 export.sh 的 dump 轉成「純 PG」目標並載入
#
#   bash migration/import.sh --dump <dump 目錄> --target drill [--wipe] [--dry-run]
#   bash migration/import.sh --dump <dump 目錄> --target prod  [--wipe] [--dry-run]   # 只由 cutover.sh 呼叫
#
#   --target drill  拋棄式演練庫(drill.sh 起的 aaron-mig-target,docker internal 網路 aaron-mig-net)
#   --target prod   正式 aaron-db 的 aaron 庫(aaron-db-net、角色 aaron_migrate);必須由 cutover.sh 帶確認旗標才會動
#   --wipe          目標 public 已有物件時先全部 DROP(預設:目標不是空的就停)
#   --dry-run       只產生過濾清單與決策表,不連目標
#
# 步驟(每步失敗即停;重跑 = 加 --wipe 從頭來):
#   1. 校驗 dump 的 sha256
#   2. 逐一檢查 dump 的每個 TOC 物件(單獨 pg_restore 成 SQL)有沒有引用 Supabase 專屬的 schema / 角色 / extension 函式,
#      依決策表(下方 decide())決定 保留 / 捨棄;**有沒列在決策表的 Supabase 相依 → 停,要人決定**
#      → <work>/toc-refs.tsv、decisions.tsv、filtered.list
#   3. 目標空庫檢查(或 --wipe)
#   4. pg_restore -L filtered.list --no-owner --no-privileges --role=aaron_owner --single-transaction --exit-on-error
#   5. sql/post-import.sql(保險:殘留 policy 刪除、RLS 全關、ANALYZE)
#   6. sql/audit-target.sql(結構稽核;網站角色權限要等 bootstrap 之後,這裡只警告)
# 之後:drill → drill.sh 跑 drill-bootstrap grants;prod → `aaron-db.sh bootstrap`(cutover.sh)。再跑 verify.sh。
# =====================================================================
source "$(dirname "$0")/lib.sh"
ensure_home

DUMP="" TARGET="" WIPE=0 DRY=0 WORK=""
while [[ $# -gt 0 ]]; do
  case "$1" in
    --dump) DUMP="$2"; shift ;;
    --target) TARGET="$2"; shift ;;
    --wipe) WIPE=1 ;;
    --dry-run) DRY=1 ;;
    --work) WORK="$2"; shift ;;
    -h|--help) sed -n '2,24p' "$0"; exit 0 ;;
    *) die "未知參數:$1" ;;
  esac
  shift
done
[[ -n "$DUMP" ]] || DUMP=$(latest_dump)
[[ -f "$DUMP/public.dump" ]] || die "找不到 dump:$DUMP/public.dump"
DUMP=$(readlink -f "$DUMP")

case "$TARGET" in
  drill)
    TGT_NET=aaron-mig-net TGT_HOST=aaron-mig-target TGT_DB=aaron TGT_USER=aaron_migrate
    TGT_PWFILE="$MIG_HOME/drill/secrets/aaron_migrate.pw" ;;
  prod)
    TGT_NET=aaron-db-net TGT_HOST=aaron-db TGT_DB=aaron TGT_USER=aaron_migrate
    TGT_PWFILE="$HOME/.config/aaron-coach/pg/aaron_migrate.pw"
    if [[ $DRY == 0 && "${AARON_CUTOVER_CONFIRMED:-}" != "yes-import-into-production" ]]; then
      die "--target prod 只能由 migration/cutover.sh 呼叫(要輸入確認字)"
    fi ;;
  *) die "--target 要 drill 或 prod" ;;
esac
export TGT_NET TGT_HOST TGT_DB TGT_USER TGT_PWFILE TGT_PORT=5432
WORK="${WORK:-$DUMP/import-$TARGET-$(date -u +%Y%m%dT%H%M%SZ)}"
install -d -m 700 "$WORK"
trap 'lock_down "$WORK"' EXIT
export TIMINGS="$WORK/timings.tsv"; : >"$TIMINGS"
ME=(--user "$(id -u):$(id -g)" -e HOME=/tmp)

# ---------------------------------------------------------------- 1. 校驗
step_begin "import:校驗 dump"
(cd "$DUMP" && sha256sum -c --quiet public.dump.sha256) || die "dump 校驗不符"
step_end

# ---------------------------------------------------------------- 2. 決策表
# Supabase 專屬的東西:schema 前綴、角色名、extension(pgcrypto / uuid-ossp)函式
SUPA_RE='(^|[^a-z_])(auth|storage|realtime|extensions|graphql|graphql_public|vault|pgsodium|supabase_functions|supabase_migrations|net|cron|pgbouncer)\.[a-z_]+|(^|[^a-z_])(anon|authenticated|service_role|authenticator|dashboard_user|supabase_[a-z_]+)([^a-z_]|$)|(^|[^a-z_])(uuid_generate_v[1-5][a-z_]*|gen_random_bytes|gen_salt|crypt|digest|hmac|pgp_[a-z_]+|armor|dearmor)\('

step_begin "import:逐一檢查 TOC 物件的 Supabase 相依"
docker run --rm -i -v "$DUMP:/d:ro" -v "$WORK:/w" "${ME[@]}" -e SUPA_RE="$SUPA_RE" --entrypoint bash "$PG_IMAGE" -c '
set -Eeuo pipefail
pg_restore -l /d/public.dump > /w/toc.list
: > /w/toc-refs.tsv
grep -v "^;" /w/toc.list | grep -v "^\s*$" | while IFS= read -r line; do
  id=${line%%;*}
  case "$line" in *" TABLE DATA "*) printf "%s\t\n" "$id" >> /w/toc-refs.tsv; continue;; esac
  printf "%s\n" "$line" > /tmp/one.list
  refs=$(pg_restore -L /tmp/one.list -f - /d/public.dump | grep -v "^--" | grep -v "^\\\\" | grep -v "^SET \|set_config(" \
         | grep -oE "$SUPA_RE" | sed -E "s/^[^a-z_]//; s/[^a-z_.(]$//" | sort -u | tr "\n" " " || true)
  printf "%s\t%s\n" "$id" "$refs" >> /w/toc-refs.tsv
done
' 2>&1 | mask

# decide <TOC 行> <refs> → 印出「keep|drop|stop<TAB>理由」
decide() {
  local line="$1" refs="$2"
  case "$line" in
    *" POLICY public "*)        echo "drop	RLS policy:只服務 RLS(後端一律 service_role 繞過);plans/66 §A.6.3" ;;
    *" ROW SECURITY public "*)  echo "drop	不開 RLS(只刪 policy 不關 RLS → aaron_app 看不到任何列)" ;;
    *" FUNCTION public is_admin()"*|*" FUNCTION public is_admin(text)"*)
                                echo "drop	is_admin():只被 policy 用;is_admin() 依賴 auth.email(),兩個都是 SECURITY DEFINER" ;;
    *" FK CONSTRAINT public users users_auth_id_fkey "*)
                                echo "drop	外鍵指向 auth.users(Supabase Auth 沒在用);欄位 users.auth_id 保留" ;;
    *" SCHEMA - public "*)      echo "drop	目標庫已有 public schema(擁有者 / 權限由 bootstrap 管)" ;;
    *" COMMENT - SCHEMA public "*) echo "drop	public schema 的預設註解,同上" ;;
    *" COMMENT "*)              echo "keep	註解(純文字${refs:+;含字樣 $refs 但不構成相依})" ;;
    *)
      if [[ -n "$refs" ]]; then echo "stop	引用 Supabase 專屬物件:$refs(決策表沒有 → 要人決定)"
      else echo "keep	"; fi ;;
  esac
}
: >"$WORK/decisions.tsv"; : >"$WORK/filtered.list"
stops=0
while IFS= read -r line; do
  if [[ "$line" == \;* || -z "$line" ]]; then printf '%s\n' "$line" >>"$WORK/filtered.list"; continue; fi
  id=${line%%;*}
  refs=$(awk -F'\t' -v id="$id" '$1==id{print $2; exit}' "$WORK/toc-refs.tsv" | sed 's/ *$//')
  IFS=$'\t' read -r verdict why < <(decide "$line" "$refs")
  desc=$(sed -E 's/^[0-9]+; [0-9]+ [0-9]+ //' <<<"$line")
  case "$verdict" in
    keep) printf '%s\n' "$line" >>"$WORK/filtered.list"; [[ -n "$why" ]] && printf 'keep\t%s\t%s\n' "$desc" "$why" >>"$WORK/decisions.tsv" ;;
    drop) printf ';%s\n' "$line" >>"$WORK/filtered.list"; printf 'drop\t%s\t%s\n' "$desc" "$why" >>"$WORK/decisions.tsv" ;;
    stop) printf 'STOP\t%s\t%s\n' "$desc" "$why" >>"$WORK/decisions.tsv"; stops=$((stops + 1)) ;;
  esac
done <"$WORK/toc.list"
step_end
log "決策:$(awk -F'\t' '{print $1}' "$WORK/decisions.tsv" | sort | uniq -c | tr '\n' ' ')(明細 $WORK/decisions.tsv)"
awk -F'\t' '$1=="drop"{split($2,a," "); k=a[1]" "a[2]; if (a[1]=="FK"||a[1]=="ROW") k=a[1]" "a[2]; c[k" — "$3]++} END{for (x in c) printf "  捨棄 %3d  %s\n", c[x], x}' "$WORK/decisions.tsv" | sort >&2
if [[ $stops -gt 0 ]]; then
  grep '^STOP' "$WORK/decisions.tsv" >&2
  die "$stops 個物件引用了決策表沒涵蓋的 Supabase 物件 → 先在 import.sh decide() 決定怎麼處理(並寫進 docs/資料搬移.md §2)"
fi
if [[ $DRY == 1 ]]; then log "dry-run:只產生 $WORK/filtered.list,不連目標"; exit 0; fi

# ---------------------------------------------------------------- 3. 目標空庫檢查
step_begin "import:目標空庫檢查($TARGET)"
n=$(tgt_run 'psql -X -At -c "SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = '"'public'"' AND c.relkind IN ('"'r','v','m','S','p'"')"' | tail -1)
[[ "$n" =~ ^[0-9]+$ ]] || die "連不上目標($n)"
if [[ "$n" != 0 ]]; then
  [[ $WIPE == 1 ]] || die "目標 public 已有 $n 個物件(加 --wipe 先清空)"
  log "--wipe:清空目標 public($n 個物件)"
  tgt_run 'psql -X -q -v ON_ERROR_STOP=1 <<"SQL"
BEGIN;
SELECT format('"'DROP VIEW IF EXISTS public.%I CASCADE'"', relname) FROM pg_class WHERE relnamespace = '"'public'"'::regnamespace AND relkind IN ('"'v','m'"') \gexec
SELECT format('"'DROP TABLE IF EXISTS public.%I CASCADE'"', relname) FROM pg_class WHERE relnamespace = '"'public'"'::regnamespace AND relkind IN ('"'r','p'"') \gexec
SELECT format('"'DROP SEQUENCE IF EXISTS public.%I CASCADE'"', relname) FROM pg_class WHERE relnamespace = '"'public'"'::regnamespace AND relkind = '"'S'"' \gexec
SELECT format('"'DROP FUNCTION IF EXISTS public.%I(%s) CASCADE'"', proname, pg_get_function_identity_arguments(oid)) FROM pg_proc WHERE pronamespace = '"'public'"'::regnamespace \gexec
COMMIT;
SQL'
fi
step_end

# ---------------------------------------------------------------- 4. 還原
step_begin "import:pg_restore(單一交易)"
tgt_run 'pg_restore -d "$PGDATABASE" -L /work/filtered.list --no-owner --no-privileges --role=aaron_owner \
  --single-transaction --exit-on-error /dump/public.dump' \
  -v "$DUMP:/dump:ro" -v "$WORK:/work:ro" "${ME[@]}"
step_end

# ---------------------------------------------------------------- 5. 收斂 + 6. 稽核
step_begin "import:post-import(RLS 全關、殘留 policy、ANALYZE)"
tgt_run 'psql -X -q -v ON_ERROR_STOP=1 -c "SET ROLE aaron_owner" -f /mig/sql/post-import.sql' "${ME[@]}"
step_end
step_begin "import:結構稽核"
tgt_run 'psql -X -q -v ON_ERROR_STOP=1 -f /mig/sql/audit-target.sql' "${ME[@]}" >"$WORK/audit.tsv" || { cat "$WORK/audit.tsv" >&2; die "稽核查詢失敗"; }
step_end
bad=$(awk -F'\t' '$1=="check" && $4=="FAIL" && $2 !~ /^app_role_/' "$WORK/audit.tsv")
appbad=$(awk -F'\t' '$1=="check" && $4=="FAIL" && $2 ~ /^app_role_/{print $2}' "$WORK/audit.tsv" | tr '\n' ' ')
[[ -z "$bad" ]] || { printf '%s\n' "$bad" >&2; die "結構稽核失敗"; }
log "結構稽核:$(awk -F'\t' '$1=="check" && $4=="OK"' "$WORK/audit.tsv" | wc -l) 項 OK${appbad:+;網站角色權限待 bootstrap:$appbad}"
log "完成。下一步:$([[ $TARGET == prod ]] && echo 'bash ~/aaron-coach/db/bin/aaron-db.sh bootstrap' || echo 'drill.sh 會跑 drill-bootstrap grants') → bash migration/verify.sh --dump $DUMP --target $TARGET"
echo "$WORK"
