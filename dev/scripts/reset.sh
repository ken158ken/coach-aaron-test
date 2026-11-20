#!/usr/bin/env bash
# 把 oracle 與 cand 都還原到快照(不重建 schema;秒級)。手動實驗寫壞資料後用。
source "$(dirname "$0")/lib.sh"
ensure_env
psql_db oracle -c "SELECT _dev.reset()" >/dev/null
psql_db cand -c "SELECT _dev.reset()" >/dev/null
echo "oracle / cand 已還原到快照"
