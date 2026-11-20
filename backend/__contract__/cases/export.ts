/** routes/export.ts —— 起始案例。含規劃書點名的 export.ts:42(!inner 過濾 + 子表 count) */
import { defineCases } from "../lib/define.js";

export default defineCases("export", [
  {
    name: "我的對話列表(chat_participants!inner + chat_messages(count))", as: "member", method: "GET", path: "/api/export/my-chats",
    knownDiff: { id: "KD-05", reason: "export.ts:42 選 chat_conversations.name,雲端欄位叫 title → 舊程式永遠 500;改寫改成 title AS name" },
  },
  {
    name: "我的對話列表 沒有對話", as: "empty", method: "GET", path: "/api/export/my-chats",
    knownDiff: { id: "KD-05", reason: "同上" },
  },
  {
    name: "匯出單一對話", as: "member", method: "GET", path: "/api/export/chat/00000000-0000-4000-8000-000000000002",
    knownDiff: { id: "KD-05", reason: "export.ts:112 同樣選了不存在的 chat_conversations.name" },
  },
]);
