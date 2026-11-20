#!/usr/bin/env bash
# 整組刪除對照環境(容器 + volume)。dev/.env 保留(下次 up 沿用同一組密碼);要連密碼一起清:rm dev/.env
source "$(dirname "$0")/lib.sh"
ensure_env
"${COMPOSE[@]}" down -v --remove-orphans
