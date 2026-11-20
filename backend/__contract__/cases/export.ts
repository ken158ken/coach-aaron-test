/** routes/export.ts(G1 改寫:7 條查詢 / 2 端點)。含規劃書點名的 export.ts:42(!inner 過濾 + 子表 count) */
import { defineCases } from "../lib/define.js";

const KD05_LIST = { id: "KD-05", reason: "export.ts:42 選 chat_conversations.name,雲端欄位叫 title → 舊程式永遠 500;改寫改成 title AS name" };
const KD05_ONE = { id: "KD-05", reason: "export.ts:112 同樣選了不存在的 chat_conversations.name → 舊程式永遠 404「找不到此對話」;改寫改成 title AS name" };
const G = "00000000-0000-4000-8000-000000000002"; // 群組(member 是成員)
const DM = "00000000-0000-4000-8000-000000000001"; // member ↔ coach 私訊

export default defineCases("export", [
  // ---- 我的對話列表 ----
  { name: "我的對話列表(chat_participants!inner + chat_messages(count))", as: "member", method: "GET", path: "/api/export/my-chats", knownDiff: KD05_LIST },
  { name: "我的對話列表 教練", as: "coach", method: "GET", path: "/api/export/my-chats", knownDiff: KD05_LIST },
  { name: "我的對話列表 沒有對話", as: "empty", method: "GET", path: "/api/export/my-chats", knownDiff: KD05_LIST },
  { name: "我的對話列表 未登入 → 401", method: "GET", path: "/api/export/my-chats", expectStatus: 401 },

  // ---- 匯出單一對話 ----
  { name: "匯出單一對話", as: "member", method: "GET", path: `/api/export/chat/${G}`, knownDiff: KD05_ONE },
  { name: "匯出 DM md(對方名稱)", as: "member", method: "GET", path: `/api/export/chat/${DM}?format=md`, knownDiff: KD05_ONE },
  { name: "匯出 DM 教練端 TXT(大寫 format)", as: "coach", method: "GET", path: `/api/export/chat/${DM}?format=TXT`, knownDiff: KD05_ONE },
  { name: "匯出 xlsx", as: "member", method: "GET", path: `/api/export/chat/${G}?format=xlsx`, knownDiff: KD05_ONE },
  { name: "匯出 docx", as: "member", method: "GET", path: `/api/export/chat/${G}?format=docx`, knownDiff: KD05_ONE },
  { name: "匯出 非成員 → 403", as: "empty", method: "GET", path: `/api/export/chat/${G}`, expectStatus: 403 },
  { name: "匯出 id 格式錯 → 403", as: "member", method: "GET", path: "/api/export/chat/not-a-uuid", expectStatus: 403 },
  { name: "匯出 不存在的對話 → 403", as: "member", method: "GET", path: "/api/export/chat/00000000-0000-4000-8000-0000000000ff", expectStatus: 403 },
  { name: "匯出 format 錯 → 400", as: "member", method: "GET", path: `/api/export/chat/${G}?format=pdf`, expectStatus: 400 },
  { name: "匯出 未登入 → 401", method: "GET", path: `/api/export/chat/${G}`, expectStatus: 401 },
]);
