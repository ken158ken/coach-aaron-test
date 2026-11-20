#!/usr/bin/env bash
# 一條指令跑完全套驗證(pure-pg 改寫的合併驗收用):
#   tsc → db 模組測試 → 比對規則自我測試 → 即時通訊測試(後端 + 前端用戶端)→ 檔案儲存測試 → check:db(含檢查器 self-test)→ 對照測試 runner
#   → api/*.js 比對(api-js-compare)→ utils/oauth.ts 比對(oauth-compare)
#
#   bash dev/scripts/verify-all.sh                 # 用現有對照環境
#   bash dev/scripts/verify-all.sh --fresh         # 先 up.sh 乾淨重建資料庫
#   bash dev/scripts/verify-all.sh --repeat 5      # 對照測試 runner 連跑 5 次(每次都要 0 失敗)
#   (cd backend && npm run verify -- --fresh --repeat 5)
#
# 任何一步失敗 → 結束碼 1(後面的步驟照跑,最後列總表)。每次 runner 的報表另存 dev/out/contract-run-N.{md,json}。
set -uo pipefail
DEV_DIR="$(cd "$(dirname "$0")/.." && pwd)"
REPO_DIR="$(cd "$DEV_DIR/.." && pwd)"
BACKEND="$REPO_DIR/backend"

FRESH=0
REPEAT=1
while [[ $# -gt 0 ]]; do
  case "$1" in
    --fresh) FRESH=1 ;;
    --repeat) REPEAT="$2"; shift ;;
    *) echo "未知參數:$1" >&2; exit 2 ;;
  esac
  shift
done

declare -a SUMMARY=()
FAILED=0
step() {
  local name="$1"; shift
  echo
  echo "=================== $name ==================="
  if "$@"; then SUMMARY+=("✓ $name"); else SUMMARY+=("✗ $name"); FAILED=1; fi
}

if [[ $FRESH == 1 ]]; then
  step "重建對照環境(up.sh)" bash "$DEV_DIR/scripts/up.sh"
fi

cd "$BACKEND" || exit 2
step "TypeScript 編譯(tsc --noEmit)" npx tsc --noEmit -p .
step "db 模組測試(test:db)" npm run --silent test:db
step "比對規則自我測試(test:contract-lib)" npm run --silent test:contract-lib
step "即時通訊測試(test:realtime:hub / 信封 / 兩行程藍綠 / 安全)" npm run --silent test:realtime
step "前端即時連線用戶端測試(frontend test:realtime)" npm --prefix ../frontend run --silent test:realtime
step "檔案儲存測試(test:storage:路徑安全 / /media 供應 / KD-12、KD-13 / 切換日工具)" npm run --silent test:storage
step "schema baseline 與雲端結構同步(make-baseline --check)" bash "$DEV_DIR/scripts/make-baseline.sh" --check
step "既有問題修正的大資料量 / 平手順序測試(test:fixes:KD-16~19、KD-23)" npm run --silent test:fixes
step "Supabase 不得重新引入(check-no-supabase,含 self-test)" bash -c "node ../scripts/check-no-supabase.mjs --self-test && node ../scripts/check-no-supabase.mjs"
step "SQL 拼接檢查器 self-test" node ../scripts/check-db-calls.mjs --self-test
step "改寫進度 + SQL 拼接檢查(check:db --strict)" node ../scripts/check-db-calls.mjs --strict

for ((i = 1; i <= REPEAT; i++)); do
  step "對照測試 runner 第 $i/$REPEAT 次" npm run --silent contract
  cp "$DEV_DIR/out/contract-latest.md" "$DEV_DIR/out/contract-run-$i.md" 2>/dev/null
  cp "$DEV_DIR/out/contract-latest.json" "$DEV_DIR/out/contract-run-$i.json" 2>/dev/null
  SUMMARY+=("    $(grep -m1 -o '通過 .*' "$DEV_DIR/out/contract-latest.md" 2>/dev/null)")
done

step "api/*.js 比對(api-js-compare,含 tsc 編譯 dist)" node --import tsx __contract__/tools/api-js-compare.ts
step "utils/oauth.ts 比對(oauth-compare)" node --import tsx __contract__/tools/oauth-compare.ts

echo
echo "=================== 總表 ==================="
printf '%s\n' "${SUMMARY[@]}"
exit $FAILED
