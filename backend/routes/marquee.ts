/**
 * @fileoverview 認證 / 成果 Marquee 路由
 *
 * 單一表 `marquee_items` 存兩種資料，用 `type` 欄區分：
 *   - 'cert' : 認證標章（icon + label + sub）
 *   - 'stat' : 成果數字（label = 數值, sub = 說明）
 *
 * 對應首頁元件 `CertificationMarquee.tsx`。
 */

import express, { Request, Response, Router } from "express";
import { db, patchSet } from "../db/index.js";
import { authenticateToken, requireAdmin } from "../middleware/auth.js";
import { dbErrorStatus, EmptyPatchError } from "../utils/httpStatus.js";

const router: Router = express.Router();

type MarqueeType = "cert" | "stat";
const isValidType = (t: unknown): t is MarqueeType =>
  t === "cert" || t === "stat";

/** PUT 可更新的欄位(patchSet 白名單) */
const MARQUEE_PATCH_COLS = ["type", "icon", "label", "sub", "sort_order", "is_active"] as const;

// =======================================================
// 公開 API — 給首頁讀取
// =======================================================

/**
 * 取得啟用的 marquee 項目（同時回傳 cert 與 stat，前端自行 filter）
 * @route GET /api/marquee
 */
router.get("/", async (_req: Request, res: Response): Promise<void> => {
  try {
    const rows = await db.many(
      `SELECT id, type, icon, label, sub, sort_order
         FROM marquee_items
        WHERE is_active = true
        ORDER BY type ASC, sort_order ASC`,
    );
    res.json(rows);
  } catch (err) {
    console.error("Get marquee items error:", err);
    res.status(dbErrorStatus(err)).json({ error: "取得 Marquee 項目失敗" });
  }
});

// =======================================================
// 管理員 API
// =======================================================

/**
 * 取得所有項目（含停用）
 * @route GET /api/marquee/admin
 */
router.get(
  "/admin",
  authenticateToken,
  requireAdmin,
  async (_req: Request, res: Response): Promise<void> => {
    try {
      const rows = await db.many(
        `SELECT * FROM marquee_items ORDER BY type ASC, sort_order ASC`,
      );
      res.json(rows);
    } catch (err) {
      console.error("Get all marquee items error:", err);
      res.status(dbErrorStatus(err)).json({ error: "取得 Marquee 項目失敗" });
    }
  },
);

/**
 * 新增項目
 * @route POST /api/marquee/admin
 */
router.post(
  "/admin",
  authenticateToken,
  requireAdmin,
  async (req: Request, res: Response): Promise<void> => {
    try {
      const { type, icon, label, sub, sortOrder } = req.body;

      if (!isValidType(type)) {
        res.status(400).json({ error: "type 必須是 'cert' 或 'stat'" });
        return;
      }
      if (!label || typeof label !== "string" || label.trim() === "") {
        res.status(400).json({ error: "label 為必填" });
        return;
      }

      const row = await db.one(
        `INSERT INTO marquee_items (type, icon, label, sub, sort_order, is_active)
         VALUES ($1, $2, $3, $4, $5, true)
         RETURNING *`,
        [type, icon || "", label.trim(), sub || "", sortOrder ?? 0],
      );
      res.json(row);
    } catch (err) {
      console.error("Create marquee item error:", err);
      res.status(dbErrorStatus(err)).json({ error: "新增 Marquee 項目失敗" });
    }
  },
);

/**
 * 更新項目
 * @route PUT /api/marquee/admin/:id
 */
router.put(
  "/admin/:id",
  authenticateToken,
  requireAdmin,
  async (req: Request, res: Response): Promise<void> => {
    try {
      const { id } = req.params;
      const { type, icon, label, sub, sortOrder, isActive } = req.body;

      if (type !== undefined && !isValidType(type)) {
        res.status(400).json({ error: "type 必須是 'cert' 或 'stat'" });
        return;
      }

      const updateData: Record<string, unknown> = {};
      if (type !== undefined) updateData.type = type;
      if (icon !== undefined) updateData.icon = icon;
      if (label !== undefined) updateData.label = label;
      if (sub !== undefined) updateData.sub = sub;
      if (sortOrder !== undefined) updateData.sort_order = sortOrder;
      if (isActive !== undefined) updateData.is_active = isActive;

      // 空 PATCH / 0 列 → 舊程式 single() 報 PGRST116 → 500;db.one 0 列同樣 throw → 500
      const set = patchSet(updateData, MARQUEE_PATCH_COLS, 2);
      if (!set) throw new EmptyPatchError("marquee 更新:沒有任何欄位");
      const row = await db.one(
        `UPDATE marquee_items SET ${set.sql} WHERE id = $1 RETURNING *`,
        [id, ...set.values],
      );
      res.json(row);
    } catch (err) {
      console.error("Update marquee item error:", err);
      res.status(dbErrorStatus(err)).json({ error: "更新 Marquee 項目失敗" });
    }
  },
);

/**
 * 刪除項目
 * @route DELETE /api/marquee/admin/:id
 */
router.delete(
  "/admin/:id",
  authenticateToken,
  requireAdmin,
  async (req: Request, res: Response): Promise<void> => {
    try {
      const { id } = req.params;
      await db.query(`DELETE FROM marquee_items WHERE id = $1`, [id]);
      res.json({ success: true });
    } catch (err) {
      console.error("Delete marquee item error:", err);
      res.status(dbErrorStatus(err)).json({ error: "刪除 Marquee 項目失敗" });
    }
  },
);

export default router;
