/** routes/marquee.ts(示範改寫檔:簡單 CRUD) */
import { defineCases } from "../lib/define.js";

export default defineCases("marquee", [
  { name: "公開列表(多欄排序)", method: "GET", path: "/api/marquee" },
  { name: "管理列表 含停用", as: "admin", method: "GET", path: "/api/marquee/admin" },
  { name: "管理列表 會員 → 403", as: "member", method: "GET", path: "/api/marquee/admin", expectStatus: 403 },
  { name: "新增", as: "admin", method: "POST", path: "/api/marquee/admin", body: { type: "stat", label: " 1000+ ", sub: "小時", sortOrder: 9 }, write: true },
  { name: "新增 type 錯 → 400", as: "admin", method: "POST", path: "/api/marquee/admin", body: { type: "x", label: "a" }, write: true, expectStatus: 400 },
  { name: "更新 部分欄位", as: "admin", method: "PUT", path: "/api/marquee/admin/2", body: { label: "600+", isActive: false }, write: true },
  { name: "更新 空本體 → 500", knownDiff: { id: "KD-20", reason: "P-22:壞輸入 → 400(舊:一律 500;utils/httpStatus.ts dbErrorStatus)" }, as: "admin", method: "PUT", path: "/api/marquee/admin/2", body: {}, write: true, expectStatus: 500 },
  { name: "更新 icon 設 null(NOT NULL)→ 500", knownDiff: { id: "KD-20", reason: "P-22:壞輸入 → 400(舊:一律 500;utils/httpStatus.ts dbErrorStatus)" }, as: "admin", method: "PUT", path: "/api/marquee/admin/2", body: { icon: null }, write: true, expectStatus: 500 },
  { name: "刪除", as: "admin", method: "DELETE", path: "/api/marquee/admin/3", write: true },
  { name: "刪除 不存在(仍 success)", as: "admin", method: "DELETE", path: "/api/marquee/admin/999", write: true },
]);
