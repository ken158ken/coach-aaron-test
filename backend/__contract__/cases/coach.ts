/** routes/coach.ts —— 18 端點全覆蓋(G4)
 *
 * 對照環境擋掉所有對外連線、教練沒有 google_refresh_token(fixture)→ Google 相關端點走到「尚未連結 → 409」
 * 或 OAuth 交換失敗的分支;bookings 連動改期 / 取消的 UPDATE 在 Google 呼叫成功之後才執行,對照環境打不到
 * (兩邊同樣在 409 前停下),該段只靠程式審查。findLinkedBooking 的查詢由「預約事件改全天 → 400」案例實際走到。
 */
import { defineCases } from "../lib/define.js";

/** callback 用的 state:base64url(JSON),內含 coachId */
const STATE_OK = Buffer.from(JSON.stringify({ coachId: 1, userId: 1, random: "x", ts: 1 })).toString("base64url");
const STATE_NO_COACH = Buffer.from(JSON.stringify({ userId: 1 })).toString("base64url");

export default defineCases("coach", [
  // ── 公開 ──
  { name: "公開教練資料", method: "GET", path: "/api/coach/profile" },
  { name: "教練可預約時段規則", method: "GET", path: "/api/coach/availability" },
  { name: "休假清單(只列未結束的)", method: "GET", path: "/api/coach/time-off" },

  // ── PUT /profile ──
  { name: "改教練設定", as: "coach", method: "PUT", path: "/api/coach/profile",
    body: { displayName: "Aaron 新名", bufferMinutes: 15, bookingWindowDays: 45, isActive: true, googleCalendarId: "cal@example.test" }, write: true },
  { name: "改教練設定 admin 也可", as: "admin", method: "PUT", path: "/api/coach/profile", body: { timezone: "UTC" }, write: true },
  { name: "改教練設定 空本體 → 500", knownDiff: { id: "KD-20", reason: "P-22:壞輸入 → 400(舊:一律 500;utils/httpStatus.ts dbErrorStatus)" }, as: "coach", method: "PUT", path: "/api/coach/profile", body: {}, write: true, expectStatus: 500 },
  { name: "改教練設定 型別錯(整數欄給字串)→ 500", knownDiff: { id: "KD-20", reason: "P-22:壞輸入 → 400(舊:一律 500;utils/httpStatus.ts dbErrorStatus)" }, as: "coach", method: "PUT", path: "/api/coach/profile",
    body: { defaultSlotMinutes: "abc" }, write: true, expectStatus: 500 },
  { name: "改教練設定 會員 → 403", as: "member", method: "PUT", path: "/api/coach/profile", body: { displayName: "x" }, write: true, expectStatus: 403 },
  { name: "改教練設定 未登入 → 401", method: "PUT", path: "/api/coach/profile", body: { displayName: "x" }, write: true, expectStatus: 401 },

  // ── GET /profile/full ──
  { name: "完整設定", as: "coach", method: "GET", path: "/api/coach/profile/full" },
  { name: "完整設定 admin", as: "admin", method: "GET", path: "/api/coach/profile/full" },
  { name: "完整設定 會員 → 403", as: "member", method: "GET", path: "/api/coach/profile/full", expectStatus: 403 },

  // ── POST /availability ──
  { name: "新增時段", as: "coach", method: "POST", path: "/api/coach/availability",
    body: { weekday: 2, startTime: "09:00", endTime: "12:30:15" }, write: true },
  { name: "新增時段 weekday 超出 → 400", as: "coach", method: "POST", path: "/api/coach/availability",
    body: { weekday: 7, startTime: "09:00", endTime: "10:00" }, write: true, expectStatus: 400 },
  { name: "新增時段 end<start(CHECK)→ 500", knownDiff: { id: "KD-20", reason: "P-22:壞輸入 → 400(舊:一律 500;utils/httpStatus.ts dbErrorStatus)" }, as: "coach", method: "POST", path: "/api/coach/availability",
    body: { weekday: 1, startTime: "10:00", endTime: "09:00" }, write: true, expectStatus: 500 },
  { name: "新增時段 時間格式錯 → 500", knownDiff: { id: "KD-20", reason: "P-22:壞輸入 → 400(舊:一律 500;utils/httpStatus.ts dbErrorStatus)" }, as: "coach", method: "POST", path: "/api/coach/availability",
    body: { weekday: 1, startTime: "nope", endTime: "09:00" }, write: true, expectStatus: 500 },
  { name: "新增時段 會員 → 403", as: "member", method: "POST", path: "/api/coach/availability",
    body: { weekday: 1, startTime: "09:00", endTime: "10:00" }, write: true, expectStatus: 403 },

  // ── PUT /availability/:id ──
  { name: "改時段", as: "coach", method: "PUT", path: "/api/coach/availability/8", body: { isActive: true, startTime: "13:00" }, write: true },
  { name: "改時段 不存在 → 500", knownDiff: { id: "KD-20", reason: "P-22:要更新 / 刪除的列不存在 → 404(舊:一律 500;utils/httpStatus.ts dbErrorStatus)" }, as: "coach", method: "PUT", path: "/api/coach/availability/999", body: { isActive: false }, write: true, expectStatus: 500 },
  { name: "改時段 空本體 → 500", knownDiff: { id: "KD-20", reason: "P-22:壞輸入 → 400(舊:一律 500;utils/httpStatus.ts dbErrorStatus)" }, as: "coach", method: "PUT", path: "/api/coach/availability/8", body: {}, write: true, expectStatus: 500 },
  { name: "改時段 id 非數字 → 500", knownDiff: { id: "KD-20", reason: "P-22:壞輸入 → 400(舊:一律 500;utils/httpStatus.ts dbErrorStatus)" }, as: "coach", method: "PUT", path: "/api/coach/availability/abc", body: { isActive: false }, write: true, expectStatus: 500 },
  { name: "改時段 會員 → 403", as: "member", method: "PUT", path: "/api/coach/availability/8", body: { isActive: false }, write: true, expectStatus: 403 },

  // ── DELETE /availability/:id ──
  { name: "刪時段", as: "coach", method: "DELETE", path: "/api/coach/availability/8", write: true },
  { name: "刪時段 不存在(仍 success)", as: "admin", method: "DELETE", path: "/api/coach/availability/999", write: true },
  { name: "刪時段 id 非數字 → 500", knownDiff: { id: "KD-20", reason: "P-22:壞輸入 → 400(舊:一律 500;utils/httpStatus.ts dbErrorStatus)" }, as: "coach", method: "DELETE", path: "/api/coach/availability/abc", write: true, expectStatus: 500 },
  { name: "刪時段 會員 → 403", as: "member", method: "DELETE", path: "/api/coach/availability/1", write: true, expectStatus: 403 },

  // ── POST /time-off ──
  { name: "新增休假", as: "coach", method: "POST", path: "/api/coach/time-off",
    body: { startAt: "2027-01-01T00:00:00+08:00", endAt: "2027-01-02T00:00:00.123456Z", reason: "元旦" }, write: true },
  { name: "新增休假 無理由 → 空字串", as: "coach", method: "POST", path: "/api/coach/time-off",
    body: { startAt: "2027-02-01T00:00:00Z", endAt: "2027-02-01T06:00:00Z" }, write: true },
  { name: "新增休假 缺時間 → 400", as: "coach", method: "POST", path: "/api/coach/time-off", body: { startAt: "2027-02-01T00:00:00Z" }, write: true, expectStatus: 400 },
  { name: "新增休假 end<start(CHECK)→ 500", knownDiff: { id: "KD-20", reason: "P-22:壞輸入 → 400(舊:一律 500;utils/httpStatus.ts dbErrorStatus)" }, as: "coach", method: "POST", path: "/api/coach/time-off",
    body: { startAt: "2027-02-02T00:00:00Z", endAt: "2027-02-01T00:00:00Z" }, write: true, expectStatus: 500 },
  { name: "新增休假 會員 → 403", as: "member", method: "POST", path: "/api/coach/time-off",
    body: { startAt: "2027-02-01T00:00:00Z", endAt: "2027-02-01T06:00:00Z" }, write: true, expectStatus: 403 },

  // ── DELETE /time-off/:id ──
  { name: "刪休假", as: "coach", method: "DELETE", path: "/api/coach/time-off/2", write: true },
  { name: "刪休假 不存在(仍 success)", as: "coach", method: "DELETE", path: "/api/coach/time-off/999", write: true },
  { name: "刪休假 會員 → 403", as: "member", method: "DELETE", path: "/api/coach/time-off/1", write: true, expectStatus: 403 },

  // ── Google 連結 ──
  { name: "Google 狀態(未連結)", as: "coach", method: "GET", path: "/api/coach/google/status" },
  { name: "Google 狀態 會員 → 403", as: "member", method: "GET", path: "/api/coach/google/status", expectStatus: 403 },
  { name: "Google 授權 會員 → 403", as: "member", method: "GET", path: "/api/coach/google/connect", expectStatus: 403 },
  { name: "Google 授權 未登入 → 401", method: "GET", path: "/api/coach/google/connect", expectStatus: 401 },
  { name: "Google callback 使用者拒絕", method: "GET", path: "/api/coach/google/callback?error=access_denied" },
  { name: "Google callback 沒有 code", method: "GET", path: "/api/coach/google/callback?state=abc" },
  { name: "Google callback state 不符", method: "GET", path: "/api/coach/google/callback?code=c&state=abc",
    headers: { cookie: "coach_oauth_state=xyz" } },
  { name: "Google callback state 無 coachId", method: "GET", path: `/api/coach/google/callback?code=c&state=${STATE_NO_COACH}`,
    headers: { cookie: `coach_oauth_state=${STATE_NO_COACH}` } },
  { name: "Google callback 交換 code 失敗(對外連線被擋)", method: "GET", path: `/api/coach/google/callback?code=c&state=${STATE_OK}`,
    headers: { cookie: `coach_oauth_state=${STATE_OK}` }, write: true },
  { name: "Google 解除連結", as: "coach", method: "POST", path: "/api/coach/google/disconnect", write: true },
  { name: "Google 解除連結 會員 → 403", as: "member", method: "POST", path: "/api/coach/google/disconnect", write: true, expectStatus: 403 },

  // ── 後台日曆事件 ──
  { name: "事件列表 未連結 → 409", as: "coach", method: "GET",
    path: "/api/coach/google/events?from=2026-11-01T00:00:00Z&to=2026-12-01T00:00:00Z", expectStatus: 409 },
  { name: "事件列表 區間錯 → 400", as: "coach", method: "GET", path: "/api/coach/google/events?from=x&to=y", expectStatus: 400 },
  { name: "事件列表 會員 → 403", as: "member", method: "GET",
    path: "/api/coach/google/events?from=2026-11-01T00:00:00Z&to=2026-12-01T00:00:00Z", expectStatus: 403 },
  { name: "建立事件 未連結 → 409", as: "coach", method: "POST", path: "/api/coach/google/events",
    body: { summary: "課", start: "2026-12-01T01:00:00Z", end: "2026-12-01T02:00:00Z" }, write: true, expectStatus: 409 },
  { name: "建立事件 缺標題 → 400", as: "coach", method: "POST", path: "/api/coach/google/events",
    body: { start: "2026-12-01T01:00:00Z", end: "2026-12-01T02:00:00Z" }, write: true, expectStatus: 400 },
  { name: "編輯事件 預約事件改全天 → 400(走到 findLinkedBooking)", as: "coach", method: "PATCH",
    path: "/api/coach/google/events/gcal_evt_fake_1", body: { start: "2026-12-01", end: "2026-12-02", allDay: true }, write: true, expectStatus: 400 },
  { name: "編輯事件 已完成預約的事件改全天(不算連動)→ 409", as: "coach", method: "PATCH",
    path: "/api/coach/google/events/gcal_evt_fake_2", body: { start: "2026-12-01", end: "2026-12-02", allDay: true }, write: true, expectStatus: 409 },
  { name: "編輯事件 改時間 未連結 → 409", as: "admin", method: "PATCH",
    path: "/api/coach/google/events/gcal_evt_fake_1", body: { start: "2026-12-01T01:00:00Z", end: "2026-12-01T02:00:00Z" }, write: true, expectStatus: 409 },
  { name: "編輯事件 沒欄位 → 400", as: "coach", method: "PATCH", path: "/api/coach/google/events/gcal_evt_fake_1", body: {}, write: true, expectStatus: 400 },
  { name: "編輯事件 id 格式錯 → 400", as: "coach", method: "PATCH", path: "/api/coach/google/events/a!b", body: { summary: "x" }, write: true, expectStatus: 400 },
  { name: "刪除事件 預約事件 未連結 → 409", as: "coach", method: "DELETE", path: "/api/coach/google/events/gcal_evt_fake_1", write: true, expectStatus: 409 },
  { name: "刪除事件 id 格式錯 → 400", as: "coach", method: "DELETE", path: "/api/coach/google/events/ab", write: true, expectStatus: 400 },
  { name: "刪除事件 會員 → 403", as: "member", method: "DELETE", path: "/api/coach/google/events/gcal_evt_fake_1", write: true, expectStatus: 403 },
]);
