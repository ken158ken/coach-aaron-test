/**
 * routes/adminExport.ts(G3 改寫:13 條查詢;3 個端點)
 * 每個模組用 md(純文字,逐字比對內容);html / txt 各抽幾個。xlsx / docx 是二進位且內含「產生當下時間」
 * (docx dcterms:created、xlsx wb.created / zip 時間戳)→ 兩邊必然不同(秒級邊界會時好時壞),不放成功案例;
 * 這兩個格式不碰資料庫,資料內容已由同一個 fetchModule 的 md / txt / html 案例驗證。
 * KD-06(PostgREST 1000 列上限)在假資料規模(每表 < 1000 列)下不會出現差異。
 */
import { defineCases } from "../lib/define.js";

const MODULES = ["users", "courses", "articles", "videos", "lessons", "bookings", "chat_all", "marquee", "podcast",
  "notifications", "site_content", "whitelist", "landing_pages"];

export default defineCases("adminExport", [
  { name: "模組清單", as: "admin", method: "GET", path: "/api/admin/export/modules" },
  { name: "模組清單 會員 → 403", as: "member", method: "GET", path: "/api/admin/export/modules", expectStatus: 403 },
  { name: "模組清單 未登入 → 401", method: "GET", path: "/api/admin/export/modules", expectStatus: 401 },

  ...MODULES.map((m) => ({ name: `單一模組 ${m} md`, as: "admin" as const, method: "GET" as const, path: `/api/admin/export/${m}?format=md` })),
  { name: "單一模組 bookings html", as: "admin", method: "GET", path: "/api/admin/export/bookings?format=html" },
  { name: "單一模組 users txt", as: "coach", method: "GET", path: "/api/admin/export/users?format=TXT" },
  { name: "單一模組 不存在 → 404", as: "admin", method: "GET", path: "/api/admin/export/nope?format=md", expectStatus: 404 },
  { name: "單一模組 格式不對 → 400", as: "admin", method: "GET", path: "/api/admin/export/users?format=pdf", expectStatus: 400 },
  { name: "單一模組 會員 → 403", as: "member", method: "GET", path: "/api/admin/export/users?format=md", expectStatus: 403 },

  { name: "全站 md", as: "admin", method: "GET", path: "/api/admin/export/full?format=md" },
  { name: "全站 txt", as: "admin", method: "GET", path: "/api/admin/export/full?format=txt" },
  { name: "全站 html", as: "admin", method: "GET", path: "/api/admin/export/full?format=html" },
  { name: "全站 格式不對 → 400", as: "admin", method: "GET", path: "/api/admin/export/full?format=csv", expectStatus: 400 },
]);
