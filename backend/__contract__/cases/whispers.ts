/** routes/whispers.ts(G1 改寫:2 條查詢 / 2 端點) */
import { defineCases } from "../lib/define.js";

export default defineCases("whispers", [
  // ---- GET(管理員):未過期、新到舊 ----
  { name: "悄悄話列表", as: "coach", method: "GET", path: "/api/whispers" },
  { name: "悄悄話列表 管理員(非教練)", as: "admin", method: "GET", path: "/api/whispers" },
  { name: "悄悄話列表 會員 → 403", as: "member", method: "GET", path: "/api/whispers", expectStatus: 403 },
  { name: "悄悄話列表 未登入 → 401", method: "GET", path: "/api/whispers", expectStatus: 401 },

  // ---- POST(訪客)----
  { name: "送出 email", method: "POST", path: "/api/whispers", body: { name: " 小<明> ", contact: "guest.one@example.test", message: "教練 你好  想問課程" }, write: true },
  { name: "送出 台灣手機", method: "POST", path: "/api/whispers", body: { name: "阿華", contact: "0912 345 678", message: "hi" }, write: true },
  { name: "送出 honeypot(假裝成功、不寫入)", method: "POST", path: "/api/whispers", body: { name: "bot", contact: "x@example.test", message: "spam", honeypot: "1" }, write: true },
  { name: "送出 缺欄位 → 400", method: "POST", path: "/api/whispers", body: { name: "a", contact: "" , message: "b" }, write: true, expectStatus: 400 },
  { name: "送出 聯絡方式格式錯 → 400", method: "POST", path: "/api/whispers", body: { name: "a", contact: "abc", message: "b" }, write: true, expectStatus: 400 },
  { name: "送出 訊息過長 → 400", method: "POST", path: "/api/whispers", body: { name: "a", contact: "0912345678", message: "長".repeat(101) }, write: true, expectStatus: 400 },
]);
