/** routes/notifications.ts —— 起始案例 */
import { defineCases } from "../lib/define.js";

export default defineCases("notifications", [
  { name: "通知列表", as: "member", method: "GET", path: "/api/notifications?limit=5" },
  { name: "未讀數(count head)", as: "member", method: "GET", path: "/api/notifications/unread-count" },
  { name: "全部已讀", as: "member", method: "POST", path: "/api/notifications/read-all", write: true },
]);
