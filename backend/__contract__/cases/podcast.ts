/** routes/podcast.ts(G1 改寫:5 條查詢 / 5 端點,簡單 CRUD) */
import { defineCases } from "../lib/define.js";

export default defineCases("podcast", [
  { name: "公開列表(只含啟用)", method: "GET", path: "/api/podcast" },
  { name: "管理列表 含停用", as: "admin", method: "GET", path: "/api/podcast/admin" },
  { name: "管理列表 會員 → 403", as: "member", method: "GET", path: "/api/podcast/admin", expectStatus: 403 },
  { name: "管理列表 未登入 → 401", method: "GET", path: "/api/podcast/admin", expectStatus: 401 },

  { name: "新增 完整欄位", as: "admin", method: "POST", path: "/api/podcast/admin",
    body: { title: "  第 9 集 ", description: "簡介", fullDescription: "全文", duration: "32:10", episodeDate: "2026-11-20", category: "mindset", sortOrder: 9 }, write: true },
  { name: "新增 只給 title(其餘用預設)", as: "coach", method: "POST", path: "/api/podcast/admin", body: { title: "只有標題" }, write: true },
  { name: "新增 sortOrder 0 與 null", as: "admin", method: "POST", path: "/api/podcast/admin", body: { title: "零", sortOrder: null, description: "" }, write: true },
  { name: "新增 缺 title → 400", as: "admin", method: "POST", path: "/api/podcast/admin", body: { title: "  " }, write: true, expectStatus: 400 },
  { name: "新增 category 錯 → 400", as: "admin", method: "POST", path: "/api/podcast/admin", body: { title: "x", category: "food" }, write: true, expectStatus: 400 },
  { name: "新增 會員 → 403", as: "member", method: "POST", path: "/api/podcast/admin", body: { title: "x" }, write: true, expectStatus: 403 },

  { name: "更新 部分欄位", as: "admin", method: "PUT", path: "/api/podcast/admin/1", body: { title: "改名", isActive: false, sortOrder: 5 }, write: true },
  { name: "更新 description 設 null", as: "admin", method: "PUT", path: "/api/podcast/admin/2", body: { description: null, category: "nutrition" }, write: true },
  { name: "更新 空本體 → 500", knownDiff: { id: "KD-20", reason: "P-22:壞輸入 → 400(舊:一律 500;utils/httpStatus.ts dbErrorStatus)" }, as: "admin", method: "PUT", path: "/api/podcast/admin/1", body: {}, write: true, expectStatus: 500 },
  { name: "更新 不存在 → 500", knownDiff: { id: "KD-20", reason: "P-22:要更新 / 刪除的列不存在 → 404(舊:一律 500;utils/httpStatus.ts dbErrorStatus)" }, as: "admin", method: "PUT", path: "/api/podcast/admin/9999", body: { title: "x" }, write: true, expectStatus: 500 },
  { name: "更新 title null(NOT NULL)→ 500", knownDiff: { id: "KD-20", reason: "P-22:壞輸入 → 400(舊:一律 500;utils/httpStatus.ts dbErrorStatus)" }, as: "admin", method: "PUT", path: "/api/podcast/admin/1", body: { title: null }, write: true, expectStatus: 500 },
  { name: "更新 category 錯 → 400", as: "admin", method: "PUT", path: "/api/podcast/admin/1", body: { category: "x" }, write: true, expectStatus: 400 },

  { name: "刪除", as: "admin", method: "DELETE", path: "/api/podcast/admin/3", write: true },
  { name: "刪除 不存在(仍 success)", as: "admin", method: "DELETE", path: "/api/podcast/admin/9999", write: true },
  { name: "刪除 id 非數字 → 500", knownDiff: { id: "KD-20", reason: "P-22:壞輸入 → 400(舊:一律 500;utils/httpStatus.ts dbErrorStatus)" }, as: "admin", method: "DELETE", path: "/api/podcast/admin/abc", write: true, expectStatus: 500 },
]);
