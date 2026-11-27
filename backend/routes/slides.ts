/**
 * @fileoverview 幻燈片管理路由
 * 處理學員見證幻燈片（testimonial_slides）與相片輪播（gallery_slides）的 CRUD 操作
 *
 * 圖片來源：Cloudinary（不限帳號）或本站上傳（content-images bucket）
 *   - 見證：`content-images/{id}/photo_*.webp`
 *   - 輪播：`content-images/gallery_{id}/photo_*.webp`
 * 兩者都是硬刪除，刪 row 時會一併清掉整個資料夾。
 */

import express, { Request, Response, Router } from "express";
import { db, patchSet, badInputAsNull } from "../db/index.js";
import { authenticateToken, requireAdmin } from "../middleware/auth.js";
import { logger } from "../utils/logger.js";
import { isAllowedImageUrl, imageUrlErrorMessage } from "../utils/imageUrl.js";
import {
  deleteEntityImages,
  finalizeImageUrl,
  replaceCleanup,
} from "../utils/imageStorage.js";
import { dbErrorStatus, EmptyPatchError } from "../utils/httpStatus.js";

const router: Router = express.Router();

/** patchSet 白名單 */
const TESTIMONIAL_CONFIG_PATCH_COLS = ["interval_ms", "is_published", "card_layout"] as const;
const TESTIMONIAL_PATCH_COLS = ["name", "achievement", "quote", "sort_order", "is_active", "image_url"] as const;
const GALLERY_PATCH_COLS = ["caption", "sort_order", "is_active", "image_url"] as const;

/** image_url 是 NOT NULL 欄位 — 新增時必須有值且合法 */
const isValidSlideImage = (url: unknown): boolean =>
  typeof url === "string" && url.trim() !== "" && isAllowedImageUrl(url);

// =======================================================
// 公開 API
// =======================================================

/**
 * 取得啟用的學員見證幻燈片
 * @route GET /api/slides/testimonials
 */
router.get("/testimonials", async (_req: Request, res: Response): Promise<void> => {
  try {
    const data = await db.many(
      `SELECT id, image_url, name, achievement, quote, sort_order
         FROM testimonial_slides
        WHERE is_active = true
        ORDER BY sort_order ASC`,
    );
    res.json(data);
  } catch (err) {
    console.error("Get testimonial slides error:", err);
    res.status(dbErrorStatus(err)).json({ error: "取得學員見證失敗" });
  }
});

/**
 * 取得學員見證幻燈片設定（interval_ms、is_published）
 * @route GET /api/slides/testimonials/config
 */
router.get("/testimonials/config", async (_req: Request, res: Response): Promise<void> => {
  try {
    // 0 列 → 舊 single() 報錯 → 500;db.one 同樣 throw
    const data = await db.one(`SELECT interval_ms, is_published, card_layout FROM testimonial_config WHERE id = 1`);
    res.json(data || { interval_ms: 4000, is_published: true, card_layout: "portrait" });
  } catch (err) {
    console.error("Get testimonial config error:", err);
    res.status(dbErrorStatus(err)).json({ error: "取得幻燈片設定失敗" });
  }
});

/**
 * 取得啟用的相片輪播幻燈片
 * @route GET /api/slides/gallery
 */
router.get("/gallery", async (_req: Request, res: Response): Promise<void> => {
  try {
    const data = await db.many(
      `SELECT id, image_url, caption, sort_order
         FROM gallery_slides
        WHERE is_active = true
        ORDER BY sort_order ASC`,
    );
    res.json(data);
  } catch (err) {
    console.error("Get gallery slides error:", err);
    res.status(dbErrorStatus(err)).json({ error: "取得相片輪播失敗" });
  }
});

/**
 * 取得相片輪播設定（is_published）
 * @route GET /api/slides/gallery/config
 */
router.get("/gallery/config", async (_req: Request, res: Response): Promise<void> => {
  try {
    const data = await db.one(`SELECT is_published FROM gallery_config WHERE id = 1`);
    res.json(data || { is_published: true });
  } catch (err) {
    console.error("Get gallery config error:", err);
    res.status(dbErrorStatus(err)).json({ error: "取得相片輪播設定失敗" });
  }
});

// =======================================================
// 管理員 API — 學員見證幻燈片
// =======================================================

/**
 * 取得所有學員見證幻燈片（含停用的）
 * @route GET /api/slides/admin/testimonials
 */
router.get(
  "/admin/testimonials",
  authenticateToken,
  requireAdmin,
  async (_req: Request, res: Response): Promise<void> => {
    try {
      const data = await db.many(`SELECT * FROM testimonial_slides ORDER BY sort_order ASC`);
      res.json(data);
    } catch (err) {
      console.error("Get all testimonial slides error:", err);
      res.status(dbErrorStatus(err)).json({ error: "取得學員見證失敗" });
    }
  },
);

/**
 * 新增學員見證幻燈片
 * @route POST /api/slides/admin/testimonials
 */
router.post(
  "/admin/testimonials",
  authenticateToken,
  requireAdmin,
  async (req: Request, res: Response): Promise<void> => {
    try {
      const { imageUrl, name, achievement, quote, sortOrder } = req.body;

      if (!isValidSlideImage(imageUrl)) {
        res.status(400).json({ error: imageUrlErrorMessage("見證照片") });
        return;
      }

      const data = await db.one<Record<string, unknown> & { id: number; image_url: string }>(
        `INSERT INTO testimonial_slides (image_url, name, achievement, quote, sort_order, is_active)
         VALUES ($1, $2, $3, $4, $5, true)
         RETURNING *`,
        [imageUrl, name || "", achievement || "", quote || "", sortOrder ?? 0],
      );

      // 拿到 id 後把暫存圖搬到 `{id}/`
      if (data?.id) {
        try {
          const finalUrl = await finalizeImageUrl({
            entity: "testimonial",
            entityKey: data.id,
            url: data.image_url as string,
            kind: "photo",
          });
          if (finalUrl !== data.image_url) {
            try {
              await db.query(`UPDATE testimonial_slides SET image_url = $2 WHERE id = $1`, [data.id, finalUrl ?? null]);
            } catch {
              // 原程式不看這個 update 的 error,照樣回搬好的網址
            }
            data.image_url = finalUrl as string;
          }
        } catch (imgErr) {
          logger.error("見證照片 finalize 失敗", imgErr as Error, { id: data.id });
        }
      }

      res.json(data);
    } catch (err) {
      console.error("Create testimonial slide error:", err);
      res.status(dbErrorStatus(err)).json({ error: "新增學員見證失敗" });
    }
  },
);

/**
 * 取得學員見證設定（管理員）— 必須在 /:id 路由之前定義，否則 "config" 會被當成 ID
 * @route GET /api/slides/admin/testimonials/config
 */
router.get(
  "/admin/testimonials/config",
  authenticateToken,
  requireAdmin,
  async (_req: Request, res: Response): Promise<void> => {
    try {
      const data = await db.one(`SELECT * FROM testimonial_config WHERE id = 1`);
      res.json(data || { id: 1, interval_ms: 4000, is_published: true, card_layout: "portrait" });
    } catch (err) {
      console.error("Get testimonial config (admin) error:", err);
      res.status(dbErrorStatus(err)).json({ error: "取得幻燈片設定失敗" });
    }
  },
);

/**
 * 更新學員見證設定（interval_ms、is_published、card_layout）— 必須在 /:id 之前
 * @route PUT /api/slides/admin/testimonials/config
 */
router.put(
  "/admin/testimonials/config",
  authenticateToken,
  requireAdmin,
  async (req: Request, res: Response): Promise<void> => {
    try {
      const { intervalMs, isPublished, cardLayout } = req.body;

      const updateData: Record<string, unknown> = {};
      if (intervalMs !== undefined) {
        const ms = Number(intervalMs);
        if (isNaN(ms) || ms < 1000 || ms > 30000) {
          res.status(400).json({ error: "輪播間隔需在 1000～30000 毫秒之間" });
          return;
        }
        updateData.interval_ms = ms;
      }
      if (isPublished !== undefined) updateData.is_published = isPublished;
      if (cardLayout !== undefined) {
        if (!["portrait", "landscape", "quote-grid"].includes(cardLayout)) {
          res
            .status(400)
            .json({ error: "card_layout 只允許 portrait、landscape 或 quote-grid" });
          return;
        }
        updateData.card_layout = cardLayout;
      }

      // 空 PATCH → 舊程式 single() 報 PGRST116 → 500;這裡同樣 throw → 500
      const set = patchSet(updateData, TESTIMONIAL_CONFIG_PATCH_COLS, 1);
      if (!set) throw new EmptyPatchError("testimonial_config 更新:沒有任何欄位");
      const data = await db.one(`UPDATE testimonial_config SET ${set.sql} WHERE id = 1 RETURNING *`, set.values);
      res.json(data);
    } catch (err) {
      console.error("Update testimonial config error:", err);
      res.status(dbErrorStatus(err)).json({ error: "更新幻燈片設定失敗" });
    }
  },
);

/**
 * 更新學員見證幻燈片
 * @route PUT /api/slides/admin/testimonials/:id
 */
router.put(
  "/admin/testimonials/:id",
  authenticateToken,
  requireAdmin,
  async (req: Request, res: Response): Promise<void> => {
    try {
      const { id } = req.params;
      const { imageUrl, name, achievement, quote, sortOrder, isActive } = req.body;

      if (imageUrl !== undefined && !isValidSlideImage(imageUrl)) {
        res.status(400).json({ error: imageUrlErrorMessage("見證照片") });
        return;
      }

      const updateData: Record<string, unknown> = {};
      if (name !== undefined)       updateData.name        = name;
      if (achievement !== undefined) updateData.achievement = achievement;
      if (quote !== undefined)      updateData.quote       = quote;
      if (sortOrder !== undefined)  updateData.sort_order  = sortOrder;
      if (isActive !== undefined)   updateData.is_active   = isActive;

      let previousImage: string | null = null;
      if (imageUrl !== undefined) {
        // 原程式不看 error(查不到 / id 格式錯 → prev = null)
        const prev = await badInputAsNull(
          db.maybeOne<{ image_url: string }>(`SELECT image_url FROM testimonial_slides WHERE id = $1`, [id]),
        );
        previousImage = prev?.image_url ?? null;

        updateData.image_url = await finalizeImageUrl({
          entity: "testimonial",
          entityKey: String(id),
          url: imageUrl,
          kind: "photo",
        });
      }

      // 空 PATCH / 0 列 → 舊程式 single() 報 PGRST116 → 500;db.one 0 列同樣 throw → 500
      const set = patchSet(updateData, TESTIMONIAL_PATCH_COLS, 2);
      if (!set) throw new EmptyPatchError("testimonial_slides 更新:沒有任何欄位");
      const data = await db.one(`UPDATE testimonial_slides SET ${set.sql} WHERE id = $1 RETURNING *`, [id, ...set.values]);

      if (imageUrl !== undefined) {
        await replaceCleanup(previousImage, updateData.image_url);
      }

      res.json(data);
    } catch (err) {
      console.error("Update testimonial slide error:", err);
      res.status(dbErrorStatus(err)).json({ error: "更新學員見證失敗" });
    }
  },
);

/**
 * 刪除學員見證幻燈片
 * @route DELETE /api/slides/admin/testimonials/:id
 */
router.delete(
  "/admin/testimonials/:id",
  authenticateToken,
  requireAdmin,
  async (req: Request, res: Response): Promise<void> => {
    try {
      const { id } = req.params;
      await db.query(`DELETE FROM testimonial_slides WHERE id = $1`, [id]);

      // 硬刪除 → 連整個 `content-images/{id}/` 資料夾一起清掉
      await deleteEntityImages("testimonial", String(id));

      res.json({ success: true });
    } catch (err) {
      console.error("Delete testimonial slide error:", err);
      res.status(dbErrorStatus(err)).json({ error: "刪除學員見證失敗" });
    }
  },
);

// =======================================================
// 管理員 API — 相片輪播
// =======================================================

/**
 * 取得所有相片輪播幻燈片（含停用的）
 * @route GET /api/slides/admin/gallery
 */
router.get(
  "/admin/gallery",
  authenticateToken,
  requireAdmin,
  async (_req: Request, res: Response): Promise<void> => {
    try {
      const data = await db.many(`SELECT * FROM gallery_slides ORDER BY sort_order ASC`);
      res.json(data);
    } catch (err) {
      console.error("Get all gallery slides error:", err);
      res.status(dbErrorStatus(err)).json({ error: "取得相片輪播失敗" });
    }
  },
);

/**
 * 新增相片輪播幻燈片
 * @route POST /api/slides/admin/gallery
 */
router.post(
  "/admin/gallery",
  authenticateToken,
  requireAdmin,
  async (req: Request, res: Response): Promise<void> => {
    try {
      const { imageUrl, caption, sortOrder } = req.body;

      if (!isValidSlideImage(imageUrl)) {
        res.status(400).json({ error: imageUrlErrorMessage("輪播相片") });
        return;
      }

      const data = await db.one<Record<string, unknown> & { id: number; image_url: string }>(
        `INSERT INTO gallery_slides (image_url, caption, sort_order, is_active)
         VALUES ($1, $2, $3, true)
         RETURNING *`,
        [imageUrl, caption || "", sortOrder ?? 0],
      );

      // 拿到 id 後把暫存圖搬到 `gallery_{id}/`
      if (data?.id) {
        try {
          const finalUrl = await finalizeImageUrl({
            entity: "gallery",
            entityKey: data.id,
            url: data.image_url as string,
            kind: "photo",
          });
          if (finalUrl !== data.image_url) {
            try {
              await db.query(`UPDATE gallery_slides SET image_url = $2 WHERE id = $1`, [data.id, finalUrl ?? null]);
            } catch {
              // 原程式不看這個 update 的 error,照樣回搬好的網址
            }
            data.image_url = finalUrl as string;
          }
        } catch (imgErr) {
          logger.error("輪播相片 finalize 失敗", imgErr as Error, { id: data.id });
        }
      }

      res.json(data);
    } catch (err) {
      console.error("Create gallery slide error:", err);
      res.status(dbErrorStatus(err)).json({ error: "新增相片失敗" });
    }
  },
);

/**
 * 取得相片輪播設定（管理員）— 必須在 /:id 路由之前定義
 * @route GET /api/slides/admin/gallery/config
 */
router.get(
  "/admin/gallery/config",
  authenticateToken,
  requireAdmin,
  async (_req: Request, res: Response): Promise<void> => {
    try {
      const data = await db.one(`SELECT * FROM gallery_config WHERE id = 1`);
      res.json(data || { id: 1, is_published: true });
    } catch (err) {
      console.error("Get gallery config (admin) error:", err);
      res.status(dbErrorStatus(err)).json({ error: "取得相片輪播設定失敗" });
    }
  },
);

/**
 * 更新相片輪播設定（is_published）— 必須在 /:id 之前
 * @route PUT /api/slides/admin/gallery/config
 */
router.put(
  "/admin/gallery/config",
  authenticateToken,
  requireAdmin,
  async (req: Request, res: Response): Promise<void> => {
    try {
      const { isPublished } = req.body;

      // isPublished 沒給 → 原本 supabase-js 丟掉該鍵 = 空 PATCH → single() PGRST116 → 500
      const set = patchSet({ is_published: isPublished }, ["is_published"], 1);
      if (!set) throw new EmptyPatchError("gallery_config 更新:沒有任何欄位");
      const data = await db.one(`UPDATE gallery_config SET ${set.sql} WHERE id = 1 RETURNING *`, set.values);
      res.json(data);
    } catch (err) {
      console.error("Update gallery config error:", err);
      res.status(dbErrorStatus(err)).json({ error: "更新相片輪播設定失敗" });
    }
  },
);

/**
 * 更新相片輪播幻燈片
 * @route PUT /api/slides/admin/gallery/:id
 */
router.put(
  "/admin/gallery/:id",
  authenticateToken,
  requireAdmin,
  async (req: Request, res: Response): Promise<void> => {
    try {
      const { id } = req.params;
      const { imageUrl, caption, sortOrder, isActive } = req.body;

      if (imageUrl !== undefined && !isValidSlideImage(imageUrl)) {
        res.status(400).json({ error: imageUrlErrorMessage("輪播相片") });
        return;
      }

      const updateData: Record<string, unknown> = {};
      if (caption !== undefined)   updateData.caption    = caption;
      if (sortOrder !== undefined) updateData.sort_order = sortOrder;
      if (isActive !== undefined)  updateData.is_active  = isActive;

      let previousImage: string | null = null;
      if (imageUrl !== undefined) {
        // 原程式不看 error(查不到 / id 格式錯 → prev = null)
        const prev = await badInputAsNull(
          db.maybeOne<{ image_url: string }>(`SELECT image_url FROM gallery_slides WHERE id = $1`, [id]),
        );
        previousImage = prev?.image_url ?? null;

        updateData.image_url = await finalizeImageUrl({
          entity: "gallery",
          entityKey: String(id),
          url: imageUrl,
          kind: "photo",
        });
      }

      // 空 PATCH / 0 列 → 舊程式 single() 報 PGRST116 → 500;db.one 0 列同樣 throw → 500
      const set = patchSet(updateData, GALLERY_PATCH_COLS, 2);
      if (!set) throw new EmptyPatchError("gallery_slides 更新:沒有任何欄位");
      const data = await db.one(`UPDATE gallery_slides SET ${set.sql} WHERE id = $1 RETURNING *`, [id, ...set.values]);

      if (imageUrl !== undefined) {
        await replaceCleanup(previousImage, updateData.image_url);
      }

      res.json(data);
    } catch (err) {
      console.error("Update gallery slide error:", err);
      res.status(dbErrorStatus(err)).json({ error: "更新相片失敗" });
    }
  },
);

/**
 * 刪除相片輪播幻燈片
 * @route DELETE /api/slides/admin/gallery/:id
 */
router.delete(
  "/admin/gallery/:id",
  authenticateToken,
  requireAdmin,
  async (req: Request, res: Response): Promise<void> => {
    try {
      const { id } = req.params;
      await db.query(`DELETE FROM gallery_slides WHERE id = $1`, [id]);

      // 硬刪除 → 連整個 `content-images/gallery_{id}/` 資料夾一起清掉
      await deleteEntityImages("gallery", String(id));

      res.json({ success: true });
    } catch (err) {
      console.error("Delete gallery slide error:", err);
      res.status(dbErrorStatus(err)).json({ error: "刪除相片失敗" });
    }
  },
);

export default router;
