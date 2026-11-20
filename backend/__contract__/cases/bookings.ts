/** routes/bookings.ts(G1 改寫:22 條查詢 / 9 端點) */
import { defineCases } from "../lib/define.js";

const KD04_ALL = { id: "KD-04", reason: "bookings.ts:432 嵌入 users(…, name, …),雲端 users 沒有 name 欄 → 舊程式永遠 500;改寫改成 username AS name" };
const KD04_PENDING = { id: "KD-04", reason: "bookings.ts:465 同上(users.name 不存在)" };
// 可預約的整點時段(教練規則每天 00:00–23:59、30 分鐘一格;2026-11-29 10:00 台北)
const FREE = { startAt: "2026-11-29T02:00:00.000Z", endAt: "2026-11-29T02:30:00.000Z" };

export default defineCases("bookings", [
  // ---- 可預約時段(coach_profile + 規則 + 既有預約 / 休假 = 忙碌區間)----
  { name: "時段 含既有預約的幾天", as: "member", method: "GET", path: "/api/bookings/slots?from=2026-11-24&to=2026-11-27" },
  { name: "時段 含休假", as: "member", method: "GET", path: "/api/bookings/slots?from=2026-11-30&to=2026-12-02" },
  { name: "時段 缺 to → 400", as: "member", method: "GET", path: "/api/bookings/slots?from=2026-11-24", expectStatus: 400 },
  { name: "時段 日期格式錯 → 400", as: "member", method: "GET", path: "/api/bookings/slots?from=abc&to=2026-11-27", expectStatus: 400 },
  { name: "時段 未登入 → 401", method: "GET", path: "/api/bookings/slots?from=2026-11-24&to=2026-11-27", expectStatus: 401 },

  // ---- 送出預約 ----
  { name: "送出預約(含課程、備註、email)→ 通知教練", as: "member", method: "POST", path: "/api/bookings",
    body: { ...FREE, courseId: 2, userNote: "想練深蹲", contactEmail: "amy.member@example.test" }, write: true },
  { name: "送出預約 只給電話、沒有課程", as: "member2", method: "POST", path: "/api/bookings",
    body: { startAt: "2026-11-29T03:00:00.000Z", endAt: "2026-11-29T03:30:00.000Z", contactPhone: "0911000005" }, write: true },
  { name: "送出預約 與既有預約衝突 → 409", as: "member2", method: "POST", path: "/api/bookings",
    body: { startAt: "2026-11-25T06:00:00.000Z", endAt: "2026-11-25T06:30:00.000Z", contactPhone: "0911000005" }, write: true, expectStatus: 409 },
  { name: "送出預約 落在休假 → 409", as: "member", method: "POST", path: "/api/bookings",
    body: { startAt: "2026-11-30T23:30:00.000Z", endAt: "2026-12-01T00:00:00.000Z", contactPhone: "0911000003" }, write: true, expectStatus: 409 },
  { name: "送出預約 缺時間 → 400", as: "member", method: "POST", path: "/api/bookings", body: { contactPhone: "0911" }, write: true, expectStatus: 400 },
  { name: "送出預約 缺聯絡方式 → 400", as: "member", method: "POST", path: "/api/bookings", body: { ...FREE }, write: true, expectStatus: 400 },
  { name: "送出預約 時間格式錯 → 400", as: "member", method: "POST", path: "/api/bookings", body: { startAt: "x", endAt: "y", contactPhone: "0911" }, write: true, expectStatus: 400 },
  { name: "送出預約 課程 id 非數字 → 500", knownDiff: { id: "KD-20", reason: "P-22:壞輸入 → 400(舊:一律 500;utils/httpStatus.ts dbErrorStatus)" }, as: "member", method: "POST", path: "/api/bookings",
    body: { ...FREE, courseId: "abc", contactPhone: "0911" }, write: true, expectStatus: 500 },

  // ---- 我的預約(嵌入 course)----
  { name: "我的預約(嵌入課程)", as: "member", method: "GET", path: "/api/bookings/mine" },
  { name: "我的預約 沒有課程的預約", as: "empty", method: "GET", path: "/api/bookings/mine" },
  { name: "我的預約 沒資料", as: "admin", method: "GET", path: "/api/bookings/mine" },
  { name: "我的預約 未登入 → 401", method: "GET", path: "/api/bookings/mine", expectStatus: 401 },

  // ---- 會員取消 ----
  { name: "會員取消預約", as: "member", method: "POST", path: "/api/bookings/1/cancel", write: true },
  { name: "會員取消 confirmed(有 Google event)→ 通知教練", as: "member", method: "POST", path: "/api/bookings/2/cancel", write: true },
  { name: "會員取消 confirmed(沒有 Google event)", as: "member", method: "POST", path: "/api/bookings/7/cancel", write: true },
  { name: "會員取消 別人的 → 403", as: "member", method: "POST", path: "/api/bookings/6/cancel", write: true, expectStatus: 403 },
  { name: "會員取消 已拒絕 → 400", as: "empty", method: "POST", path: "/api/bookings/3/cancel", write: true, expectStatus: 400 },
  { name: "會員取消 不存在 → 404", as: "member", method: "POST", path: "/api/bookings/9999/cancel", write: true, expectStatus: 404 },
  { name: "會員取消 id 非數字 → 404", as: "member", method: "POST", path: "/api/bookings/abc/cancel", write: true, expectStatus: 404 },

  // ---- 教練:全部 / 待審 ----
  { name: "教練 全部預約(嵌入 users / courses)", as: "coach", method: "GET", path: "/api/bookings/coach/all", knownDiff: KD04_ALL },
  { name: "教練 全部預約 status 篩選", as: "coach", method: "GET", path: "/api/bookings/coach/all?status=pending,confirmed", knownDiff: KD04_ALL },
  { name: "教練 全部預約 from / to", as: "admin", method: "GET", path: "/api/bookings/coach/all?from=2026-11-26T00:00:00Z&to=2026-12-01T12:00:00Z", knownDiff: KD04_ALL },
  { name: "教練 全部預約 只有 from", as: "coach", method: "GET", path: "/api/bookings/coach/all?from=2026-11-27", knownDiff: KD04_ALL },
  { name: "教練 全部預約 status 無此值", as: "coach", method: "GET", path: "/api/bookings/coach/all?status=nope", knownDiff: KD04_ALL },
  { name: "教練 全部預約 會員 → 403", as: "member", method: "GET", path: "/api/bookings/coach/all", expectStatus: 403 },
  { name: "教練 待審", as: "coach", method: "GET", path: "/api/bookings/coach/pending", knownDiff: KD04_PENDING },
  { name: "教練 待審 管理員", as: "admin", method: "GET", path: "/api/bookings/coach/pending", knownDiff: KD04_PENDING },
  { name: "教練 待審 未登入 → 401", method: "GET", path: "/api/bookings/coach/pending", expectStatus: 401 },

  // ---- 批准 ----
  { name: "批准(含備註)→ 通知會員", as: "coach", method: "POST", path: "/api/bookings/1/approve", body: { coachNote: "記得帶水" }, write: true },
  { name: "批准 沒有備註", as: "admin", method: "POST", path: "/api/bookings/6/approve", body: {}, write: true },
  { name: "批准 已確認 → 400", as: "coach", method: "POST", path: "/api/bookings/2/approve", body: {}, write: true, expectStatus: 400 },
  { name: "批准 不存在 → 404", as: "coach", method: "POST", path: "/api/bookings/9999/approve", body: {}, write: true, expectStatus: 404 },
  { name: "批准 id 非數字 → 404", as: "coach", method: "POST", path: "/api/bookings/abc/approve", body: {}, write: true, expectStatus: 404 },
  { name: "批准 會員 → 403", as: "member", method: "POST", path: "/api/bookings/1/approve", body: {}, write: true, expectStatus: 403 },

  // ---- 拒絕 ----
  { name: "拒絕(含教練回覆)", as: "coach", method: "POST", path: "/api/bookings/6/reject", body: { coachNote: "那天滿了" }, write: true },
  { name: "拒絕 沒有回覆", as: "coach", method: "POST", path: "/api/bookings/1/reject", body: {}, write: true },
  { name: "拒絕 已確認 → 400", as: "coach", method: "POST", path: "/api/bookings/2/reject", body: {}, write: true, expectStatus: 400 },
  { name: "拒絕 不存在 → 404", as: "coach", method: "POST", path: "/api/bookings/9999/reject", body: {}, write: true, expectStatus: 404 },

  // ---- 教練取消 ----
  { name: "教練取消 confirmed(有 Google event)", as: "coach", method: "POST", path: "/api/bookings/2/coach-cancel", body: { coachNote: "教練生病" }, write: true },
  { name: "管理員取消 pending(cancelled_by = admin)", as: "admin", method: "POST", path: "/api/bookings/1/coach-cancel", body: {}, write: true },
  { name: "教練取消 已完成 → 400", as: "coach", method: "POST", path: "/api/bookings/4/coach-cancel", body: {}, write: true, expectStatus: 400 },
  { name: "教練取消 不存在 → 404", as: "coach", method: "POST", path: "/api/bookings/9999/coach-cancel", body: {}, write: true, expectStatus: 404 },
  { name: "教練取消 會員 → 403", as: "member", method: "POST", path: "/api/bookings/2/coach-cancel", body: {}, write: true, expectStatus: 403 },
]);
