/**
 * @fileoverview 在線狀態
 *
 * - POST /api/presence/heartbeat   登入用戶每 30 秒打一次更新 last_seen_at
 * - GET  /api/presence?userIds=1,2,3  批次查多人狀態
 */

import express, { Request, Response, Router } from "express";
import { db } from "../db/index.js";
import { authenticateToken } from "../middleware/auth.js";

const router: Router = express.Router();

/** 計算 status：< 60s = online，60s-300s = away，>= 300s = offline */
function computeStatus(lastSeenIso: string | null): "online" | "away" | "offline" {
  if (!lastSeenIso) return "offline";
  const diff = Date.now() - new Date(lastSeenIso).getTime();
  if (diff < 60_000) return "online";
  if (diff < 300_000) return "away";
  return "offline";
}

/** POST /api/presence/heartbeat */
router.post(
  "/heartbeat",
  authenticateToken,
  async (req: Request, res: Response): Promise<void> => {
    try {
      const userId = Number(req.user?.userId);
      const now = new Date().toISOString();
      // upsert(onConflict user_id;DO UPDATE SET = 原物件給的每一欄,規範 §6.3)
      await db.query(
        `INSERT INTO user_presence (user_id, last_seen_at, status) VALUES ($1, $2, 'online')
         ON CONFLICT (user_id) DO UPDATE
           SET user_id = EXCLUDED.user_id, last_seen_at = EXCLUDED.last_seen_at, status = EXCLUDED.status`,
        [userId, now],
      );
      res.json({ ok: true, last_seen_at: now });
    } catch (err) {
      console.error("heartbeat error:", err);
      res.status(500).json({ error: "心跳失敗" });
    }
  },
);

/** GET /api/presence?userIds=1,2,3 */
router.get(
  "/",
  authenticateToken,
  async (req: Request, res: Response): Promise<void> => {
    try {
      const ids = String(req.query.userIds || "")
        .split(",")
        .map((x) => Number(x))
        .filter((x) => x > 0);
      if (ids.length === 0) {
        res.json([]);
        return;
      }
      // 原程式不看 error(查詢失敗 → data = null → 全部當成沒紀錄);保留同樣的降級(規範 §4.2 ①),
      // 例如 userIds=1.5 → int 轉換 22P02 → 全部 offline
      let data: Array<{ user_id: number; last_seen_at: string }> = [];
      try {
        data = await db.many<{ user_id: number; last_seen_at: string }>(
          `SELECT user_id, last_seen_at FROM user_presence WHERE user_id = ANY($1::int[])`,
          [ids],
        );
      } catch (e) {
        console.error("get presence query error:", e instanceof Error ? e.message : String(e));
      }

      // 補沒紀錄的人
      const map = new Map<number, string>();
      (data || []).forEach((p) => map.set(p.user_id, p.last_seen_at));
      const result = ids.map((id) => {
        const last = map.get(id) || null;
        return {
          user_id: id,
          last_seen_at: last,
          status: computeStatus(last),
        };
      });
      res.json(result);
    } catch (err) {
      console.error("get presence error:", err);
      res.status(500).json({ error: "取得在線狀態失敗" });
    }
  },
);

export default router;
