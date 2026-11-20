/**
 * 路由統一掛載
 * 所有 /api/* route 都在這裡集中 mount，讓 index.ts 只管 app 初始化與 middleware。
 */

import type { Express } from "express";

import authRoutes        from "./auth.js";
import authGoogleRoutes  from "./authGoogle.js";
import authLineRoutes    from "./authLine.js";
import coursesRoutes     from "./courses.js";
import videosRoutes      from "./videos.js";
import lessonsRoutes     from "./lessons.js";
import adminRoutes       from "./admin.js";
import articlesRoutes    from "./articles.js";
import userRoutes        from "./user.js";
import searchRoutes      from "./search.js";
import contentRoutes     from "./content.js";
import contactRoutes     from "./contact.js";
import slidesRoutes      from "./slides.js";
import marqueeRoutes     from "./marquee.js";
import podcastRoutes     from "./podcast.js";
import coachRoutes       from "./coach.js";
import bookingRoutes     from "./bookings.js";
import chatRoutes        from "./chat.js";
import presenceRoutes    from "./presence.js";
import chatCronRoutes    from "./chatCron.js";
import imageCronRoutes   from "./imageCron.js";
import uploadsRoutes     from "./uploads.js";
import notificationsRoutes from "./notifications.js";
import landingRoutes     from "./landing.js";
import exportRoutes      from "./export.js";
import adminExportRoutes from "./adminExport.js";
import whispersRoutes    from "./whispers.js";
import feedbackRoutes    from "./feedback.js";
import notesRoutes       from "./notes.js";
import trackRoutes, { trafficAdminRouter } from "./track.js";
import { registerRealtime } from "../realtime/stream.js";

export function registerRoutes(app: Express): void {
  // ── 認證 ──────────────────────────────────────────────
  app.use("/api/auth",        authRoutes);
  app.use("/api/auth/google", authGoogleRoutes);
  app.use("/api/auth/line",   authLineRoutes);

  // ── 公開內容 ──────────────────────────────────────────
  app.use("/api/courses",     coursesRoutes);
  app.use("/api/videos",      videosRoutes);
  app.use("/api/lessons",     lessonsRoutes);
  app.use("/api/articles",    articlesRoutes);
  app.use("/api/content",     contentRoutes);
  app.use("/api/slides",      slidesRoutes);
  app.use("/api/marquee",     marqueeRoutes);
  app.use("/api/podcast",     podcastRoutes);
  app.use("/api/landing",     landingRoutes);

  // ── 用戶 ──────────────────────────────────────────────
  app.use("/api/user",        userRoutes);
  app.use("/api/contact",     contactRoutes);
  app.use("/api/search",      searchRoutes);

  // ── 預約系統 ──────────────────────────────────────────
  app.use("/api/coach",       coachRoutes);
  app.use("/api/bookings",    bookingRoutes);

  // ── 客戶筆記本（教練×客戶雙人共筆） ──────────────────
  app.use("/api/notes",       notesRoutes);

  // ── 聊天 & 在線狀態 ───────────────────────────────────
  app.use("/api/chat",        chatRoutes);
  app.use("/api/presence",    presenceRoutes);

  // ── 通知 ──────────────────────────────────────────────
  app.use("/api/notifications", notificationsRoutes);

  // ── 即時通訊(SSE;取代 Supabase Realtime,見 docs/即時通訊.md)───
  registerRealtime(app);

  // ── 圖片上傳（統一入口） ──────────────────────────────
  app.use("/api/uploads",     uploadsRoutes);

  // ── 流量量測（AEO/GEO 來源分類；公開、無 cookie 無 PII） ──
  app.use("/api/track",       trackRoutes);

  // ── 後台管理 ──────────────────────────────────────────
  // trafficAdminRouter 先掛：它自帶 authenticateToken+requireAdmin，
  // 放在 adminRoutes 前面可避免 admin.ts 的 router 層守衛重跑一次
  app.use("/api/admin",         trafficAdminRouter);
  app.use("/api/admin",         adminRoutes);
  app.use("/api/admin/export",  adminExportRoutes);

  // ── 匯出（會員端） ────────────────────────────────────
  app.use("/api/export",      exportRoutes);

  // ── 悄悄話 ────────────────────────────────────────────
  app.use("/api/whispers",    whispersRoutes);

  // ── 意見反饋 ──────────────────────────────────────────
  app.use("/api/feedback",    feedbackRoutes);

  // ── 排程任務 ──────────────────────────────────────────
  app.use("/api/cron",        chatCronRoutes);
  app.use("/api/cron",        imageCronRoutes);
}
