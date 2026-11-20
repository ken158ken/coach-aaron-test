/**
 * @fileoverview 網站內容管理路由
 * 處理 site_content 與 site_popups 的 CRUD 操作
 */

import express, { Request, Response, Router } from "express";
import { db, patchSet, badInputAsNull } from "../db/index.js";
import { authenticateToken, requireAdmin } from "../middleware/auth.js";
import { isAllowedImageUrl, imageUrlErrorMessage } from "../utils/imageUrl.js";
import {
  deleteEntityImages,
  finalizeHtmlImages,
  finalizeImageUrl,
  replaceCleanup,
} from "../utils/imageStorage.js";

const router: Router = express.Router();

/** PUT /admin/:id 可更新的欄位(patchSet 白名單) */
const SITE_CONTENT_PATCH_COLS = ["content_value", "content_value_en", "content_name", "content_type", "is_active"] as const;
/** PUT /admin/popups/:id 可更新的欄位(patchSet 白名單) */
const SITE_POPUP_PATCH_COLS = ["popup_title", "popup_content", "show_once", "start_date", "end_date", "is_active"] as const;

// ===== 公開 API =====

/**
 * 取得所有啟用的網站內容
 * @route GET /api/content
 */
router.get("/", async (_req: Request, res: Response): Promise<void> => {
  try {
    const data = await db.many<{
      content_key: string;
      content_name: string;
      content_value: string;
      content_value_en: string | null;
      content_type: string;
    }>(
      `SELECT content_key, content_name, content_value, content_value_en, content_type
         FROM site_content
        WHERE is_active = true
        ORDER BY sort_order ASC`,
    );

    // 轉為 key-value 格式方便前端使用；有英文值時同步以 `{key}_en` 提供
    const contentMap: Record<string, string> = {};
    for (const item of data || []) {
      contentMap[item.content_key] = item.content_value;
      if (item.content_value_en) {
        contentMap[`${item.content_key}_en`] = item.content_value_en;
      }
    }

    res.json(contentMap);
  } catch (err) {
    console.error("Get site content error:", err);
    res.status(500).json({ error: "取得網站內容失敗" });
  }
});

/**
 * 取得目前啟用的彈窗
 * @route GET /api/content/popup/active
 */
router.get(
  "/popup/active",
  async (_req: Request, res: Response): Promise<void> => {
    try {
      const now = new Date().toISOString();

      const data = await db.maybeOne(
        `SELECT popup_id, popup_title, popup_content, popup_title_en, popup_content_en, show_once
           FROM site_popups
          WHERE is_active = true
            AND (start_date IS NULL OR start_date <= $1::timestamptz)
            AND (end_date IS NULL OR end_date >= $1::timestamptz)
          ORDER BY created_at DESC
          LIMIT 1`,
        [now],
      );

      res.json(data || null);
    } catch (err) {
      console.error("Get active popup error:", err);
      res.status(500).json({ error: "取得彈窗失敗" });
    }
  },
);

// ===== 管理員 API =====

/**
 * 取得所有網站內容（管理員）
 * @route GET /api/content/admin/all
 */
router.get(
  "/admin/all",
  authenticateToken,
  requireAdmin,
  async (_req: Request, res: Response): Promise<void> => {
    try {
      const data = await db.many(`SELECT * FROM site_content ORDER BY sort_order ASC`);
      res.json(data);
    } catch (err) {
      console.error("Get all site content error:", err);
      res.status(500).json({ error: "取得網站內容失敗" });
    }
  },
);

/**
 * 更新網站內容（管理員）
 * @route PUT /api/content/admin/:id
 */
router.put(
  "/admin/:id",
  authenticateToken,
  requireAdmin,
  async (req: Request, res: Response): Promise<void> => {
    try {
      const { id } = req.params;
      const { contentValue, contentValueEn, contentName, contentType, isActive } = req.body;

      // 取得現況：判斷 content_type、拿 content_key 組 storage 路徑、留舊值刪檔
      // 原程式不看 error(查不到 / id 格式錯 → existing = null,照常往下走)
      const existing = await badInputAsNull(
        db.maybeOne<{ content_type: string; content_key: string; content_value: string }>(
          `SELECT content_type, content_key, content_value FROM site_content WHERE content_id = $1`,
          [id],
        ),
      );

      // 決策 content_type 後再驗 value：若本次一併改 type，以新的 type 為準
      const effectiveType =
        contentType !== undefined ? contentType : existing?.content_type;

      const isImageUpdate =
        effectiveType === "image" && contentValue !== undefined;

      if (isImageUpdate && !isAllowedImageUrl(contentValue)) {
        res.status(400).json({ error: imageUrlErrorMessage("網站內容圖片") });
        return;
      }

      const updateData: Record<string, unknown> = {};
      if (contentValue !== undefined) updateData.content_value = contentValue;
      if (contentValueEn !== undefined) updateData.content_value_en = contentValueEn;
      if (contentName !== undefined) updateData.content_name = contentName;
      if (contentType !== undefined) updateData.content_type = contentType;
      if (isActive !== undefined) updateData.is_active = isActive;

      // image 型內容：暫存檔搬到 `content-images/site_{content_key}/`
      if (isImageUpdate && existing?.content_key) {
        updateData.content_value = await finalizeImageUrl({
          entity: "site-content",
          entityKey: existing.content_key,
          url: contentValue,
          kind: "image",
        });
      }

      // 空 PATCH / 0 列 → 舊程式 single() 報 PGRST116 → 500;db.one 0 列同樣 throw → 500
      const set = patchSet(updateData, SITE_CONTENT_PATCH_COLS, 2);
      if (!set) throw new Error("site_content 更新:沒有任何欄位");
      const data = await db.one(
        `UPDATE site_content SET ${set.sql} WHERE content_id = $1 RETURNING *`,
        [id, ...set.values],
      );

      if (isImageUpdate) {
        await replaceCleanup(existing?.content_value, updateData.content_value);
      }

      res.json(data);
    } catch (err) {
      console.error("Update site content error:", err);
      res.status(500).json({ error: "更新網站內容失敗" });
    }
  },
);

/**
 * 新增網站內容（管理員）
 * @route POST /api/content/admin
 */
router.post(
  "/admin",
  authenticateToken,
  requireAdmin,
  async (req: Request, res: Response): Promise<void> => {
    try {
      const { contentKey, contentName, contentValue, contentValueEn, contentType, sortOrder } =
        req.body;

      if (contentType === "image" && !isAllowedImageUrl(contentValue)) {
        res.status(400).json({ error: imageUrlErrorMessage("網站內容圖片") });
        return;
      }

      // content_key 由前端提供（不像其他實體要等 DB 給 id），可先 finalize 再 insert
      let finalValue = contentValue;
      if (contentType === "image" && contentValue && contentKey) {
        finalValue = await finalizeImageUrl({
          entity: "site-content",
          entityKey: contentKey,
          url: contentValue,
          kind: "image",
        });
      }

      // content_key / content_name 沒給 → 原本 supabase-js 丟掉該鍵 → NOT NULL 無預設值 → 23502 → 500;傳 null 結果相同
      const data = await db.one(
        `INSERT INTO site_content (content_key, content_name, content_value, content_value_en, content_type, sort_order, is_active)
         VALUES ($1, $2, $3, $4, $5, $6, true)
         RETURNING *`,
        [contentKey ?? null, contentName ?? null, finalValue || "", contentValueEn || null, contentType || "text", sortOrder || 0],
      );
      res.json(data);
    } catch (err) {
      console.error("Create site content error:", err);
      res.status(500).json({ error: "新增網站內容失敗" });
    }
  },
);

/**
 * 刪除網站內容（管理員）
 * @route DELETE /api/content/admin/:id
 */
router.delete(
  "/admin/:id",
  authenticateToken,
  requireAdmin,
  async (req: Request, res: Response): Promise<void> => {
    try {
      const { id } = req.params;

      // 先拿 content_key（刪掉就查不到了）
      // 原程式不看 error(查不到 / id 格式錯 → existing = null)
      const existing = await badInputAsNull(
        db.maybeOne<{ content_key: string }>(`SELECT content_key FROM site_content WHERE content_id = $1`, [id]),
      );

      await db.query(`DELETE FROM site_content WHERE content_id = $1`, [id]);

      // 硬刪除 → 清掉 `content-images/site_{content_key}/`
      if (existing?.content_key) {
        await deleteEntityImages("site-content", existing.content_key);
      }

      res.json({ success: true });
    } catch (err) {
      console.error("Delete site content error:", err);
      res.status(500).json({ error: "刪除網站內容失敗" });
    }
  },
);

// ===== 彈窗管理 =====

/**
 * 取得所有彈窗（管理員）
 * @route GET /api/content/admin/popups
 */
router.get(
  "/admin/popups",
  authenticateToken,
  requireAdmin,
  async (_req: Request, res: Response): Promise<void> => {
    try {
      const data = await db.many(`SELECT * FROM site_popups ORDER BY created_at DESC`);
      res.json(data);
    } catch (err) {
      console.error("Get all popups error:", err);
      res.status(500).json({ error: "取得彈窗失敗" });
    }
  },
);

/**
 * 新增彈窗（管理員）
 * @route POST /api/content/admin/popups
 */
router.post(
  "/admin/popups",
  authenticateToken,
  requireAdmin,
  async (req: Request, res: Response): Promise<void> => {
    try {
      const { popupTitle, popupContent, showOnce, startDate, endDate } =
        req.body;

      const data = await db.one<Record<string, unknown> & { popup_id: number; popup_content: string | null | undefined }>(
        `INSERT INTO site_popups (popup_title, popup_content, is_active, show_once, start_date, end_date)
         VALUES ($1, $2, false, $3, $4, $5)
         RETURNING *`,
        [popupTitle || "", popupContent || "", showOnce !== undefined ? showOnce : true, startDate || null, endDate || null],
      );

      // 內文 HTML 若含 temp 暫存圖，搬到 `site_popup_{id}/` 正式路徑
      try {
        const html = await finalizeHtmlImages({
          entity: "site-content",
          entityKey: `popup_${data.popup_id}`,
          html: data.popup_content as string | null,
        });
        if (html !== data.popup_content) {
          try {
            await db.query(`UPDATE site_popups SET popup_content = $2 WHERE popup_id = $1`, [data.popup_id, html ?? null]);
          } catch {
            // 原程式不看這個 update 的 error,照樣把新內文回給前端
          }
          data.popup_content = html;
        }
      } catch (imgErr) {
        console.error("Popup 圖片 finalize 失敗:", imgErr);
      }

      res.json(data);
    } catch (err) {
      console.error("Create popup error:", err);
      res.status(500).json({ error: "新增彈窗失敗" });
    }
  },
);

/**
 * 更新彈窗（管理員）
 * @route PUT /api/content/admin/popups/:id
 */
router.put(
  "/admin/popups/:id",
  authenticateToken,
  requireAdmin,
  async (req: Request, res: Response): Promise<void> => {
    try {
      const { id } = req.params;
      const {
        popupTitle,
        popupContent,
        isActive,
        showOnce,
        startDate,
        endDate,
      } = req.body;

      const updateData: Record<string, unknown> = {};
      if (popupTitle !== undefined) updateData.popup_title = popupTitle;
      if (popupContent !== undefined) {
        // 內文 HTML 若含 temp 暫存圖，搬到 `site_popup_{id}/` 正式路徑
        updateData.popup_content = await finalizeHtmlImages({
          entity: "site-content",
          entityKey: `popup_${id}`,
          html: popupContent as string | null,
        });
      }
      if (showOnce !== undefined) updateData.show_once = showOnce;
      if (startDate !== undefined) updateData.start_date = startDate;
      if (endDate !== undefined) updateData.end_date = endDate;

      // 若啟用此彈窗，先停用其他所有彈窗
      if (isActive === true) {
        await db.query(`UPDATE site_popups SET is_active = false WHERE popup_id <> $1`, [id]);
        updateData.is_active = true;
      } else if (isActive === false) {
        updateData.is_active = false;
      }

      // 空 PATCH / 0 列 → 舊程式 single() 報 PGRST116 → 500;db.one 0 列同樣 throw → 500
      const set = patchSet(updateData, SITE_POPUP_PATCH_COLS, 2);
      if (!set) throw new Error("site_popups 更新:沒有任何欄位");
      const data = await db.one(
        `UPDATE site_popups SET ${set.sql} WHERE popup_id = $1 RETURNING *`,
        [id, ...set.values],
      );
      res.json(data);
    } catch (err) {
      console.error("Update popup error:", err);
      res.status(500).json({ error: "更新彈窗失敗" });
    }
  },
);

/**
 * 刪除彈窗（管理員）
 * @route DELETE /api/content/admin/popups/:id
 */
router.delete(
  "/admin/popups/:id",
  authenticateToken,
  requireAdmin,
  async (req: Request, res: Response): Promise<void> => {
    try {
      const { id } = req.params;

      await db.query(`DELETE FROM site_popups WHERE popup_id = $1`, [id]);

      // 硬刪除成功後連帶清掉 `site_popup_{id}/` 的內文圖片
      try {
        await deleteEntityImages("site-content", `popup_${id}`);
      } catch (imgErr) {
        console.error("Popup 圖片清理失敗:", imgErr);
      }

      res.json({ success: true });
    } catch (err) {
      console.error("Delete popup error:", err);
      res.status(500).json({ error: "刪除彈窗失敗" });
    }
  },
);

export default router;
