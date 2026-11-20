/**
 * @fileoverview 通知路由
 *
 * 用戶面：
 *   GET    /api/notifications?status=unread&limit=20      自己的通知
 *   GET    /api/notifications/unread-count                未讀數
 *   POST   /api/notifications/:id/read                    標記單筆已讀
 *   POST   /api/notifications/read-all                    全部已讀
 *   DELETE /api/notifications/:id                         刪除
 *
 * Push 訂閱：
 *   GET    /api/notifications/push/public-key             VAPID public key
 *   POST   /api/notifications/push/subscribe              訂閱（前端 PushManager 拿到後 POST）
 *   POST   /api/notifications/push/unsubscribe            取消訂閱（傳 endpoint）
 *   GET    /api/notifications/push/status                 自己有沒有有效訂閱
 */

import express, { Request, Response, Router } from "express";
import { db } from "../db/index.js";
import { authenticateToken } from "../middleware/auth.js";
import { logger } from "../utils/logger.js";
import { getVapidPublicKey, isPushReady } from "../utils/notifications.js";
import { dbErrorStatus } from "../utils/httpStatus.js";

const router: Router = express.Router();

// ======================================================
// 列表 / 標已讀 / 刪除
// ======================================================

/** GET /api/notifications */
router.get(
  "/",
  authenticateToken,
  async (req: Request, res: Response): Promise<void> => {
    try {
      const userId = Number(req.user?.userId);
      const status = String(req.query.status || ""); // '', 'unread', 'read'
      const limit = Math.min(Number(req.query.limit) || 20, 100);

      // 條件式 .eq("is_read", …):status 不是 unread / read → 不過濾(NULL 參數)
      const isRead = status === "unread" ? false : status === "read" ? true : null;
      const rows = await db.many(
        `SELECT id, type, title, body, link, icon_url, metadata, is_read, read_at, created_at
           FROM notifications
          WHERE user_id = $1
            AND ($2::boolean IS NULL OR is_read = $2)
          ORDER BY created_at DESC, id DESC
          LIMIT $3`,
        [userId, isRead, limit],
      );
      res.json(rows);
    } catch (err) {
      logger.error("取得通知失敗", err as Error);
      res.status(dbErrorStatus(err)).json({ error: "取得通知失敗" });
    }
  },
);

/** GET /api/notifications/unread-count */
router.get(
  "/unread-count",
  authenticateToken,
  async (req: Request, res: Response): Promise<void> => {
    try {
      const userId = Number(req.user?.userId);
      // 原程式不看 error(失敗 → count = null → 0);保留同樣的降級(規範 §4.2 ①)
      let count = 0;
      try {
        count = await db.count(
          `SELECT count(*) FROM notifications WHERE user_id = $1 AND is_read = false`,
          [userId],
        );
      } catch (e) {
        logger.warn("未讀數查詢失敗(回 0)", { error: e instanceof Error ? e.message : String(e) });
      }
      res.json({ count: count || 0 });
    } catch (err) {
      logger.error("取得未讀數失敗", err as Error);
      res.status(dbErrorStatus(err)).json({ error: "取得未讀數失敗" });
    }
  },
);

/** POST /api/notifications/:id/read */
router.post(
  "/:id/read",
  authenticateToken,
  async (req: Request, res: Response): Promise<void> => {
    try {
      const userId = Number(req.user?.userId);
      const id = Number(req.params.id);
      await db.query(
        `UPDATE notifications SET is_read = true, read_at = $3 WHERE id = $1 AND user_id = $2`,
        [id, userId, new Date().toISOString()],
      );
      res.json({ success: true });
    } catch (err) {
      logger.error("標記已讀失敗", err as Error);
      res.status(dbErrorStatus(err)).json({ error: "標記已讀失敗" });
    }
  },
);

/** POST /api/notifications/read-all */
router.post(
  "/read-all",
  authenticateToken,
  async (req: Request, res: Response): Promise<void> => {
    try {
      const userId = Number(req.user?.userId);
      await db.query(
        `UPDATE notifications SET is_read = true, read_at = $2 WHERE user_id = $1 AND is_read = false`,
        [userId, new Date().toISOString()],
      );
      res.json({ success: true });
    } catch (err) {
      logger.error("全部已讀失敗", err as Error);
      res.status(dbErrorStatus(err)).json({ error: "全部已讀失敗" });
    }
  },
);

/** DELETE /api/notifications/:id */
router.delete(
  "/:id",
  authenticateToken,
  async (req: Request, res: Response): Promise<void> => {
    try {
      const userId = Number(req.user?.userId);
      const id = Number(req.params.id);
      await db.query(`DELETE FROM notifications WHERE id = $1 AND user_id = $2`, [id, userId]);
      res.json({ success: true });
    } catch (err) {
      logger.error("刪除通知失敗", err as Error);
      res.status(dbErrorStatus(err)).json({ error: "刪除通知失敗" });
    }
  },
);

// ======================================================
// Push subscription
// ======================================================

/** GET /api/notifications/push/public-key */
router.get(
  "/push/public-key",
  (_req: Request, res: Response): void => {
    res.json({
      publicKey: getVapidPublicKey(),
      enabled: isPushReady(),
    });
  },
);

/**
 * POST /api/notifications/push/subscribe
 *
 * 兩種 body 變體：
 *
 *   Web Push（瀏覽器）：
 *     { endpoint: string, keys: { p256dh, auth }, userAgent? }
 *
 *   FCM（Android app）：
 *     { provider: 'fcm', token: string, userAgent? }
 *     → token 會塞到 endpoint 欄位（保持 unique 約束），p256dh / auth 留空
 */
router.post(
  "/push/subscribe",
  authenticateToken,
  async (req: Request, res: Response): Promise<void> => {
    try {
      const userId = Number(req.user?.userId);
      const { provider, token, endpoint, keys, userAgent } = req.body;

      let row: {
        user_id: number;
        endpoint: string;
        provider: "web" | "fcm";
        p256dh: string | null;
        auth: string | null;
        user_agent: string | null;
        last_used_at: string;
      };

      if (provider === "fcm") {
        if (!token || typeof token !== "string") {
          res.status(400).json({ error: "缺少 FCM token" });
          return;
        }
        row = {
          user_id: userId,
          endpoint: token,
          provider: "fcm",
          p256dh: null,
          auth: null,
          user_agent: userAgent || null,
          last_used_at: new Date().toISOString(),
        };
      } else {
        if (!endpoint || !keys?.p256dh || !keys?.auth) {
          res.status(400).json({ error: "缺少訂閱資料" });
          return;
        }
        row = {
          user_id: userId,
          endpoint,
          provider: "web",
          p256dh: keys.p256dh,
          auth: keys.auth,
          user_agent: userAgent || null,
          last_used_at: new Date().toISOString(),
        };
      }

      // upsert(onConflict endpoint;DO UPDATE SET = row 的每一欄,規範 §6.3)
      await db.query(
        `INSERT INTO push_subscriptions (user_id, endpoint, provider, p256dh, auth, user_agent, last_used_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7)
         ON CONFLICT (endpoint) DO UPDATE
           SET user_id = EXCLUDED.user_id, endpoint = EXCLUDED.endpoint, provider = EXCLUDED.provider,
               p256dh = EXCLUDED.p256dh, auth = EXCLUDED.auth, user_agent = EXCLUDED.user_agent,
               last_used_at = EXCLUDED.last_used_at`,
        [row.user_id, row.endpoint, row.provider, row.p256dh, row.auth, row.user_agent, row.last_used_at],
      );
      res.json({ success: true });
    } catch (err) {
      logger.error("Push 訂閱失敗", err as Error);
      res.status(dbErrorStatus(err)).json({ error: "Push 訂閱失敗" });
    }
  },
);

/** POST /api/notifications/push/unsubscribe */
router.post(
  "/push/unsubscribe",
  authenticateToken,
  async (req: Request, res: Response): Promise<void> => {
    try {
      const userId = Number(req.user?.userId);
      const { endpoint } = req.body;
      if (!endpoint) {
        res.status(400).json({ error: "缺少 endpoint" });
        return;
      }
      await db.query(`DELETE FROM push_subscriptions WHERE user_id = $1 AND endpoint = $2`, [
        userId,
        endpoint,
      ]);
      res.json({ success: true });
    } catch (err) {
      logger.error("Push 取消訂閱失敗", err as Error);
      res.status(dbErrorStatus(err)).json({ error: "Push 取消訂閱失敗" });
    }
  },
);

/** GET /api/notifications/push/status — 自己是否有有效訂閱 */
router.get(
  "/push/status",
  authenticateToken,
  async (req: Request, res: Response): Promise<void> => {
    try {
      const userId = Number(req.user?.userId);
      // 原程式不看 error(失敗 → count = null → 未訂閱);保留同樣的降級(規範 §4.2 ①)
      let count = 0;
      try {
        count = await db.count(`SELECT count(*) FROM push_subscriptions WHERE user_id = $1`, [userId]);
      } catch (e) {
        logger.warn("push 訂閱數查詢失敗(視為未訂閱)", { error: e instanceof Error ? e.message : String(e) });
      }
      res.json({ subscribed: (count || 0) > 0, enabled: isPushReady() });
    } catch (err) {
      logger.error("取得 push 狀態失敗", err as Error);
      res.status(dbErrorStatus(err)).json({ error: "取得 push 狀態失敗" });
    }
  },
);

export default router;
