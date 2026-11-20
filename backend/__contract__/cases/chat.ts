/** routes/chat.ts —— 起始案例(改寫者負責補齊全部 11 個端點)。含規劃書點名的 chat.ts:212(users!inner + 改名) */
import { defineCases } from "../lib/define.js";

export default defineCases("chat", [
  { name: "對話列表(會員)— !inner + 欄位改名 + 未讀數", as: "member", method: "GET", path: "/api/chat/conversations" },
  { name: "對話列表(教練)", as: "coach", method: "GET", path: "/api/chat/conversations" },
  { name: "對話列表 未登入 → 401", method: "GET", path: "/api/chat/conversations" },
  { name: "訊息 分頁 limit=10", as: "member", method: "GET", path: "/api/chat/conversations/00000000-0000-4000-8000-000000000001/messages?limit=10" },
  { name: "訊息 非成員 → 403", as: "member2", method: "GET", path: "/api/chat/conversations/00000000-0000-4000-8000-000000000001/messages" },
  { name: "訊息 對話 id 格式錯", as: "member", method: "GET", path: "/api/chat/conversations/not-a-uuid/messages" },
  { name: "對話詳情(群組,含成員)", as: "coach", method: "GET", path: "/api/chat/conversations/00000000-0000-4000-8000-000000000002" },
  { name: "搜尋使用者", as: "coach", method: "GET", path: "/api/chat/users/search?q=member" },
  { name: "管理員清單", as: "member", method: "GET", path: "/api/chat/admins" },
  { name: "標記已讀", as: "member", method: "POST", path: "/api/chat/conversations/00000000-0000-4000-8000-000000000002/read", write: true },
  { name: "傳訊息(含 Realtime 廣播)", as: "member", method: "POST", path: "/api/chat/conversations/00000000-0000-4000-8000-000000000001/messages", body: { content: "對照測試訊息" }, write: true },
]);
