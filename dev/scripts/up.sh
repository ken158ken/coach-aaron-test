#!/usr/bin/env bash
# 起對照環境(第一次會產生 dev/.env 隨機密碼)並重建資料庫。重跑 = 從頭重建(資料拋棄式)。
source "$(dirname "$0")/lib.sh"
ensure_env
"${COMPOSE[@]}" up -d pg
for _ in $(seq 1 60); do "${COMPOSE[@]}" exec -T pg pg_isready -U postgres -q && break; sleep 1; done
bash "$DEV_DIR/scripts/build-db.sh"
echo "PG:        127.0.0.1:${PG_PORT}(superuser 密碼在 dev/.env)"
echo "PostgREST: http://127.0.0.1:${PGRST_PORT}(標準答案 → oracle)、http://127.0.0.1:${PGRST_CAND_PORT}(過渡期 → cand);只在對照環境"
