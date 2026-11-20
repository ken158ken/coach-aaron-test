/** routes/notifications.ts(G1 改寫:8 條查詢 / 9 端點) */
import { defineCases } from "../lib/define.js";

export default defineCases("notifications", [
  // ---- 列表:條件式 is_read + limit(上限 100)----
  { name: "通知列表", as: "member", method: "GET", path: "/api/notifications?limit=5" },
  { name: "通知列表 預設 limit 20", as: "member", method: "GET", path: "/api/notifications" },
  { name: "通知列表 未讀", as: "member", method: "GET", path: "/api/notifications?status=unread&limit=50" },
  { name: "通知列表 已讀", as: "member", method: "GET", path: "/api/notifications?status=read" },
  { name: "通知列表 status 其他值 = 不過濾", as: "member", method: "GET", path: "/api/notifications?status=xyz&limit=3" },
  { name: "通知列表 limit 超過 100 被夾住", as: "coach", method: "GET", path: "/api/notifications?limit=500" },
  { name: "通知列表 limit 非數字 → 20", as: "member", method: "GET", path: "/api/notifications?limit=abc" },
  { name: "通知列表 limit 負數 → 500", knownDiff: { id: "KD-20", reason: "P-22:壞輸入 → 400(舊:一律 500;utils/httpStatus.ts dbErrorStatus)" }, as: "member", method: "GET", path: "/api/notifications?limit=-3", expectStatus: 500 },
  { name: "通知列表 沒資料", as: "empty", method: "GET", path: "/api/notifications" },
  { name: "通知列表 未登入 → 401", method: "GET", path: "/api/notifications", expectStatus: 401 },

  // ---- 未讀數(count head)----
  { name: "未讀數(count head)", as: "member", method: "GET", path: "/api/notifications/unread-count" },
  { name: "未讀數 沒資料", as: "empty", method: "GET", path: "/api/notifications/unread-count" },

  // ---- 標已讀 / 全部已讀 / 刪除 ----
  { name: "標記單筆已讀", as: "member", method: "POST", path: "/api/notifications/1/read", write: true },
  { name: "標記單筆已讀 別人的(0 列,仍 success)", as: "member", method: "POST", path: "/api/notifications/3/read", write: true },
  { name: "標記單筆已讀 id 非數字 → 500", knownDiff: { id: "KD-20", reason: "P-22:壞輸入 → 400(舊:一律 500;utils/httpStatus.ts dbErrorStatus)" }, as: "member", method: "POST", path: "/api/notifications/abc/read", write: true, expectStatus: 500 },
  { name: "全部已讀", as: "member", method: "POST", path: "/api/notifications/read-all", write: true },
  { name: "全部已讀 沒資料", as: "empty", method: "POST", path: "/api/notifications/read-all", write: true },
  { name: "刪除通知", as: "member", method: "DELETE", path: "/api/notifications/2", write: true },
  { name: "刪除通知 別人的(0 列,仍 success)", as: "member", method: "DELETE", path: "/api/notifications/4", write: true },
  { name: "刪除通知 id 非數字 → 500", knownDiff: { id: "KD-20", reason: "P-22:壞輸入 → 400(舊:一律 500;utils/httpStatus.ts dbErrorStatus)" }, as: "member", method: "DELETE", path: "/api/notifications/abc", write: true, expectStatus: 500 },

  // ---- Push ----
  { name: "push public-key(未設定 VAPID)", method: "GET", path: "/api/notifications/push/public-key" },
  { name: "push 訂閱 web 新 endpoint", as: "member2", method: "POST", path: "/api/notifications/push/subscribe",
    body: { endpoint: "https://push.example.test/sub/hua-1", keys: { p256dh: "p-key", auth: "a-key" }, userAgent: "UA/1" }, write: true },
  { name: "push 訂閱 web 既有 endpoint(upsert 換人 + 換 keys)", as: "member2", method: "POST", path: "/api/notifications/push/subscribe",
    body: { endpoint: "https://push.example.test/sub/amy-1", keys: { p256dh: "p2", auth: "a2" } }, write: true },
  { name: "push 訂閱 fcm", as: "member", method: "POST", path: "/api/notifications/push/subscribe",
    body: { provider: "fcm", token: "fcm-token-new-amy", userAgent: "aaron_app/2.0" }, write: true },
  { name: "push 訂閱 fcm 既有 token", as: "member", method: "POST", path: "/api/notifications/push/subscribe",
    body: { provider: "fcm", token: "fcm-token-fake-amy" }, write: true },
  { name: "push 訂閱 fcm 缺 token → 400", as: "member", method: "POST", path: "/api/notifications/push/subscribe", body: { provider: "fcm" }, write: true, expectStatus: 400 },
  { name: "push 訂閱 web 缺 keys → 400", as: "member", method: "POST", path: "/api/notifications/push/subscribe", body: { endpoint: "https://x.example.test" }, write: true, expectStatus: 400 },
  { name: "push 訂閱 未登入 → 401", method: "POST", path: "/api/notifications/push/subscribe", body: {}, write: true, expectStatus: 401 },
  { name: "push 取消訂閱", as: "member", method: "POST", path: "/api/notifications/push/unsubscribe", body: { endpoint: "fcm-token-fake-amy" }, write: true },
  { name: "push 取消訂閱 別人的(0 列,仍 success)", as: "member2", method: "POST", path: "/api/notifications/push/unsubscribe", body: { endpoint: "fcm-token-fake-amy" }, write: true },
  { name: "push 取消訂閱 缺 endpoint → 400", as: "member", method: "POST", path: "/api/notifications/push/unsubscribe", body: {}, write: true, expectStatus: 400 },
  { name: "push 狀態 有訂閱", as: "member", method: "GET", path: "/api/notifications/push/status" },
  { name: "push 狀態 沒訂閱", as: "empty", method: "GET", path: "/api/notifications/push/status" },
]);
