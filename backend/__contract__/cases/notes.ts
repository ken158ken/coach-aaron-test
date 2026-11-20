/** routes/notes.ts —— 11 端點全覆蓋(G4)
 *
 * 權限模型:coach(user 1)/ admin_whitelist(user 2)= owner;客戶 = notebooks.client_user_id 本人且 user_courses
 * 對該課程有有效授權。越權案例:別的會員拿別人的筆記本 / 頁(一律 404,不洩漏存在性)、客戶本人但授權無效(4001)、
 * 會員打 owner 端點(403)。資料:dev/fixtures/20-fake-data.sql + 34-g4-notes.sql(4001 筆記本、筆記本 1 的深子樹)。
 */
import { defineCases } from "../lib/define.js";

export default defineCases("notes", [
  // ── GET /notebooks ──
  { name: "我的筆記本", as: "member", method: "GET", path: "/api/notes/notebooks" },
  { name: "筆記本列表 owner(教練)", as: "coach", method: "GET", path: "/api/notes/notebooks" },
  { name: "筆記本列表 owner(admin)", as: "admin", method: "GET", path: "/api/notes/notebooks" },
  { name: "筆記本列表 客戶(授權無效的被濾掉)", as: "member2", method: "GET", path: "/api/notes/notebooks" },
  { name: "筆記本列表 沒資料", as: "empty", method: "GET", path: "/api/notes/notebooks" },
  { name: "筆記本列表 未登入 → 401", method: "GET", path: "/api/notes/notebooks", expectStatus: 401 },

  // ── POST /notebooks ──
  // notebooks.sort_order 由伺服器以 Date.now() 填入 → 兩邊差幾毫秒:只忽略這一欄,notebooks 其他欄(root_page_id 回填等)照樣比。
  { name: "建筆記本(+ root 頁 + 通知)", as: "coach", method: "POST", path: "/api/notes/notebooks",
    body: { clientUserId: 4, courseId: 1, title: " Bob 的筆記 " }, write: true, expectStatus: 201,
    ignoreColumns: [{ column: "notebooks.sort_order", reason: "伺服器以 Date.now() 填入(毫秒),兩邊各自執行必然不同" }] },
  { name: "建筆記本 同客戶同課程 → 409", as: "admin", method: "POST", path: "/api/notes/notebooks",
    body: { clientUserId: 3, courseId: 1, title: "重複" }, write: true, expectStatus: 409 },
  { name: "建筆記本 客戶不存在 → 400", as: "coach", method: "POST", path: "/api/notes/notebooks",
    body: { clientUserId: 999, courseId: 1, title: "x" }, write: true, expectStatus: 400 },
  { name: "建筆記本 課程不存在 → 400", as: "coach", method: "POST", path: "/api/notes/notebooks",
    body: { clientUserId: 4, courseId: 999, title: "x" }, write: true, expectStatus: 400 },
  { name: "建筆記本 缺標題 → 400", as: "coach", method: "POST", path: "/api/notes/notebooks",
    body: { clientUserId: 4, courseId: 1 }, write: true, expectStatus: 400 },
  { name: "建筆記本 會員 → 403", as: "member", method: "POST", path: "/api/notes/notebooks",
    body: { clientUserId: 3, courseId: 3, title: "x" }, write: true, expectStatus: 403 },

  // ── DELETE /notebooks/:id ──
  { name: "刪筆記本(連帶軟刪頁)", as: "coach", method: "DELETE", path: "/api/notes/notebooks/1", write: true },
  { name: "刪筆記本 已刪除 → 404", as: "coach", method: "DELETE", path: "/api/notes/notebooks/4", write: true, expectStatus: 404 },
  { name: "刪筆記本 id 格式錯 → 400", as: "coach", method: "DELETE", path: "/api/notes/notebooks/abc", write: true, expectStatus: 400 },
  { name: "刪筆記本 會員 → 403", as: "member", method: "DELETE", path: "/api/notes/notebooks/1", write: true, expectStatus: 403 },

  // ── PATCH /notebooks/:id ──
  { name: "改筆記本標題 + 排序", as: "coach", method: "PATCH", path: "/api/notes/notebooks/2", body: { title: " 新標題 ", sortOrder: 0.125 }, write: true },
  { name: "轉移筆記本 + 開通(新授權列)", as: "coach", method: "PATCH", path: "/api/notes/notebooks/2",
    body: { clientUserId: 9, grantCourse: true }, write: true },
  { name: "轉移筆記本 + 開通(重新啟用既有授權)", as: "admin", method: "PATCH", path: "/api/notes/notebooks/1",
    body: { clientUserId: 9, grantCourse: true }, write: true },
  { name: "轉移筆記本 不開通", as: "coach", method: "PATCH", path: "/api/notes/notebooks/3", body: { clientUserId: 4 }, write: true },
  { name: "轉移筆記本 同一人(不算轉移)", as: "coach", method: "PATCH", path: "/api/notes/notebooks/3",
    body: { clientUserId: 5, title: "同一人" }, write: true },
  { name: "轉移筆記本 撞 (客戶, 課程) 唯一 → 409", as: "coach", method: "PATCH", path: "/api/notes/notebooks/1",
    body: { clientUserId: 5 }, write: true, expectStatus: 409 },
  { name: "轉移筆記本 目標不存在 → 400", as: "coach", method: "PATCH", path: "/api/notes/notebooks/1",
    body: { clientUserId: 999 }, write: true, expectStatus: 400 },
  { name: "改筆記本 sortOrder 型別錯 → 400", as: "coach", method: "PATCH", path: "/api/notes/notebooks/1",
    body: { sortOrder: "1" }, write: true, expectStatus: 400 },
  { name: "改筆記本 空本體 → 400", as: "coach", method: "PATCH", path: "/api/notes/notebooks/1", body: {}, write: true, expectStatus: 400 },
  { name: "改筆記本 已刪除 → 404", as: "coach", method: "PATCH", path: "/api/notes/notebooks/4", body: { title: "x" }, write: true, expectStatus: 404 },
  { name: "改筆記本 會員 → 403", as: "member", method: "PATCH", path: "/api/notes/notebooks/1", body: { title: "x" }, write: true, expectStatus: 403 },

  // ── GET /notebooks/:id/tree ──
  { name: "筆記本樹", as: "member", method: "GET", path: "/api/notes/notebooks/1/tree" },
  { name: "筆記本樹 owner", as: "coach", method: "GET", path: "/api/notes/notebooks/1/tree" },
  { name: "筆記本樹 空的筆記本", as: "member", method: "GET", path: "/api/notes/notebooks/2/tree" },
  { name: "筆記本樹 別人的 → 404", as: "member2", method: "GET", path: "/api/notes/notebooks/1/tree", expectStatus: 404 },
  { name: "筆記本樹 本人但授權無效 → 404", as: "member2", method: "GET", path: "/api/notes/notebooks/4001/tree", expectStatus: 404 },
  { name: "筆記本樹 已刪除 → 404", as: "coach", method: "GET", path: "/api/notes/notebooks/4/tree", expectStatus: 404 },
  { name: "筆記本樹 id 格式錯 → 400", as: "member", method: "GET", path: "/api/notes/notebooks/0/tree", expectStatus: 400 },

  // ── GET /pages/:id ──
  { name: "單頁(jsonb content、bigint[] ancestors)", as: "member", method: "GET", path: "/api/notes/pages/3" },
  { name: "單頁 database(categories)", as: "coach", method: "GET", path: "/api/notes/pages/2" },
  { name: "單頁 深層", as: "admin", method: "GET", path: "/api/notes/pages/4002" },
  { name: "別人的頁 → 403/404", as: "member2", method: "GET", path: "/api/notes/pages/3" },
  { name: "單頁 已刪除 → 404", as: "member", method: "GET", path: "/api/notes/pages/4", expectStatus: 404 },
  { name: "單頁 沒資料的會員 → 404", as: "empty", method: "GET", path: "/api/notes/pages/1", expectStatus: 404 },
  { name: "單頁 id 格式錯 → 400", as: "member", method: "GET", path: "/api/notes/pages/1.5", expectStatus: 400 },

  // ── POST /pages ──
  { name: "建子頁(客戶)", as: "member", method: "POST", path: "/api/notes/pages",
    body: { notebookId: 1, parentId: 2, title: "新頁", categoryId: "c1", sortOrder: 3.5 }, write: true, expectStatus: 201 },
  { name: "建 database 子頁(owner)", as: "coach", method: "POST", path: "/api/notes/pages",
    body: { notebookId: 1, parentId: 4002, type: "database", title: "深層看板", sortOrder: 9 }, write: true, expectStatus: 201 },
  { name: "建子頁 父頁不在此筆記本 → 400", as: "coach", method: "POST", path: "/api/notes/pages",
    body: { notebookId: 1, parentId: 5, title: "x", sortOrder: 1 }, write: true, expectStatus: 400 },
  { name: "建子頁 父頁已刪除 → 400", as: "member", method: "POST", path: "/api/notes/pages",
    body: { notebookId: 1, parentId: 4, title: "x", sortOrder: 1 }, write: true, expectStatus: 400 },
  { name: "建子頁 別人的筆記本 → 404", as: "member2", method: "POST", path: "/api/notes/pages",
    body: { notebookId: 1, parentId: 2, title: "越權", sortOrder: 1 }, write: true, expectStatus: 404 },
  { name: "建子頁 缺 parentId → 400", as: "member", method: "POST", path: "/api/notes/pages",
    body: { notebookId: 1, title: "x" }, write: true, expectStatus: 400 },

  // ── PATCH /pages/:id ──
  { name: "改頁 metadata", as: "member", method: "PATCH", path: "/api/notes/pages/3",
    body: { title: "改名", icon: null, categoryId: "c2", sortOrder: 0.75 }, write: true },
  { name: "改頁 database categories", as: "coach", method: "PATCH", path: "/api/notes/pages/2",
    body: { categories: [{ id: "c1", name: "腿", color: "green" }, { id: "c9", name: "新", color: 12 }] }, write: true },
  { name: "改頁 page 設 categories → 400", as: "coach", method: "PATCH", path: "/api/notes/pages/3",
    body: { categories: [] }, write: true, expectStatus: 400 },
  { name: "改頁 categories 重複 id → 400", as: "coach", method: "PATCH", path: "/api/notes/pages/2",
    body: { categories: [{ id: "a", name: "1" }, { id: "a", name: "2" }] }, write: true, expectStatus: 400 },
  { name: "改頁 content(版本相符)", as: "member", method: "PATCH", path: "/api/notes/pages/3",
    body: { content: [{ type: "paragraph", content: [{ type: "text", text: "新內容 \"引號\"" }] }], version: 2, title: "連標題" }, write: true },
  { name: "改頁 content 版本衝突 → 409", as: "coach", method: "PATCH", path: "/api/notes/pages/3",
    body: { content: [], version: 1 }, write: true, expectStatus: 409 },
  { name: "改頁 content 沒帶 version → 400", as: "coach", method: "PATCH", path: "/api/notes/pages/3",
    body: { content: [] }, write: true, expectStatus: 400 },
  { name: "改頁 content 不是陣列 → 400", as: "coach", method: "PATCH", path: "/api/notes/pages/3",
    body: { content: { a: 1 }, version: 2 }, write: true, expectStatus: 400 },
  { name: "改頁 空本體 → 400", as: "coach", method: "PATCH", path: "/api/notes/pages/3", body: {}, write: true, expectStatus: 400 },
  { name: "改頁 別人的 → 404", as: "member2", method: "PATCH", path: "/api/notes/pages/3", body: { title: "越權" }, write: true, expectStatus: 404 },

  // ── POST /pages/:id/move ──
  { name: "搬移子樹(重寫 ancestors,已刪除頁不動)", as: "member", method: "POST", path: "/api/notes/pages/3/move",
    body: { parentId: 4003, sortOrder: 2.5, categoryId: "x".repeat(65) }, write: true },
  { name: "搬移 中間層(只改尾段前綴)", as: "coach", method: "POST", path: "/api/notes/pages/4001/move",
    body: { parentId: 1, categoryId: "c2" }, write: true },
  { name: "搬移 root → 400", as: "coach", method: "POST", path: "/api/notes/pages/1/move", body: { parentId: 2 }, write: true, expectStatus: 400 },
  { name: "搬移 到自己 → 400", as: "coach", method: "POST", path: "/api/notes/pages/3/move", body: { parentId: 3 }, write: true, expectStatus: 400 },
  { name: "搬移 到自己的子頁 → 400", as: "coach", method: "POST", path: "/api/notes/pages/3/move", body: { parentId: 4002 }, write: true, expectStatus: 400 },
  { name: "搬移 目標在別的筆記本 → 400", as: "coach", method: "POST", path: "/api/notes/pages/3/move", body: { parentId: 5 }, write: true, expectStatus: 400 },
  { name: "搬移 別人的頁 → 404", as: "member2", method: "POST", path: "/api/notes/pages/3/move", body: { parentId: 1 }, write: true, expectStatus: 404 },
  { name: "搬移 缺 parentId → 400", as: "coach", method: "POST", path: "/api/notes/pages/3/move", body: {}, write: true, expectStatus: 400 },

  // ── DELETE /pages/:id ──
  { name: "刪頁 + 子樹", as: "member", method: "DELETE", path: "/api/notes/pages/3", write: true },
  { name: "刪頁 root → 400", as: "coach", method: "DELETE", path: "/api/notes/pages/1", write: true, expectStatus: 400 },
  { name: "刪頁 別人的 → 404", as: "member2", method: "DELETE", path: "/api/notes/pages/3", write: true, expectStatus: 404 },
  { name: "刪頁 id 格式錯 → 400", as: "member", method: "DELETE", path: "/api/notes/pages/-1", write: true, expectStatus: 400 },

  // ── POST /admin/grant-course ──
  { name: "開通課程(新)", as: "coach", method: "POST", path: "/api/notes/admin/grant-course", body: { userId: 4, courseId: 1 }, write: true, expectStatus: 201 },
  { name: "開通課程(重新啟用)", as: "admin", method: "POST", path: "/api/notes/admin/grant-course", body: { userId: 9, courseId: 1 }, write: true },
  { name: "開通課程 缺欄 → 400", as: "coach", method: "POST", path: "/api/notes/admin/grant-course", body: { userId: 4 }, write: true, expectStatus: 400 },
  { name: "開通課程 不存在的課(FK)→ 500", knownDiff: { id: "KD-20", reason: "P-22:壞輸入 → 400(舊:一律 500;utils/httpStatus.ts dbErrorStatus)" }, as: "coach", method: "POST", path: "/api/notes/admin/grant-course",
    body: { userId: 4, courseId: 999 }, write: true, expectStatus: 500 },
  { name: "開通課程 會員 → 403", as: "member", method: "POST", path: "/api/notes/admin/grant-course", body: { userId: 3, courseId: 3 }, write: true, expectStatus: 403 },
]);
