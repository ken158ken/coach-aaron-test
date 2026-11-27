/**
 * routes/adminExport.ts(G3 改寫:13 條查詢;3 個端點)
 * 每個模組用 md(純文字,逐字比對內容);html / txt 各抽幾個。xlsx / docx 是二進位且內含「產生當下時間」
 * (docx dcterms:created、xlsx wb.created / zip 時間戳)→ 兩邊必然不同(秒級邊界會時好時壞),不放成功案例;
 * 這兩個格式不碰資料庫,資料內容已由同一個 fetchModule 的 md / txt / html 案例驗證。
 * KD-06(PostgREST 1000 列上限)在假資料規模(每表 < 1000 列)下不會出現差異。
 */
import { defineCases } from "../lib/define.js";

// KD-23(P-20 延伸):匯出的 ORDER BY 補主鍵 tie-breaker(routes/adminExport.ts);假資料 seed 的 created_at 相同(now())→ 平手群組內
//   NEW 固定主鍵序、OLD 依實體列序。真資料模式另依「該模組排序欄有沒有平手」自動判斷(realdata/cases.ts),並由 contract-shape-check 驗證只差順序
const KD23 = { id: "KD-23", reason: "P-20 延伸:匯出 ORDER BY created_at 補主鍵 tie-breaker;假資料 created_at 平手,NEW 主鍵序、OLD 實體列序;內容相同只差平手列順序" };
const TIED_IN_FIXTURES = new Set(["courses", "articles"]);
const MODULES = ["users", "courses", "articles", "videos", "lessons", "bookings", "chat_all", "marquee", "podcast",
  "notifications", "site_content", "whitelist", "landing_pages"];

export default defineCases("adminExport", [
  { name: "模組清單", as: "admin", method: "GET", path: "/api/admin/export/modules" },
  { name: "模組清單 會員 → 403", as: "member", method: "GET", path: "/api/admin/export/modules", expectStatus: 403 },
  { name: "模組清單 未登入 → 401", method: "GET", path: "/api/admin/export/modules", expectStatus: 401 },

  ...MODULES.map((m) => ({ name: `單一模組 ${m} md`, as: "admin" as const, method: "GET" as const, path: `/api/admin/export/${m}?format=md`, ...(TIED_IN_FIXTURES.has(m) ? { knownDiff: KD23 } : {}) })),
  { name: "單一模組 bookings html", as: "admin", method: "GET", path: "/api/admin/export/bookings?format=html" },
  { name: "單一模組 users txt", as: "coach", method: "GET", path: "/api/admin/export/users?format=TXT" },
  { name: "單一模組 不存在 → 404", as: "admin", method: "GET", path: "/api/admin/export/nope?format=md", expectStatus: 404 },
  { name: "單一模組 格式不對 → 400", as: "admin", method: "GET", path: "/api/admin/export/users?format=pdf", expectStatus: 400 },
  { name: "單一模組 會員 → 403", as: "member", method: "GET", path: "/api/admin/export/users?format=md", expectStatus: 403 },

  { name: "全站 md", as: "admin", method: "GET", path: "/api/admin/export/full?format=md", knownDiff: KD23 },
  { name: "全站 txt", as: "admin", method: "GET", path: "/api/admin/export/full?format=txt", knownDiff: KD23 },
  { name: "全站 html", as: "admin", method: "GET", path: "/api/admin/export/full?format=html", knownDiff: KD23 },
  { name: "全站 格式不對 → 400", as: "admin", method: "GET", path: "/api/admin/export/full?format=csv", expectStatus: 400 },
]);
