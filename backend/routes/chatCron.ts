/**
 * @fileoverview 聊天訊息 7 天清理 cron
 *
 * 由 vercel.json 設定的 Cron Job 每天觸發一次：
 *   GET /api/cron/cleanup-chat
 *
 * 安全性：用 CRON_SECRET 驗證（Vercel Cron 會自動帶 Authorization: Bearer <secret>）
 *
 * 流程：
 *   1. 撈出 expires_at < NOW() 的訊息（含 image_path）
 *   2. 批次刪 storage 中對應檔
 *   3. 刪 DB row
 *   1–3 以每批 1000 則反覆做到沒有過期訊息為止(刻意差異 KD-13,修 P-13:原本只撈 1000 則刪檔、卻刪掉全部過期列,
 *   超過 1000 則時其餘訊息的圖檔永遠留在磁碟上)。
 */

import express, { Request, Response, Router } from "express";
import { db } from "../db/index.js";
import { logger } from "../utils/logger.js";
import { IMAGE_BUCKETS } from "../utils/imageStorage.js";
import * as mediaStore from "../storage/mediaStore.js";

const router: Router = express.Router();

/** 過期訊息清理的批次上限(1000 則 × 200 批 = 20 萬則 / 次;剩下的下次 cron 接著做) */
const CHAT_CLEANUP_MAX_ROUNDS = 200;

router.get(
  "/cleanup-chat",
  async (req: Request, res: Response): Promise<void> => {
    // 驗證 CRON_SECRET —— 未設定時直接拒絕（這是破壞性刪除端點，
    // 不能因環境變數漏設就 fail-open 變成公開可打）
    const secret = process.env.CRON_SECRET;
    if (!secret) {
      res.status(503).json({ error: "CRON_SECRET 未設定" });
      return;
    }
    if ((req.headers.authorization || "") !== `Bearer ${secret}`) {
      res.status(401).json({ error: "Unauthorized" });
      return;
    }

    try {
      const now = new Date().toISOString();

      // 1–3. 過期訊息:每批「撈 1000 則 → 刪檔 → 依 id 刪這批列」,直到沒有為止(KD-13 / P-13)。
      // 原程式:撈 1000 則(PostgREST 上限)只刪這些的檔,接著 DELETE … WHERE expires_at < now 刪「全部」過期列
      // → 超過 1000 則時其餘訊息的圖檔變成孤兒(chat-images 不在 imageCron 的掃描範圍)。
      // 1000 則以內結果與原程式相同:同一批訊息、同樣的檔、刪掉同樣的列;回應的 messagesDeleted = 總則數。
      let total = 0;
      let deletedFiles = 0;
      for (let round = 0; round < CHAT_CLEANUP_MAX_ROUNDS; round++) {
        const expired = await db.many<{ id: number; image_path: string | null }>(
          `SELECT id, image_path FROM chat_messages WHERE expires_at < $1 ORDER BY id LIMIT 1000`,
          [now],
        );
        if (expired.length === 0) break;
        total += expired.length;

        const paths = expired
          .map((m) => m.image_path)
          .filter((p): p is string => !!p);

        // 2. 刪檔案（最多每批 100 個 path）;失敗不阻擋 DB 刪除(= 原程式)
        for (let i = 0; i < paths.length; i += 100) {
          const batch = paths.slice(i, i + 100);
          try {
            await mediaStore.remove(IMAGE_BUCKETS.CHAT, batch);
            deletedFiles += batch.length;
          } catch (rmErr) {
            logger.warn("storage 清理部分失敗（不阻擋 DB 刪除）", {
              error: (rmErr as Error).message,
              batchSize: batch.length,
            });
          }
        }

        // 3. 刪 DB row(只刪這一批)
        await db.query(`DELETE FROM chat_messages WHERE id = ANY($1::int[])`, [expired.map((m) => m.id)]);
        if (expired.length < 1000) break;
      }

      // 4. 清過期通知（順便處理，省一條 cron 名額）
      let deletedNotifs = 0;
      try {
        const { rowCount } = await db.query(`DELETE FROM notifications WHERE expires_at < $1`, [now]);
        deletedNotifs = rowCount || 0;
      } catch (err) {
        logger.warn("notifications 清理失敗", {
          error: (err as Error)?.message,
        });
      }

      // 5. 清除無訊息且建立超過 7 天的對話
      let deletedEmptyConvs = 0;
      try {
        const sevenDaysAgo = new Date(
          Date.now() - 7 * 24 * 60 * 60 * 1000
        ).toISOString();

        // 取得超過 7 天的對話 ID
        const oldConvs = await db.many<{ id: string }>(
          `SELECT id FROM chat_conversations WHERE created_at < $1`,
          [sevenDaysAgo],
        );

        if (oldConvs && oldConvs.length > 0) {
          const oldIds = oldConvs.map((c) => c.id);

          // 找出其中有訊息的對話（僅選 distinct conversation_id）
          // DISTINCT、不加 LIMIT(KD-06):原本逐列撈、被 PostgREST 截在 1000 列 → 舊對話訊息多於 1000 則時,
          // 後面的對話會被誤判成「空對話」連訊息一起刪掉(FK CASCADE)。只用來建 Set,DISTINCT 結果相同。
          const convWithMsgs = await db.many<{ conversation_id: string }>(
            `SELECT DISTINCT conversation_id FROM chat_messages WHERE conversation_id = ANY($1::uuid[])`,
            [oldIds],
          );

          const hasMessages = new Set(
            (convWithMsgs || []).map((m) => m.conversation_id)
          );
          const emptyIds = oldIds.filter((id) => !hasMessages.has(id));

          if (emptyIds.length > 0) {
            // 先刪 participants（FK 約束）
            await db.query(`DELETE FROM chat_participants WHERE conversation_id = ANY($1::uuid[])`, [emptyIds]);

            // 再刪對話
            const { rowCount: convCount } = await db.query(
              `DELETE FROM chat_conversations WHERE id = ANY($1::uuid[])`,
              [emptyIds],
            );
            deletedEmptyConvs = convCount || emptyIds.length;
          }
        }
      } catch (err) {
        logger.warn("空對話清理失敗", { error: (err as Error)?.message });
      }

      // 6. 清除過期悄悄話（30天）
      let deletedWhispers = 0;
      try {
        const { rowCount: wCount } = await db.query(`DELETE FROM whispers WHERE expires_at < $1`, [now]);
        deletedWhispers = wCount || 0;
      } catch (err) {
        logger.warn("悄悄話清理失敗", { error: (err as Error)?.message });
      }

      logger.info("chat cleanup 完成", {
        messagesDeleted: total,
        filesDeleted: deletedFiles,
        notificationsDeleted: deletedNotifs,
        emptyConvsDeleted: deletedEmptyConvs,
        whispersDeleted: deletedWhispers,
      });

      res.json({
        ok: true,
        messagesDeleted: total,
        filesDeleted: deletedFiles,
        notificationsDeleted: deletedNotifs,
        emptyConvsDeleted: deletedEmptyConvs,
        whispersDeleted: deletedWhispers,
        timestamp: now,
      });
    } catch (err) {
      logger.error("chat cleanup 失敗", err as Error);
      res.status(500).json({ error: "cleanup failed" });
    }
  },
);

export default router;
