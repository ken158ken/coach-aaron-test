/** routes/admin.ts(示範改寫檔:嵌入 + count + 分頁 + 動態條件 + upsert + 部分更新) */
import { defineCases } from "../lib/define.js";

const ITEMS_UNORDERED = { path: "$.orders[*].order_items", reason: "原查詢的 order_items 嵌入沒有 order,PostgREST 不保證順序" };

export default defineCases("admin", [
  // ---- 權限(middleware/auth.ts requireAdmin)----
  { name: "未登入 → 401", method: "GET", path: "/api/admin/users", expectStatus: 401 },
  { name: "一般會員 → 403", as: "member", method: "GET", path: "/api/admin/users", expectStatus: 403 },
  { name: "管理員(非教練)可進", as: "admin", method: "GET", path: "/api/admin/whitelist" },

  // ---- 會員列表:count + range + .or(ilike) ----
  { name: "會員列表 預設分頁", as: "admin", method: "GET", path: "/api/admin/users" },
  { name: "會員列表 第 2 頁 每頁 4", as: "admin", method: "GET", path: "/api/admin/users?page=2&limit=4" },
  { name: "會員列表 搜尋 email", as: "admin", method: "GET", path: "/api/admin/users?search=member" },
  { name: "會員列表 搜尋 中文 display_name", as: "admin", method: "GET", path: "/api/admin/users?search=%E9%99%B3" },
  { name: "會員列表 搜尋 無結果", as: "admin", method: "GET", path: "/api/admin/users?search=zzz-nobody" },
  { name: "會員列表 limit 非數字(PostgREST 實測:回 0 列 + total)", as: "admin", method: "GET", path: "/api/admin/users?limit=abc", expectStatus: 200 },
  {
    name: "會員列表 超出最後一頁", as: "admin", method: "GET", path: "/api/admin/users?page=9&limit=5",
    knownDiff: { id: "KD-03", reason: "PostgREST count=exact + offset 超過總數 → 416 → 舊程式 500;新程式回空清單 200" },
  },
  {
    name: "會員列表 搜尋含 *", as: "admin", method: "GET", path: "/api/admin/users?search=amy*member",
    knownDiff: { id: "KD-02", reason: "PostgREST ilike 的 * 是萬用字元;新程式參數化 ILIKE,* 是字面" },
  },

  // ---- 訂單:兩層嵌入 + count + range + 條件式 eq(原 admin.ts:326)----
  { name: "訂單列表 預設", as: "admin", method: "GET", path: "/api/admin/orders", unordered: [ITEMS_UNORDERED] },
  { name: "訂單列表 第 3 頁 每頁 7", as: "admin", method: "GET", path: "/api/admin/orders?page=3&limit=7", unordered: [ITEMS_UNORDERED] },
  { name: "訂單列表 status=paid", as: "admin", method: "GET", path: "/api/admin/orders?status=paid&limit=50", unordered: [ITEMS_UNORDERED] },
  { name: "訂單列表 status 無此值", as: "admin", method: "GET", path: "/api/admin/orders?status=nope" },
  { name: "訂單列表 超過最後一頁(真資料 0 筆訂單時第 3 頁即觸發)", as: "admin", method: "GET", path: "/api/admin/orders?page=99&limit=7",
    knownDiff: { id: "KD-03", reason: "PostgREST count=exact + offset 超過總數 → 416 → 舊程式 500;新程式回空清單 200" } },
  { name: "更新訂單 paid(寫入 paid_at)", as: "admin", method: "PUT", path: "/api/admin/orders/2", body: { status: "paid", notes: null }, write: true },
  { name: "更新訂單 只改 notes", as: "admin", method: "PUT", path: "/api/admin/orders/3", body: { notes: "改備註" }, write: true },
  { name: "更新訂單 空本體 → 500", knownDiff: { id: "KD-20", reason: "P-22:壞輸入 → 400(舊:一律 500;utils/httpStatus.ts dbErrorStatus)" }, as: "admin", method: "PUT", path: "/api/admin/orders/3", body: {}, write: true, expectStatus: 500 },
  { name: "更新訂單 不存在 → 500", knownDiff: { id: "KD-20", reason: "P-22:要更新 / 刪除的列不存在 → 404(舊:一律 500;utils/httpStatus.ts dbErrorStatus)" }, as: "admin", method: "PUT", path: "/api/admin/orders/99999", body: { notes: "x" }, write: true, expectStatus: 500 },

  // ---- 會員更新 / 軟刪除 ----
  { name: "更新會員 停用 + 改名", as: "admin", method: "PUT", path: "/api/admin/users/10", body: { isActive: false, displayName: "Lee(停用)" }, write: true },
  { name: "更新會員 display_name 設 null", as: "admin", method: "PUT", path: "/api/admin/users/9", body: { displayName: null }, write: true },
  { name: "更新會員 id 非數字 → 500", knownDiff: { id: "KD-20", reason: "P-22:壞輸入 → 400(舊:一律 500;utils/httpStatus.ts dbErrorStatus)" }, as: "admin", method: "PUT", path: "/api/admin/users/abc", body: { isActive: true }, write: true, expectStatus: 500 },
  { name: "軟刪除會員", as: "admin", method: "DELETE", path: "/api/admin/users/11", write: true },

  // ---- 白名單 ----
  { name: "白名單列表", as: "coach", method: "GET", path: "/api/admin/whitelist" },
  { name: "新增白名單 email", as: "admin", method: "POST", path: "/api/admin/whitelist", body: { email: "new.admin@example.test", note: "新管理員" }, write: true },
  { name: "新增白名單 只給手機、沒給 note", as: "admin", method: "POST", path: "/api/admin/whitelist", body: { phoneNumber: "0911222333" }, write: true },
  { name: "新增白名單 重複 email → 400(23505)", as: "admin", method: "POST", path: "/api/admin/whitelist", body: { email: "coach.aaron@example.test" }, write: true, expectStatus: 400 },
  { name: "新增白名單 都沒給 → 400", as: "admin", method: "POST", path: "/api/admin/whitelist", body: {}, write: true, expectStatus: 400 },
  { name: "更新白名單", as: "admin", method: "PUT", path: "/api/admin/whitelist/3", body: { displayName: "手機管理員", isActive: false }, write: true },
  { name: "切換白名單 啟用→停用", as: "admin", method: "POST", path: "/api/admin/whitelist/2/toggle", write: true },
  { name: "切換白名單 停用→啟用", as: "admin", method: "POST", path: "/api/admin/whitelist/4/toggle", write: true },
  { name: "切換白名單 不存在 → 404", as: "admin", method: "POST", path: "/api/admin/whitelist/999/toggle", write: true, expectStatus: 404 },
  { name: "切換白名單 id 格式錯 → 404", as: "admin", method: "POST", path: "/api/admin/whitelist/abc/toggle", write: true, expectStatus: 404 },
  { name: "刪除白名單", as: "admin", method: "DELETE", path: "/api/admin/whitelist/4", write: true },

  // ---- 售價可見性:upsert(onConflict)----
  { name: "售價可見性 會員 3", as: "admin", method: "GET", path: "/api/admin/price-visibility/3" },
  { name: "售價可見性 id 0 → 400", as: "admin", method: "GET", path: "/api/admin/price-visibility/0", expectStatus: 400 },
  { name: "售價可見性 upsert 既有列", as: "admin", method: "PUT", path: "/api/admin/price-visibility", body: { userId: 3, courseId: 1, showPrice: true }, write: true },
  { name: "售價可見性 upsert 新列", as: "admin", method: "PUT", path: "/api/admin/price-visibility", body: { userId: 9, courseId: 2, showPrice: true }, write: true },
  { name: "售價可見性 批次", as: "admin", method: "PUT", path: "/api/admin/price-visibility/batch", body: { userId: 4, showAll: true }, write: true },

  // ---- 統計:12 個 count / 排行並行 ----
  { name: "統計", as: "admin", method: "GET", path: "/api/admin/stats" },
]);
