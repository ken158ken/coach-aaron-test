/** routes/feedback.ts —— 11 端點全覆蓋(G4),含越權嘗試
 *
 * 權限模型(改寫不得改變):全部端點 requireAdmin(admin_whitelist.email);圖片串流另以 isAdminEmail 判斷;
 * 訊息編輯 / 刪除只限作者本人。越權案例:會員打 admin 端點(403)、未登入(401)、admin A 改 / 刪 admin B 的訊息(403)、
 * 會員讀私有圖(403)、作者已刪除(author_user_id NULL)的訊息任何人都不能改。
 *
 * W6:multipart 附圖(attachImages → 私有 bucket 落檔 + feedback_images INSERT)與私有圖讀取(真的檔案)都有案例;
 * 檔案系統最終狀態逐檔比(lib/media.ts)。
 */
import { defineCases, PARALLEL_NOTIFICATIONS } from "../lib/define.js";
import { PNG_A, PNG_B, PNG_C, PNG_D, png, dataUrl, SEED } from "../lib/mediaFixtures.js";

const T1 = "10000000-0000-4000-8000-000000000001"; // 教練開的串,3 則訊息,第 1 則有圖
const T2 = "10000000-0000-4000-8000-000000000002"; // resolved,1 則訊息(有圖、original_name 空)
const T3 = "10000000-0000-4000-8000-000000000003"; // 開發者(admin)開的串
const M1 = "11000000-0000-4000-8000-000000000001"; // T1 教練(user 1)發的,有圖
const M2 = "11000000-0000-4000-8000-000000000002"; // T1 開發者(user 2)發的
const M3 = "11000000-0000-4000-8000-000000000003"; // T1 作者已刪除(author_user_id NULL)
const I1 = "12000000-0000-4000-8000-000000000001";
const I2 = "12000000-0000-4000-8000-000000000002";
const NOPE = "19999999-0000-4000-8000-000000000000";

// 新增 uuid 主鍵列(feedback_threads / feedback_messages)的 5 個案例:整合時 runner 改成與列順序無關的整表比對,
// 原本縮小 tables 的寫法已恢復完整比對。通知對象(所有啟用中的白名單管理員)可能 ≥ 2 人 → Promise.all 並行通知,
// 用 PARALLEL_NOTIFICATIONS(只忽略通知 id 與廣播先後)。

export default defineCases("feedback", [
  // ── GET /admin ──
  { name: "回饋單列表(分頁 + 狀態)", as: "coach", method: "GET", path: "/api/feedback/admin?page=1&limit=10" },
  { name: "列表 預設參數", as: "admin", method: "GET", path: "/api/feedback/admin" },
  { name: "列表 第 2 頁每頁 1", as: "coach", method: "GET", path: "/api/feedback/admin?page=2&limit=1" },
  { name: "列表 狀態篩選", as: "coach", method: "GET", path: "/api/feedback/admin?status=resolved" },
  { name: "列表 非法狀態(忽略)", as: "coach", method: "GET", path: "/api/feedback/admin?status=bogus" },
  { name: "列表 標題搜尋", as: "coach", method: "GET", path: "/api/feedback/admin?search=%E9%A6%96%E9%A0%81" },
  { name: "列表 搜尋 + 狀態 無結果", as: "coach", method: "GET",
    path: "/api/feedback/admin?search=%E9%A6%96%E9%A0%81&status=resolved" },
  { name: "列表 limit 非數字", as: "coach", method: "GET", path: "/api/feedback/admin?limit=abc&page=-3" },
  { name: "列表 超過最後一頁", as: "coach", method: "GET", path: "/api/feedback/admin?page=99&limit=10",
    knownDiff: { id: "KD-03", reason: "offset 超過總數:舊 PostgREST 416 → 500;新 200 + 空清單 + 正確 total" } },
  { name: "列表 會員 → 403", as: "member", method: "GET", path: "/api/feedback/admin", expectStatus: 403 },
  { name: "列表 未登入 → 401", method: "GET", path: "/api/feedback/admin", expectStatus: 401 },

  // ── GET /admin/stats ──
  { name: "回饋單統計", as: "coach", method: "GET", path: "/api/feedback/admin/stats" },
  { name: "統計 會員 → 403", as: "member2", method: "GET", path: "/api/feedback/admin/stats", expectStatus: 403 },

  // ── POST /admin ──
  { name: "建串 教練(以開發者身分)", as: "coach", method: "POST", path: "/api/feedback/admin",
    body: { title: " 新問題 ", content: "內容", authorRole: "developer" }, write: true, expectStatus: 201, ...PARALLEL_NOTIFICATIONS },
  { name: "建串 admin 未帶身分(DEVELOPER_EMAIL → developer)", as: "admin", method: "POST", path: "/api/feedback/admin",
    body: { title: "開發者提問", content: "請看" }, write: true, expectStatus: 201, ...PARALLEL_NOTIFICATIONS },
  { name: "建串 教練 author_role=coach", as: "coach", method: "POST", path: "/api/feedback/admin",
    body: { title: "教練提問", content: "x", author_role: "COACH" }, write: true, expectStatus: 201, ...PARALLEL_NOTIFICATIONS },
  { name: "建串 缺標題 → 400", as: "coach", method: "POST", path: "/api/feedback/admin", body: { content: "x" }, write: true, expectStatus: 400 },
  { name: "建串 沒內容沒圖 → 400", as: "coach", method: "POST", path: "/api/feedback/admin", body: { title: "t" }, write: true, expectStatus: 400 },
  { name: "建串 標題過長 → 400", as: "coach", method: "POST", path: "/api/feedback/admin",
    body: { title: "a".repeat(201), content: "x" }, write: true, expectStatus: 400 },
  { name: "建串 會員 → 403", as: "member", method: "POST", path: "/api/feedback/admin",
    body: { title: "t", content: "x" }, write: true, expectStatus: 403 },

  // ── GET /admin/:id ──
  { name: "回饋單詳情(訊息 + 圖片)", as: "coach", method: "GET", path: `/api/feedback/admin/${T1}` },
  { name: "詳情 另一串(admin)", as: "admin", method: "GET", path: `/api/feedback/admin/${T2}` },
  { name: "詳情 不存在 → 404", as: "coach", method: "GET", path: `/api/feedback/admin/${NOPE}`, expectStatus: 404 },
  { name: "詳情 id 非 uuid → 404", as: "coach", method: "GET", path: "/api/feedback/admin/not-a-uuid", expectStatus: 404 },
  { name: "詳情 會員 → 403", as: "member", method: "GET", path: `/api/feedback/admin/${T1}`, expectStatus: 403 },

  // ── POST /admin/:id/messages ──
  { name: "回覆 教練(→ waiting_developer)", as: "coach", method: "POST", path: `/api/feedback/admin/${T3}/messages`,
    body: { content: " 回覆內容 ", authorRole: "coach" }, write: true, expectStatus: 201, ...PARALLEL_NOTIFICATIONS },
  { name: "回覆 admin(→ waiting_coach)", as: "admin", method: "POST", path: `/api/feedback/admin/${T1}/messages`,
    body: { content: "收到" }, write: true, expectStatus: 201, ...PARALLEL_NOTIFICATIONS },
  { name: "回覆 不存在 → 404", as: "coach", method: "POST", path: `/api/feedback/admin/${NOPE}/messages`,
    body: { content: "x" }, write: true, expectStatus: 404 },
  { name: "回覆 id 非 uuid → 404", as: "coach", method: "POST", path: "/api/feedback/admin/abc/messages",
    body: { content: "x" }, write: true, expectStatus: 404 },
  { name: "回覆 空內容 → 400", as: "coach", method: "POST", path: `/api/feedback/admin/${T1}/messages`,
    body: { content: "  " }, write: true, expectStatus: 400 },
  { name: "回覆 會員 → 403", as: "member", method: "POST", path: `/api/feedback/admin/${T1}/messages`,
    body: { content: "x" }, write: true, expectStatus: 403 },

  // ── PUT /admin/:id/status ──
  { name: "切狀態", as: "coach", method: "PUT", path: `/api/feedback/admin/${T1}/status`, body: { status: "resolved" }, write: true },
  { name: "切狀態 非法值 → 400", as: "coach", method: "PUT", path: `/api/feedback/admin/${T1}/status`, body: { status: "done" }, write: true, expectStatus: 400 },
  { name: "切狀態 不存在 → 404", as: "coach", method: "PUT", path: `/api/feedback/admin/${NOPE}/status`, body: { status: "resolved" }, write: true, expectStatus: 404 },
  { name: "切狀態 id 非 uuid → 500", knownDiff: { id: "KD-20", reason: "P-22:壞輸入 → 400(舊:一律 500;utils/httpStatus.ts dbErrorStatus)" }, as: "coach", method: "PUT", path: "/api/feedback/admin/abc/status", body: { status: "resolved" }, write: true, expectStatus: 500 },
  { name: "切狀態 會員 → 403", as: "member", method: "PUT", path: `/api/feedback/admin/${T1}/status`, body: { status: "resolved" }, write: true, expectStatus: 403 },

  // ── PUT /admin/:id/title ──
  { name: "改標題", as: "admin", method: "PUT", path: `/api/feedback/admin/${T2}/title`, body: { title: " 新標題 " }, write: true },
  { name: "改標題 空 → 400", as: "admin", method: "PUT", path: `/api/feedback/admin/${T2}/title`, body: { title: "" }, write: true, expectStatus: 400 },
  { name: "改標題 不存在 → 404", as: "admin", method: "PUT", path: `/api/feedback/admin/${NOPE}/title`, body: { title: "x" }, write: true, expectStatus: 404 },
  { name: "改標題 會員 → 403", as: "member", method: "PUT", path: `/api/feedback/admin/${T2}/title`, body: { title: "x" }, write: true, expectStatus: 403 },

  // ── DELETE /admin/:id ──
  { name: "刪整串(含訊息與圖片列)", as: "coach", method: "DELETE", path: `/api/feedback/admin/${T1}`, write: true },
  { name: "刪整串 不存在 → 404", as: "coach", method: "DELETE", path: `/api/feedback/admin/${NOPE}`, write: true, expectStatus: 404 },
  { name: "刪整串 id 非 uuid → 404", as: "coach", method: "DELETE", path: "/api/feedback/admin/abc", write: true, expectStatus: 404 },
  { name: "刪整串 會員 → 403", as: "member", method: "DELETE", path: `/api/feedback/admin/${T1}`, write: true, expectStatus: 403 },

  // ── GET /images/:imageId/file(私有 bucket 串流)──
  { name: "私有圖下載", as: "coach", method: "GET", path: `/api/feedback/images/${I1}/file` },
  { name: "私有圖 admin(原檔名空 → image)", as: "admin", method: "GET", path: `/api/feedback/images/${I2}/file` },
  { name: "私有圖 會員越權 → 403", as: "member", method: "GET", path: `/api/feedback/images/${I1}/file`, expectStatus: 403 },
  { name: "私有圖 沒資料的會員越權 → 403", as: "empty", method: "GET", path: `/api/feedback/images/${I1}/file`, expectStatus: 403 },
  { name: "私有圖 未登入 → 401", method: "GET", path: `/api/feedback/images/${I1}/file`, expectStatus: 401 },
  { name: "私有圖 不存在 → 404", as: "coach", method: "GET", path: `/api/feedback/images/${NOPE}/file`, expectStatus: 404 },
  { name: "私有圖 id 非 uuid → 404", as: "coach", method: "GET", path: "/api/feedback/images/abc/file", expectStatus: 404 },

  // ── PUT /messages/:messageId(只限作者)──
  { name: "改自己的訊息", as: "coach", method: "PUT", path: `/api/feedback/messages/${M1}`, body: { content: " 改過 " }, write: true },
  { name: "改別人的訊息(admin 改教練的)→ 403", as: "admin", method: "PUT", path: `/api/feedback/messages/${M1}`,
    body: { content: "越權" }, write: true, expectStatus: 403 },
  { name: "改別人的訊息(教練改開發者的)→ 403", as: "coach", method: "PUT", path: `/api/feedback/messages/${M2}`,
    body: { content: "越權" }, write: true, expectStatus: 403 },
  { name: "改作者已刪除的訊息 → 403", as: "coach", method: "PUT", path: `/api/feedback/messages/${M3}`,
    body: { content: "越權" }, write: true, expectStatus: 403 },
  { name: "改訊息 空內容 → 400", as: "coach", method: "PUT", path: `/api/feedback/messages/${M1}`, body: { content: "" }, write: true, expectStatus: 400 },
  { name: "改訊息 不存在 → 404", as: "coach", method: "PUT", path: `/api/feedback/messages/${NOPE}`, body: { content: "x" }, write: true, expectStatus: 404 },
  { name: "改訊息 id 非 uuid → 404", as: "coach", method: "PUT", path: "/api/feedback/messages/abc", body: { content: "x" }, write: true, expectStatus: 404 },
  { name: "改訊息 會員 → 403", as: "member", method: "PUT", path: `/api/feedback/messages/${M1}`, body: { content: "x" }, write: true, expectStatus: 403 },

  // ── DELETE /messages/:messageId(只限作者)──
  { name: "刪自己的訊息(連帶刪圖)", as: "coach", method: "DELETE", path: `/api/feedback/messages/${M1}`, write: true },
  { name: "刪自己的訊息(無圖)", as: "admin", method: "DELETE", path: `/api/feedback/messages/${M2}`, write: true },
  { name: "刪別人的訊息 → 403", as: "admin", method: "DELETE", path: `/api/feedback/messages/${M1}`, write: true, expectStatus: 403 },
  { name: "刪作者已刪除的訊息 → 403", as: "admin", method: "DELETE", path: `/api/feedback/messages/${M3}`, write: true, expectStatus: 403 },
  { name: "刪訊息 不存在 → 404", as: "coach", method: "DELETE", path: `/api/feedback/messages/${NOPE}`, write: true, expectStatus: 404 },
  { name: "刪訊息 會員 → 403", as: "member", method: "DELETE", path: `/api/feedback/messages/${M1}`, write: true, expectStatus: 403 },

  // ── W6:附圖(multipart → 私有 bucket + feedback_images INSERT)與私有圖讀取 ──
  { name: "W6 建串 附兩張圖", as: "coach", method: "POST", path: "/api/feedback/admin", write: true, expectStatus: 201,
    multipart: { fields: { title: "附圖的串", content: "看圖" }, files: [png("images", PNG_A, "一.png"), png("images", PNG_B, "")] }, ...PARALLEL_NOTIFICATIONS },
  { name: "W6 建串 只有圖沒有內容", as: "admin", method: "POST", path: "/api/feedback/admin", write: true, expectStatus: 201,
    multipart: { fields: { title: "只有圖" }, files: [png("images", PNG_C, "截圖 1.png")] }, ...PARALLEL_NOTIFICATIONS },
  { name: "W6 回覆 附圖(不支援的格式被略過)", as: "coach", method: "POST", path: `/api/feedback/admin/${T3}/messages`, write: true, expectStatus: 201,
    multipart: { fields: { content: "補圖", authorRole: "coach" }, files: [png("images", PNG_D, "d.png"), { field: "images", filename: "x.html", contentType: "text/html", data: "<b>x</b>" }] },
    ...PARALLEL_NOTIFICATIONS },
  { name: "W6 私有圖 T1 第二張(檔案在 bucket、沒有 DB 列)猜路徑 → 不存在", as: "coach", method: "GET", path: "/api/feedback/images/12000000-0000-4000-8000-0000000000ff/file", expectStatus: 404 },
]);
