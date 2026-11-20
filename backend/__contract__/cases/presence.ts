/** routes/presence.ts(G1 改寫:2 條查詢 / 2 端點) */
import { defineCases } from "../lib/define.js";

export default defineCases("presence", [
  // ---- heartbeat:upsert(onConflict user_id)----
  { name: "heartbeat 既有列(更新)", as: "member", method: "POST", path: "/api/presence/heartbeat", write: true },
  { name: "heartbeat 新列(插入)", as: "empty", method: "POST", path: "/api/presence/heartbeat", write: true },
  { name: "heartbeat 未登入 → 401", method: "POST", path: "/api/presence/heartbeat", write: true, expectStatus: 401 },

  // ---- 批次查詢:.in(user_id) + 沒紀錄補 offline ----
  { name: "查詢 多人(含沒紀錄、重複)", as: "member", method: "GET", path: "/api/presence?userIds=1,2,3,5,4,999,3" },
  { name: "查詢 空清單", as: "member", method: "GET", path: "/api/presence" },
  { name: "查詢 非法值被濾掉", as: "member", method: "GET", path: "/api/presence?userIds=abc,-1,0,,2" },
  { name: "查詢 小數 id(22P02 → 全部當沒紀錄)", as: "member", method: "GET", path: "/api/presence?userIds=1.5,1" },
  { name: "查詢 未登入 → 401", method: "GET", path: "/api/presence?userIds=1", expectStatus: 401 },
]);
