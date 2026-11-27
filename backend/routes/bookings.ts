/**
 * @fileoverview 預約路由
 *
 * 用戶面（登入即可）：
 *   GET    /api/bookings/slots?from&to        取可預約時段
 *   POST   /api/bookings                      送出預約（pending）
 *   GET    /api/bookings/mine                 自己的預約
 *   POST   /api/bookings/:id/cancel           取消自己的預約
 *
 * 教練/admin 面：
 *   GET    /api/bookings/coach/all            全部預約（可 filter by status）
 *   GET    /api/bookings/coach/pending        待審核
 *   POST   /api/bookings/:id/approve          批准 + 同步 Google
 *   POST   /api/bookings/:id/reject           拒絕
 *   POST   /api/bookings/:id/coach-cancel     教練取消 confirmed
 */

import express, { Request, Response, Router } from "express";
import { startOfDay } from "date-fns/startOfDay";
import { addDays } from "date-fns/addDays";
import { badInputAsNull, db } from "../db/index.js";
import { authenticateToken } from "../middleware/auth.js";
import { requireCoachOrAdmin, getActiveCoach } from "../middleware/coachAuth.js";
import {
  computeAvailableSlots,
  isSlotAvailable,
  type AvailabilityRule,
  type CoachSettings,
  type Interval,
} from "../utils/slots.js";
import {
  getCoachBusyIntervals,
  createCoachEvent,
  deleteCoachEvent,
  type CoachGoogleContext,
} from "../utils/googleCalendar.js";
import { logger } from "../utils/logger.js";
import { createNotification } from "../utils/notifications.js";
import { dbErrorStatus } from "../utils/httpStatus.js";

/** 取教練 user_id（給通知教練用） */
async function getCoachUserId(coachId: number): Promise<number | null> {
  // 原程式不看 error:查詢失敗 = 沒有教練 user_id(只影響「要不要通知教練」);保留同樣的降級(規範 §4.2 ①)
  try {
    const data = await db.maybeOne<{ user_id: number }>(
      `SELECT user_id FROM coach_profile WHERE id = $1`,
      [coachId],
    );
    return data?.user_id || null;
  } catch {
    return null;
  }
}

// ===== SQL(具名常數;值一律 $n 參數)=====

/** 多對一嵌入 course:courses(…)(外鍵 bookings.course_id → courses;§5.1) */
const MY_BOOKINGS_SQL = `
  SELECT b.id, b.start_at, b.end_at, b.status, b.user_note, b.coach_note, b.contact_email, b.contact_phone,
         b.created_at, b.confirmed_at, b.cancelled_at, b.rejected_at, b.cancelled_by,
         (SELECT to_jsonb(c) FROM (
            SELECT courses.course_id, courses.course_title, courses.course_slug, courses.course_thumbnail_url
              FROM courses WHERE courses.course_id = b.course_id
          ) c) AS course
    FROM bookings b
   WHERE b.user_id = $1
   ORDER BY b.start_at DESC`;

/**
 * 教練全部預約(原 bookings.ts:432)。KD-04:原本嵌入 users(…, name, …),雲端 users 沒有 name 欄 → 永遠 500;
 * 改成 username AS name(沿用 chat.ts `name:username` 的慣例)。條件式 gte / lte → 可為 NULL 的參數(§7.1)。
 */
const COACH_ALL_SQL = `
  SELECT b.id, b.start_at, b.end_at, b.status, b.user_note, b.coach_note, b.contact_email, b.contact_phone,
         b.google_event_id, b.created_at, b.confirmed_at, b.cancelled_at, b.rejected_at, b.cancelled_by,
         (SELECT to_jsonb(u) FROM (
            SELECT users.user_id, users.username AS name, users.display_name, users.email, users.phone_number
              FROM users WHERE users.user_id = b.user_id
          ) u) AS "user",
         (SELECT to_jsonb(c) FROM (
            SELECT courses.course_id, courses.course_title, courses.course_slug
              FROM courses WHERE courses.course_id = b.course_id
          ) c) AS course
    FROM bookings b
   WHERE b.coach_id = $1
     AND b.status = ANY($2::text[])
     AND ($3::timestamptz IS NULL OR b.start_at >= $3)
     AND ($4::timestamptz IS NULL OR b.start_at <= $4)
   ORDER BY b.start_at ASC`;

/** 教練待審(原 bookings.ts:465);KD-04 同上 */
const COACH_PENDING_SQL = `
  SELECT b.id, b.start_at, b.end_at, b.status, b.user_note, b.contact_email, b.contact_phone, b.created_at,
         (SELECT to_jsonb(u) FROM (
            SELECT users.user_id, users.username AS name, users.display_name, users.email
              FROM users WHERE users.user_id = b.user_id
          ) u) AS "user",
         (SELECT to_jsonb(c) FROM (
            SELECT courses.course_id, courses.course_title
              FROM courses WHERE courses.course_id = b.course_id
          ) c) AS course
    FROM bookings b
   WHERE b.coach_id = $1
     AND b.status = 'pending'
   ORDER BY b.start_at ASC`;

/** 教練 Google 連線設定(取消 / 批准時同步 Google 用) */
const COACH_GOOGLE_SQL = `SELECT google_calendar_id, google_refresh_token, timezone FROM coach_profile WHERE id = $1`;

/** 把 ISO 時間格成 YYYY/MM/DD HH:mm（給通知 body 用） */
function fmtBookingTime(iso: string): string {
  const d = new Date(iso);
  const z = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}/${z(d.getMonth() + 1)}/${z(d.getDate())} ${z(d.getHours())}:${z(d.getMinutes())}`;
}

const router: Router = express.Router();

// =======================================================
// 共用 helper
// =======================================================

async function loadCoachSettingsAndRules(): Promise<{
  coachId: number;
  google: CoachGoogleContext;
  settings: CoachSettings;
  rules: AvailabilityRule[];
} | null> {
  const coach = await getActiveCoach();
  if (!coach) return null;

  const profile = await badInputAsNull(
    db.maybeOne<{
      id: number;
      timezone: string;
      default_slot_minutes: number;
      buffer_minutes: number;
      booking_notice_hours: number;
      booking_window_days: number;
      google_calendar_id: string;
      google_refresh_token: string | null;
    }>(
      `SELECT id, timezone, default_slot_minutes, buffer_minutes, booking_notice_hours, booking_window_days,
              google_calendar_id, google_refresh_token
         FROM coach_profile
        WHERE id = $1`,
      [coach.id],
    ),
  );
  if (!profile) return null;

  // 原程式 `if (rErr) return null`:查詢失敗 = 當作沒有教練設定
  let rules: Array<{ weekday: number; start_time: string; end_time: string }>;
  try {
    rules = await db.many(
      `SELECT weekday, start_time, end_time FROM coach_availability_rules WHERE coach_id = $1 AND is_active = true`,
      [coach.id],
    );
  } catch {
    return null;
  }

  return {
    coachId: coach.id,
    google: {
      googleCalendarId: profile.google_calendar_id,
      googleRefreshToken: profile.google_refresh_token,
      timezone: profile.timezone,
    },
    settings: {
      timezone: profile.timezone,
      defaultSlotMinutes: profile.default_slot_minutes,
      bufferMinutes: profile.buffer_minutes,
      bookingNoticeHours: profile.booking_notice_hours,
      bookingWindowDays: profile.booking_window_days,
    },
    rules: rules.map((r) => ({
      weekday: r.weekday,
      // DB 回的 TIME 會是 'HH:mm:ss' 字串
      startTime: String(r.start_time).slice(0, 5),
      endTime: String(r.end_time).slice(0, 5),
    })),
  };
}

async function loadBusyIntervals(
  coachId: number,
  google: CoachGoogleContext,
  from: Date,
  to: Date,
): Promise<Interval[]> {
  // 1. 現有 pending/confirmed 預約
  // 原程式不看 error(失敗 = 當作沒有忙碌區間 → 可能重複預約);改成讓錯誤往外丟 → 500(規範 §4.2 ②)
  const existing = await db.many<{ start_at: string; end_at: string }>(
    `SELECT start_at, end_at FROM bookings
      WHERE coach_id = $1 AND status = ANY($2::text[]) AND end_at >= $3 AND start_at <= $4`,
    [coachId, ["pending", "confirmed"], from.toISOString(), to.toISOString()],
  );

  // 2. 休假
  const timeOff = await db.many<{ start_at: string; end_at: string }>(
    `SELECT start_at, end_at FROM coach_time_off WHERE coach_id = $1 AND end_at >= $2 AND start_at <= $3`,
    [coachId, from.toISOString(), to.toISOString()],
  );

  // 3. Google busy（若已連結）
  const gBusy = await getCoachBusyIntervals(google, from, to);

  const toInterval = (s: string | Date, e: string | Date): Interval => ({
    start: s instanceof Date ? s : new Date(s),
    end: e instanceof Date ? e : new Date(e),
  });

  return [
    ...existing.map((b) => toInterval(b.start_at, b.end_at)),
    ...timeOff.map((t) => toInterval(t.start_at, t.end_at)),
    ...gBusy.map((g) => toInterval(g.start, g.end)),
  ];
}

// =======================================================
// 用戶面 API（需登入）
// =======================================================

/** GET /api/bookings/slots?from=YYYY-MM-DD&to=YYYY-MM-DD */
router.get(
  "/slots",
  authenticateToken,
  async (req: Request, res: Response): Promise<void> => {
    try {
      const fromStr = String(req.query.from || "");
      const toStr = String(req.query.to || "");
      if (!fromStr || !toStr) {
        res.status(400).json({ error: "需指定 from 與 to 日期" });
        return;
      }
      const from = new Date(`${fromStr}T00:00:00Z`);
      const to = new Date(`${toStr}T00:00:00Z`);
      if (isNaN(from.getTime()) || isNaN(to.getTime())) {
        res.status(400).json({ error: "日期格式錯誤" });
        return;
      }

      const ctx = await loadCoachSettingsAndRules();
      if (!ctx) {
        res.json([]);
        return;
      }
      const busy = await loadBusyIntervals(ctx.coachId, ctx.google, from, to);
      const slots = computeAvailableSlots(
        ctx.settings,
        ctx.rules,
        busy,
        from,
        to,
      );
      res.json(slots);
    } catch (err) {
      console.error("Get slots error:", err);
      res.status(dbErrorStatus(err)).json({ error: "取得時段失敗" });
    }
  },
);

/** POST /api/bookings — 送出預約 */
router.post(
  "/",
  authenticateToken,
  async (req: Request, res: Response): Promise<void> => {
    try {
      const userId = req.user?.userId;
      if (!userId) {
        res.status(401).json({ error: "未登入" });
        return;
      }
      const {
        startAt,
        endAt,
        courseId,
        userNote,
        contactEmail,
        contactPhone,
      } = req.body;

      if (!startAt || !endAt) {
        res.status(400).json({ error: "起訖時間為必填" });
        return;
      }
      if (!contactEmail && !contactPhone) {
        res.status(400).json({ error: "請提供 email 或電話至少一項" });
        return;
      }

      const ctx = await loadCoachSettingsAndRules();
      if (!ctx) {
        res.status(404).json({ error: "尚未設定教練" });
        return;
      }

      const start = new Date(startAt);
      const end = new Date(endAt);
      if (isNaN(start.getTime()) || isNaN(end.getTime())) {
        res.status(400).json({ error: "時間格式錯誤" });
        return;
      }

      // 重新驗證 slot 真的可預約（避免前端繞過）。
      // busy 撈「整天 ±1 小時」而非只撈該 slot 區間：isSlotAvailable 內部會
      // 重算整天的 slot，且 buffer 需要看到 slot 邊界外的相鄰忙碌區間——
      // 只撈 slot 區間會漏掉「結束於 slot 開始前幾分鐘」的既有預約。
      const dayFrom = new Date(startOfDay(start).getTime() - 3_600_000);
      const dayTo = new Date(addDays(startOfDay(start), 1).getTime() + 3_600_000);
      const busy = await loadBusyIntervals(ctx.coachId, ctx.google, dayFrom, dayTo);
      if (!isSlotAvailable(ctx.settings, ctx.rules, busy, start, end)) {
        res.status(409).json({ error: "該時段已不可預約" });
        return;
      }

      const data = await db.one<{ id: number }>(
        `INSERT INTO bookings
           (coach_id, user_id, course_id, start_at, end_at, status, user_note, contact_email, contact_phone)
         VALUES ($1, $2, $3, $4, $5, 'pending', $6, $7, $8)
         RETURNING *`,
        [
          ctx.coachId,
          Number(userId),
          courseId || null,
          start.toISOString(),
          end.toISOString(),
          userNote || "",
          contactEmail || "",
          contactPhone || "",
        ],
      );

      // 通知教練：有新預約待審核
      const coachUserId = await getCoachUserId(ctx.coachId);
      if (coachUserId) {
        void createNotification({
          userId: coachUserId,
          type: "booking_pending",
          title: "🔔 有新預約待審核",
          body: `預約時間：${fmtBookingTime(start.toISOString())}`,
          link: "/coach",
          metadata: { booking_id: data.id, user_id: Number(userId) },
        }).catch(() => {});
      }

      res.json(data);
    } catch (err) {
      console.error("Create booking error:", err);
      res.status(dbErrorStatus(err)).json({ error: "送出預約失敗" });
    }
  },
);

/** GET /api/bookings/mine — 自己的預約 */
router.get(
  "/mine",
  authenticateToken,
  async (req: Request, res: Response): Promise<void> => {
    try {
      const userId = req.user?.userId;
      const rows = await db.many(MY_BOOKINGS_SQL, [Number(userId)]);
      res.json(rows);
    } catch (err) {
      console.error("Get my bookings error:", err);
      res.status(dbErrorStatus(err)).json({ error: "取得預約失敗" });
    }
  },
);

/** POST /api/bookings/:id/cancel — 用戶取消自己的 */
router.post(
  "/:id/cancel",
  authenticateToken,
  async (req: Request, res: Response): Promise<void> => {
    try {
      const { id } = req.params;
      const userId = req.user?.userId;

      // 先撈此預約驗證所有權 + 時間
      // 原程式 single() 不看 error:0 列 / 壞 id(22P02)→ null → 404
      const booking = await badInputAsNull(
        db.maybeOne<{ id: number; user_id: number; start_at: string; status: string; google_event_id: string | null; coach_id: number }>(
          `SELECT id, user_id, start_at, status, google_event_id, coach_id FROM bookings WHERE id = $1`,
          [id],
        ),
      );
      if (!booking) {
        res.status(404).json({ error: "預約不存在" });
        return;
      }
      if (Number(booking.user_id) !== Number(userId)) {
        res.status(403).json({ error: "無權限取消此預約" });
        return;
      }
      if (!["pending", "confirmed"].includes(booking.status)) {
        res
          .status(400)
          .json({ error: `目前狀態 ${booking.status} 不可取消` });
        return;
      }

      // confirmed 必須在 cancellation_hours 之前
      if (booking.status === "confirmed") {
        const profile = await db.maybeOne<{ cancellation_hours: number }>(
          `SELECT cancellation_hours FROM coach_profile WHERE id = $1`,
          [booking.coach_id],
        );
        const cutoffHours = profile?.cancellation_hours ?? 24;
        const diffMs =
          new Date(booking.start_at).getTime() - Date.now();
        if (diffMs / 3_600_000 < cutoffHours) {
          res
            .status(400)
            .json({
              error: `開始前 ${cutoffHours} 小時內不可取消，請直接聯絡教練`,
            });
          return;
        }
      }

      // 若有 Google event，一起刪
      if (booking.google_event_id) {
        const profile = await db.maybeOne<{ google_calendar_id: string; google_refresh_token: string | null; timezone: string }>(
          COACH_GOOGLE_SQL,
          [booking.coach_id],
        );
        if (profile) {
          await deleteCoachEvent(
            {
              googleCalendarId: profile.google_calendar_id,
              googleRefreshToken: profile.google_refresh_token,
              timezone: profile.timezone,
            },
            booking.google_event_id,
          );
        }
      }

      const data = await db.one(
        `UPDATE bookings
            SET status = 'cancelled', cancelled_at = $2, cancelled_by = 'user', google_event_id = NULL
          WHERE id = $1
          RETURNING *`,
        [id, new Date().toISOString()],
      );

      // 用戶取消 confirmed 預約 → 通知教練（你之前的需求）
      if (booking.status === "confirmed") {
        const coachUserId = await getCoachUserId(booking.coach_id);
        if (coachUserId) {
          void createNotification({
            userId: coachUserId,
            type: "booking_cancelled",
            title: "⚠️ 用戶取消已確認的預約",
            body: `原本時間：${fmtBookingTime(booking.start_at)}`,
            link: "/coach",
            metadata: { booking_id: booking.id, cancelled_by: "user" },
          }).catch(() => {});
        }
      }

      res.json(data);
    } catch (err) {
      console.error("Cancel booking error:", err);
      res.status(dbErrorStatus(err)).json({ error: "取消預約失敗" });
    }
  },
);

// =======================================================
// 教練 / admin 面 API
// =======================================================

/** GET /api/bookings/coach/all?status=pending,confirmed&from&to */
router.get(
  "/coach/all",
  authenticateToken,
  requireCoachOrAdmin,
  async (req: Request, res: Response): Promise<void> => {
    try {
      const coachId = req.coach!.id;
      const statusFilter = String(req.query.status || "");
      const statuses = statusFilter
        ? statusFilter.split(",").filter(Boolean)
        : ["pending", "confirmed", "rejected", "cancelled", "completed"];

      const rows = await db.many(COACH_ALL_SQL, [
        coachId,
        statuses,
        req.query.from ? String(req.query.from) : null,
        req.query.to ? String(req.query.to) : null,
      ]);
      res.json(rows);
    } catch (err) {
      console.error("Get all bookings error:", err);
      res.status(dbErrorStatus(err)).json({ error: "取得預約失敗" });
    }
  },
);

/** GET /api/bookings/coach/pending */
router.get(
  "/coach/pending",
  authenticateToken,
  requireCoachOrAdmin,
  async (req: Request, res: Response): Promise<void> => {
    try {
      const coachId = req.coach!.id;
      const rows = await db.many(COACH_PENDING_SQL, [coachId]);
      res.json(rows);
    } catch (err) {
      console.error("Get pending bookings error:", err);
      res.status(dbErrorStatus(err)).json({ error: "取得待審核預約失敗" });
    }
  },
);

/** POST /api/bookings/:id/approve — 批准 + 同步 Google */
router.post(
  "/:id/approve",
  authenticateToken,
  requireCoachOrAdmin,
  async (req: Request, res: Response): Promise<void> => {
    try {
      const { id } = req.params;
      const coachId = req.coach!.id;
      const { coachNote } = req.body;

      const booking = await badInputAsNull(
        db.maybeOne<{
          id: number;
          status: string;
          start_at: string;
          end_at: string;
          coach_id: number;
          user_id: number;
          contact_email: string | null;
          user_note: string | null;
          course_id: number | null;
        }>(
          `SELECT id, status, start_at, end_at, coach_id, user_id, contact_email, user_note, course_id
             FROM bookings WHERE id = $1`,
          [id],
        ),
      );
      if (!booking || Number(booking.coach_id) !== Number(coachId)) {
        res.status(404).json({ error: "預約不存在或非此教練" });
        return;
      }
      if (booking.status !== "pending") {
        res
          .status(400)
          .json({ error: `狀態 ${booking.status} 不可批准（需 pending）` });
        return;
      }

      // 拿教練 profile 建 Google event
      const profile = await db.maybeOne<{
        google_calendar_id: string;
        google_refresh_token: string | null;
        timezone: string;
        display_name: string;
      }>(
        `SELECT google_calendar_id, google_refresh_token, timezone, display_name FROM coach_profile WHERE id = $1`,
        [coachId],
      );

      // 取用戶名稱作為 summary
      // KD-04:原本選 users.name(雲端不存在)→ 永遠錯誤 → u = null → 名稱退回「用戶」;改成 username AS name
      const u = await db.maybeOne<{ name?: string; display_name?: string; email?: string }>(
        `SELECT username AS name, display_name, email FROM users WHERE user_id = $1`,
        [booking.user_id],
      );
      const attendeeName = u?.display_name || u?.name || u?.email || "用戶";
      const attendeeEmail = booking.contact_email || u?.email;

      let googleEventId: string | null = null;
      if (profile) {
        googleEventId = await createCoachEvent(
          {
            googleCalendarId: profile.google_calendar_id,
            googleRefreshToken: profile.google_refresh_token,
            timezone: profile.timezone,
          },
          {
            startIso: new Date(booking.start_at).toISOString(),
            endIso: new Date(booking.end_at).toISOString(),
            summary: `諮詢 — ${attendeeName}`,
            description: booking.user_note || "",
            attendeeEmail,
            bookingId: booking.id, // 寫入事件 extendedProperties 供對帳
          },
        );
      }

      const data = await db.one(
        `UPDATE bookings
            SET status = 'confirmed', confirmed_at = $2, coach_note = $3, google_event_id = $4
          WHERE id = $1
          RETURNING *`,
        [id, new Date().toISOString(), coachNote || "", googleEventId],
      );

      // 通知用戶：預約已批准
      void createNotification({
        userId: booking.user_id,
        type: "booking_approved",
        title: "✅ 預約已確認",
        body: `${fmtBookingTime(booking.start_at)} 的諮詢已被教練批准`,
        link: "/my-bookings",
        metadata: { booking_id: booking.id },
      }).catch(() => {});

      res.json(data);
    } catch (err) {
      logger.error("Approve booking failed", err as Error);
      res.status(dbErrorStatus(err)).json({ error: "批准預約失敗" });
    }
  },
);

/** POST /api/bookings/:id/reject */
router.post(
  "/:id/reject",
  authenticateToken,
  requireCoachOrAdmin,
  async (req: Request, res: Response): Promise<void> => {
    try {
      const { id } = req.params;
      const coachId = req.coach!.id;
      const { coachNote } = req.body;

      const booking = await badInputAsNull(
        db.maybeOne<{ status: string; coach_id: number; user_id: number; start_at: string }>(
          `SELECT status, coach_id, user_id, start_at FROM bookings WHERE id = $1`,
          [id],
        ),
      );
      if (!booking || Number(booking.coach_id) !== Number(coachId)) {
        res.status(404).json({ error: "預約不存在或非此教練" });
        return;
      }
      if (booking.status !== "pending") {
        res.status(400).json({ error: "僅 pending 可拒絕" });
        return;
      }

      const data = await db.one(
        `UPDATE bookings SET status = 'rejected', rejected_at = $2, coach_note = $3 WHERE id = $1 RETURNING *`,
        [id, new Date().toISOString(), coachNote || ""],
      );

      // 通知用戶：被拒絕
      void createNotification({
        userId: booking.user_id,
        type: "booking_rejected",
        title: "❌ 預約被婉拒",
        body: coachNote
          ? `教練回覆：${coachNote}`
          : `${fmtBookingTime(booking.start_at)} 的諮詢未被批准`,
        link: "/my-bookings",
        metadata: { booking_id: Number(id) },
      }).catch(() => {});

      res.json(data);
    } catch (err) {
      console.error("Reject booking error:", err);
      res.status(dbErrorStatus(err)).json({ error: "拒絕預約失敗" });
    }
  },
);

/** POST /api/bookings/:id/coach-cancel — 教練取消已確認的 */
router.post(
  "/:id/coach-cancel",
  authenticateToken,
  requireCoachOrAdmin,
  async (req: Request, res: Response): Promise<void> => {
    try {
      const { id } = req.params;
      const coachId = req.coach!.id;
      const { coachNote } = req.body;

      const booking = await badInputAsNull(
        db.maybeOne<{ status: string; coach_id: number; user_id: number; start_at: string; google_event_id: string | null }>(
          `SELECT status, coach_id, user_id, start_at, google_event_id FROM bookings WHERE id = $1`,
          [id],
        ),
      );
      if (!booking || Number(booking.coach_id) !== Number(coachId)) {
        res.status(404).json({ error: "預約不存在或非此教練" });
        return;
      }
      if (!["pending", "confirmed"].includes(booking.status)) {
        res.status(400).json({ error: "該狀態不可取消" });
        return;
      }

      if (booking.google_event_id) {
        const profile = await db.maybeOne<{ google_calendar_id: string; google_refresh_token: string | null; timezone: string }>(
          COACH_GOOGLE_SQL,
          [coachId],
        );
        if (profile) {
          await deleteCoachEvent(
            {
              googleCalendarId: profile.google_calendar_id,
              googleRefreshToken: profile.google_refresh_token,
              timezone: profile.timezone,
            },
            booking.google_event_id,
          );
        }
      }

      const data = await db.one(
        `UPDATE bookings
            SET status = 'cancelled', cancelled_at = $2, cancelled_by = $3, coach_note = $4, google_event_id = NULL
          WHERE id = $1
          RETURNING *`,
        [id, new Date().toISOString(), req.isAdmin ? "admin" : "coach", coachNote || ""],
      );

      // 通知用戶：教練取消
      void createNotification({
        userId: booking.user_id,
        type: "booking_cancelled",
        title: "⚠️ 預約被教練取消",
        body: coachNote
          ? `教練說明：${coachNote}`
          : `原本時間：${fmtBookingTime(booking.start_at)}`,
        link: "/my-bookings",
        metadata: { booking_id: Number(id), cancelled_by: "coach" },
      }).catch(() => {});

      res.json(data);
    } catch (err) {
      console.error("Coach cancel error:", err);
      res.status(dbErrorStatus(err)).json({ error: "取消預約失敗" });
    }
  },
);

export default router;
