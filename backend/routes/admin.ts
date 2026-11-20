/**
 * @fileoverview 管理員後台路由
 * 處理使用者管理、白名單管理、訂單管理及統計數據
 */

import express, { Request, Response, Router } from "express";
import { db, badInputAsNull, isUniqueViolation, likePattern, patchSet, rangeToLimit } from "../db/index.js";
import { authenticateToken, requireAdmin } from "../middleware/auth.js";
import { UpdateUserData, UpdateWhitelistData } from "../types/database.js";
import { sanitizeSearchQuery } from "../utils/sanitizer.js";

const router: Router = express.Router();

// ===== SQL(具名常數;值一律 $n 參數)=====

/** 會員列表的欄位(GET /users 與它的 count 共用同一組 WHERE) */
const USERS_LIST_WHERE = `deleted_at IS NULL
  AND ($1::text IS NULL OR email ILIKE $1 OR username ILIKE $1 OR display_name ILIKE $1)`;

/**
 * 訂單列表(admin.ts 原 L326 的嵌入):
 *   *, users:user_id (display_name, email), order_items ( *, courses:course_id (course_title) )
 * 嵌入用 to_jsonb / jsonb_agg —— PostgREST 14 的嵌入就是 jsonb(鍵依 jsonb 規則排序),形狀與鍵順序因此相同;
 * 一對多沒資料 → '[]'(coalesce);多對一沒資料 → null。order_items 原本沒有 order → 不加 ORDER BY(對照測試列為無序)。
 */
const ORDERS_LIST_SQL = `
  SELECT o.*,
         (SELECT to_jsonb(u) FROM (
            SELECT users.display_name, users.email FROM users WHERE users.user_id = o.user_id
          ) u) AS users,
         coalesce((SELECT jsonb_agg(i) FROM (
            SELECT oi.*,
                   (SELECT to_jsonb(c) FROM (
                      SELECT courses.course_title FROM courses WHERE courses.course_id = oi.course_id
                    ) c) AS courses
              FROM order_items oi
             WHERE oi.order_id = o.order_id
          ) i), '[]'::jsonb) AS order_items
    FROM orders o
   WHERE ($1::text IS NULL OR o.status = $1)
   ORDER BY o.created_at DESC
   LIMIT $2 OFFSET $3`;
const ORDERS_COUNT_SQL = `SELECT count(*) FROM orders o WHERE ($1::text IS NULL OR o.status = $1)`;

/** PUT 可更新的欄位(patchSet 白名單) */
const USER_PATCH_COLS = ["is_active", "display_name"] as const;
const WHITELIST_PATCH_COLS = ["email", "phone_number", "note", "display_name", "is_active"] as const;
const ORDER_PATCH_COLS = ["status", "paid_at", "cancelled_at", "notes"] as const;

// 所有管理員路由都需要驗證
router.use(authenticateToken);
router.use(requireAdmin);

// ===== 使用者管理 =====

/**
 * 取得所有使用者（分頁及搜尋）
 * @route GET /api/admin/users
 */
router.get("/users", async (req: Request, res: Response): Promise<void> => {
  try {
    const { page = 1, limit = 20, search = "" } = req.query;
    const offset = (Number(page) - 1) * Number(limit);

    const { limit: take, offset: skip } = rangeToLimit(offset, offset + Number(limit) - 1);

    // 原本 .or("email.ilike.%s%,…"):改成參數化 ILIKE(sanitizeSearchQuery 已移除 % _;刻意差異 KD-02:`*` 不再是萬用字元)
    const safeSearch = sanitizeSearchQuery(search);
    const pattern = safeSearch ? likePattern(safeSearch) : null;

    const [data, count] = await Promise.all([
      db.many<{ email: string; [key: string]: unknown }>(
        `SELECT user_id, username, email, display_name, avatar_url, avatar_base64, phone_number,
                is_active, email_verified, last_login_at, created_at
           FROM users
          WHERE ${USERS_LIST_WHERE}
          ORDER BY created_at DESC
          LIMIT $2 OFFSET $3`,
        [pattern, take, skip],
      ),
      db.count(`SELECT count(*) FROM users WHERE ${USERS_LIST_WHERE}`, [pattern]),
    ]);

    // 取得管理員白名單
    const adminList = await db.many<{ email: string }>(
      `SELECT email FROM admin_whitelist WHERE is_active = true`,
    );

    const adminEmails = new Set(
      adminList?.map((a: { email: string }) => a.email) || [],
    );

    const usersWithAdmin = data.map(
      (user: { email: string; [key: string]: unknown }) => ({
        ...user,
        isAdmin: adminEmails.has(user.email),
      }),
    );

    res.json({
      users: usersWithAdmin,
      total: count,
      page: parseInt(page as string),
      totalPages: Math.ceil((count || 0) / Number(limit)),
    });
  } catch (err) {
    console.error("Get users error:", err);
    res.status(500).json({ error: "取得使用者失敗" });
  }
});

/**
 * 更新使用者資訊
 * @route PUT /api/admin/users/:id
 */
router.put("/users/:id", async (req: Request, res: Response): Promise<void> => {
  try {
    const { id } = req.params;
    const { isActive, displayName } = req.body;

    const updateData: UpdateUserData = {};
    if (isActive !== undefined) updateData.is_active = isActive;
    if (displayName !== undefined) updateData.display_name = displayName;

    // 空 PATCH 或 0 列 → 舊程式 single() 報 PGRST116 → 500;這裡同樣走到 catch → 500
    const set = patchSet({ ...updateData }, USER_PATCH_COLS, 2);
    if (!set) throw new Error("更新使用者:沒有任何欄位");
    const data = await db.one(
      `UPDATE users SET ${set.sql} WHERE user_id = $1 RETURNING *`,
      [id, ...set.values],
    );
    res.json(data);
  } catch (err) {
    console.error("Update user error:", err);
    res.status(500).json({ error: "更新使用者失敗" });
  }
});

/**
 * 刪除使用者（軟刪除）
 * @route DELETE /api/admin/users/:id
 */
router.delete(
  "/users/:id",
  async (req: Request, res: Response): Promise<void> => {
    try {
      const { id } = req.params;

      await db.query(
        `UPDATE users SET deleted_at = $2, is_active = false WHERE user_id = $1`,
        [id, new Date().toISOString()],
      );
      res.json({ success: true });
    } catch (err) {
      console.error("Delete user error:", err);
      res.status(500).json({ error: "刪除使用者失敗" });
    }
  },
);

// ===== 管理員白名單 =====

/**
 * 取得白名單
 * @route GET /api/admin/whitelist
 */
router.get("/whitelist", async (req: Request, res: Response): Promise<void> => {
  try {
    const data = await db.many(
      `SELECT * FROM admin_whitelist ORDER BY created_at DESC`,
    );
    res.json(data);
  } catch (err) {
    console.error("Get whitelist error:", err);
    res.status(500).json({ error: "取得白名單失敗" });
  }
});

/**
 * 新增白名單
 * @route POST /api/admin/whitelist
 */
router.post(
  "/whitelist",
  async (req: Request, res: Response): Promise<void> => {
    try {
      const { email, phoneNumber, note } = req.body;

      if (!email && !phoneNumber) {
        res.status(400).json({ error: "請提供 Email 或手機號碼" });
        return;
      }

      let data: unknown;
      try {
        // note 沒給(undefined)時舊程式不送該欄 → 欄位預設值 NULL;這裡傳 null 結果相同
        data = await db.one(
          `INSERT INTO admin_whitelist (email, phone_number, note, added_by)
           VALUES ($1, $2, $3, $4)
           RETURNING *`,
          [email || null, phoneNumber || null, note ?? null, req.user?.userId ?? null],
        );
      } catch (e) {
        if (isUniqueViolation(e)) {
          res.status(400).json({ error: "此 Email 或手機已在白名單中" });
          return;
        }
        throw e;
      }

      res.json(data);
    } catch (err) {
      console.error("Add whitelist error:", err);
      res.status(500).json({ error: "新增白名單失敗" });
    }
  },
);

/**
 * 更新白名單
 * @route PUT /api/admin/whitelist/:id
 */
router.put(
  "/whitelist/:id",
  async (req: Request, res: Response): Promise<void> => {
    try {
      const { id } = req.params;
      const { email, phoneNumber, note, displayName, isActive } = req.body;

      const updateData: UpdateWhitelistData = {};
      if (email !== undefined) updateData.email = email;
      if (phoneNumber !== undefined) updateData.phone_number = phoneNumber;
      if (note !== undefined) updateData.note = note;
      if (displayName !== undefined) updateData.display_name = displayName;
      if (isActive !== undefined) updateData.is_active = isActive;

      const set = patchSet({ ...updateData }, WHITELIST_PATCH_COLS, 2);
      if (!set) throw new Error("更新白名單:沒有任何欄位");
      const data = await db.one(
        `UPDATE admin_whitelist SET ${set.sql} WHERE whitelist_id = $1 RETURNING *`,
        [id, ...set.values],
      );
      res.json(data);
    } catch (err) {
      console.error("Update whitelist error:", err);
      res.status(500).json({ error: "更新白名單失敗" });
    }
  },
);

/**
 * 切換白名單啟用狀態
 * @route POST /api/admin/whitelist/:id/toggle
 */
router.post(
  "/whitelist/:id/toggle",
  async (req: Request, res: Response): Promise<void> => {
    try {
      const { id } = req.params;

      // 取得當前狀態
      // 舊程式 `if (fetchError || !current) → 404`:id 格式錯(22P02)也是 404 → badInputAsNull
      const current = await badInputAsNull(
        db.maybeOne<{ is_active: boolean | null }>(
          `SELECT is_active FROM admin_whitelist WHERE whitelist_id = $1`,
          [id],
        ),
      );

      if (!current) {
        res.status(404).json({ error: "白名單項目不存在" });
        return;
      }

      // 如果要停用，檢查是否為最後一個啟用的管理員
      if (current.is_active) {
        const count = await db.count(
          `SELECT count(*) FROM admin_whitelist WHERE is_active = true`,
        );

        if ((count || 0) <= 1) {
          res.status(400).json({ error: "無法停用最後一個管理員" });
          return;
        }
      }

      // 切換狀態
      const data = await db.one(
        `UPDATE admin_whitelist SET is_active = $2 WHERE whitelist_id = $1 RETURNING *`,
        [id, !current.is_active],
      );
      res.json(data);
    } catch (err) {
      console.error("Toggle whitelist error:", err);
      res.status(500).json({ error: "切換狀態失敗" });
    }
  },
);

/**
 * 刪除白名單
 * @route DELETE /api/admin/whitelist/:id
 */
router.delete(
  "/whitelist/:id",
  async (req: Request, res: Response): Promise<void> => {
    try {
      const { id } = req.params;

      // 防止刪除最後一個管理員
      const count = await db.count(
        `SELECT count(*) FROM admin_whitelist WHERE is_active = true`,
      );

      if ((count || 0) <= 1) {
        res.status(400).json({ error: "無法刪除最後一個管理員" });
        return;
      }

      await db.query(`DELETE FROM admin_whitelist WHERE whitelist_id = $1`, [id]);
      res.json({ success: true });
    } catch (err) {
      console.error("Delete whitelist error:", err);
      res.status(500).json({ error: "刪除白名單失敗" });
    }
  },
);

// ===== 訂單管理 =====

/**
 * 取得所有訂單（分頁及狀態篩選）
 * @route GET /api/admin/orders
 */
router.get("/orders", async (req: Request, res: Response): Promise<void> => {
  try {
    const { page = 1, limit = 20, status } = req.query;
    const offset = (Number(page) - 1) * Number(limit);

    const { limit: take, offset: skip } = rangeToLimit(offset, offset + Number(limit) - 1);
    // 原本 `if (status) query = query.eq("status", status)` → 參數 null = 不篩(SQL 寫 `$1::text IS NULL OR …`)
    const statusFilter = status ? String(status) : null;

    const [data, count] = await Promise.all([
      db.many(ORDERS_LIST_SQL, [statusFilter, take, skip]),
      db.count(ORDERS_COUNT_SQL, [statusFilter]),
    ]);

    res.json({
      orders: data,
      total: count,
      page: parseInt(page as string),
      totalPages: Math.ceil((count || 0) / Number(limit)),
    });
  } catch (err) {
    console.error("Get orders error:", err);
    res.status(500).json({ error: "取得訂單失敗" });
  }
});

/**
 * 更新訂單狀態
 * @route PUT /api/admin/orders/:id
 */
router.put(
  "/orders/:id",
  async (req: Request, res: Response): Promise<void> => {
    try {
      const { id } = req.params;
      const { status, notes } = req.body;

      const updateData: Partial<{
        status: string;
        paid_at: string;
        cancelled_at: string;
        notes: string;
      }> = {};
      if (status) {
        updateData.status = status;
        if (status === "paid") updateData.paid_at = new Date().toISOString();
        if (status === "cancelled")
          updateData.cancelled_at = new Date().toISOString();
      }
      if (notes !== undefined) updateData.notes = notes;

      const set = patchSet(updateData, ORDER_PATCH_COLS, 2);
      if (!set) throw new Error("更新訂單:沒有任何欄位");
      const data = await db.one(
        `UPDATE orders SET ${set.sql} WHERE order_id = $1 RETURNING *`,
        [id, ...set.values],
      );
      res.json(data);
    } catch (err) {
      console.error("Update order error:", err);
      res.status(500).json({ error: "更新訂單失敗" });
    }
  },
);

// ===== 統計數據 =====

// ===== 課程售價顯示管理 =====

/**
 * 取得指定使用者的所有課程售價可見性設定
 * @route GET /api/admin/price-visibility/:userId
 */
router.get(
  "/price-visibility/:userId",
  async (req: Request, res: Response): Promise<void> => {
    try {
      const userId = Number(req.params.userId);
      if (!userId || isNaN(userId)) {
        res.status(400).json({ error: "無效的使用者 ID" });
        return;
      }

      // 取得所有未刪除課程及該使用者的可見性設定
      const courses = await db.many<{ course_id: number; course_title: string; price: number; status: string }>(
        `SELECT course_id, course_title, price, status
           FROM courses
          WHERE deleted_at IS NULL
          ORDER BY created_at DESC`,
      );

      const visibility = await db.many<{ course_id: number; show_price: boolean }>(
        `SELECT course_id, show_price FROM user_course_price_visibility WHERE user_id = $1`,
        [userId],
      );

      const visMap = new Map(
        (visibility || []).map(
          (v: { course_id: number; show_price: boolean }) => [
            v.course_id,
            v.show_price,
          ],
        ),
      );

      const result = (courses || []).map(
        (c: {
          course_id: number;
          course_title: string;
          price: number;
          status: string;
        }) => ({
          course_id: c.course_id,
          course_title: c.course_title,
          price: c.price,
          status: c.status,
          show_price: visMap.get(c.course_id) ?? false,
        }),
      );

      res.json(result);
    } catch (err) {
      console.error("Get price visibility error:", err);
      res.status(500).json({ error: "取得售價可見性失敗" });
    }
  },
);

/**
 * 切換指定使用者對指定課程的售價顯示
 * @route PUT /api/admin/price-visibility
 */
router.put(
  "/price-visibility",
  async (req: Request, res: Response): Promise<void> => {
    try {
      const { userId, courseId, showPrice } = req.body;

      if (!userId || !courseId || typeof showPrice !== "boolean") {
        res
          .status(400)
          .json({ error: "缺少必要參數 (userId, courseId, showPrice)" });
        return;
      }

      // upsert(onConflict: user_id,course_id):PostgREST 對「有給的欄位」做 DO UPDATE SET 欄 = EXCLUDED.欄
      await db.query(
        `INSERT INTO user_course_price_visibility (user_id, course_id, show_price)
         VALUES ($1, $2, $3)
         ON CONFLICT (user_id, course_id) DO UPDATE
           SET user_id = EXCLUDED.user_id, course_id = EXCLUDED.course_id, show_price = EXCLUDED.show_price`,
        [userId, courseId, showPrice],
      );
      res.json({ success: true });
    } catch (err) {
      console.error("Update price visibility error:", err);
      res.status(500).json({ error: "更新售價可見性失敗" });
    }
  },
);

/**
 * 批次切換指定使用者的所有課程售價顯示
 * @route PUT /api/admin/price-visibility/batch
 */
router.put(
  "/price-visibility/batch",
  async (req: Request, res: Response): Promise<void> => {
    try {
      const { userId, showAll } = req.body;

      if (!userId || typeof showAll !== "boolean") {
        res.status(400).json({ error: "缺少必要參數 (userId, showAll)" });
        return;
      }

      await db.query(
        `UPDATE user_course_price_visibility SET show_price = $2 WHERE user_id = $1`,
        [userId, showAll],
      );
      res.json({ success: true });
    } catch (err) {
      console.error("Batch update price visibility error:", err);
      res.status(500).json({ error: "批次更新售價可見性失敗" });
    }
  },
);

// ===== 統計數據 =====

/**
 * 取得統計數據
 * @route GET /api/admin/stats
 */
router.get("/stats", async (req: Request, res: Response): Promise<void> => {
  try {
    const startOfMonth = new Date();
    startOfMonth.setDate(1);
    startOfMonth.setHours(0, 0, 0, 0);
    const startOfMonthISO = startOfMonth.toISOString();

    // 並行查詢所有統計
    const [
      userCount,
      courseCount,
      orderCount,
      videoCount,
      articleCount,
      lessonCount,
      newUsersThisMonth,
      monthlyOrders,
      topArticles,
      topLessons,
      courseEnrollments,
      bookingCount,
    ] = await Promise.all([
      db.count(`SELECT count(*) FROM users WHERE deleted_at IS NULL`),
      db.count(`SELECT count(*) FROM courses WHERE deleted_at IS NULL`),
      db.count(`SELECT count(*) FROM orders`),
      db.count(`SELECT count(*) FROM videos WHERE is_visible = true`),
      db.count(`SELECT count(*) FROM articles WHERE status = 'published'`),
      db.count(`SELECT count(*) FROM lesson_videos WHERE is_published = true AND deleted_at IS NULL`),
      db.count(`SELECT count(*) FROM users WHERE deleted_at IS NULL AND created_at >= $1`, [startOfMonthISO]),
      db.many<{ total_amount: string | null }>(
        `SELECT total_amount FROM orders WHERE status = 'paid' AND paid_at >= $1`,
        [startOfMonthISO],
      ),
      db.many<{ article_id: number; article_title: string; view_count?: number | null }>(
        `SELECT article_id, article_title, view_count FROM articles
          WHERE status = 'published' ORDER BY view_count DESC LIMIT 5`,
      ),
      db.many<{ id: number; title: string; view_count?: number }>(
        `SELECT id, title, view_count FROM lesson_videos
          WHERE is_published = true AND deleted_at IS NULL ORDER BY view_count DESC LIMIT 5`,
      ),
      db.many<{ course_id: number; course_title: string; total_enrolled?: number | null }>(
        `SELECT course_id, course_title, total_enrolled FROM courses
          WHERE deleted_at IS NULL ORDER BY total_enrolled DESC LIMIT 5`,
      ),
      db.count(`SELECT count(*) FROM bookings`),
    ]);

    const monthlyRevenue =
      monthlyOrders?.reduce(
        (sum: number, o: { total_amount: string | null }) =>
          sum + parseFloat(o.total_amount || "0"),
        0,
      ) || 0;

    const totalArticleViews = (topArticles || []).reduce(
      (sum: number, a: { view_count?: number | null }) => sum + (a.view_count || 0), 0
    );
    const totalLessonViews = (topLessons || []).reduce(
      (sum: number, l: { view_count?: number }) => sum + (l.view_count || 0), 0
    );

    res.json({
      // 核心數據（舊欄位保持相容）
      userCount,
      courseCount,
      orderCount,
      monthlyRevenue,
      // 擴充數據
      videoCount,
      articleCount,
      lessonCount,
      newUsersThisMonth,
      bookingCount,
      totalArticleViews,
      totalLessonViews,
      // 排行榜
      topArticles: (topArticles || []).map((a: { article_id: number; article_title: string; view_count?: number | null }) => ({
        id: a.article_id,
        title: a.article_title,
        views: a.view_count || 0,
      })),
      topLessons: (topLessons || []).map((l: { id: number; title: string; view_count?: number }) => ({
        id: l.id,
        title: l.title,
        views: l.view_count || 0,
      })),
      topCourses: (courseEnrollments || []).map((c: { course_id: number; course_title: string; total_enrolled?: number | null }) => ({
        id: c.course_id,
        title: c.course_title,
        enrolled: c.total_enrolled || 0,
      })),
    });
  } catch (err) {
    console.error("Get stats error:", err);
    res.status(500).json({ error: "取得統計失敗" });
  }
});

export default router;
