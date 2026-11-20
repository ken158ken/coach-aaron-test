/**
 * @fileoverview 客戶筆記本（阿倫 × 客戶「雙人共筆」，Notion 式頁面樹 + /database 看板）
 *
 * 權限模型（DB 走 db 模組直連、沒有 RLS，存取控制全在這一層）：
 *   - coach 本人 / admin_whitelist → 所有筆記本完全存取（role: owner）
 *   - 客戶 → 僅 client_user_id = 自己的筆記本，且該 course_id 在 user_courses
 *     有有效授權（is_active 且未過期）→ 與教練同等編輯權（role: client）
 *   - 金流未接前用 POST /admin/grant-course 手動開通（= fake 購買）；
 *     之後真結帳寫同一張 user_courses，本模組不需任何改動。
 *
 * 端點：
 *   GET    /api/notes/notebooks                筆記本列表（依角色過濾）
 *   POST   /api/notes/notebooks                建立筆記本+root database 頁（僅 owner）
 *   DELETE /api/notes/notebooks/:id            軟刪筆記本（僅 owner）
 *   GET    /api/notes/notebooks/:id/tree       頁面樹（無 content 的輕量列表）
 *   GET    /api/notes/pages/:id                單頁完整內容
 *   POST   /api/notes/pages                    建立子頁
 *   PATCH  /api/notes/pages/:id                更新（content 帶 version 樂觀鎖）
 *   POST   /api/notes/pages/:id/move           搬移（重寫子樹 ancestors）
 *   DELETE /api/notes/pages/:id                軟刪頁+子樹
 *   POST   /api/notes/admin/grant-course       手動開通課程授權（fake 購買）
 *
 * 內容格式：content 為 BlockNote JSON block 陣列（非 HTML），前端由 BlockNote
 * 渲染，無 dangerouslySetInnerHTML 注入面；本層僅驗證型別與大小。
 */

import express, { Request, Response, Router } from "express";
import { db, isUniqueViolation, patchSet } from "../db/index.js";
import { authenticateToken } from "../middleware/auth.js";
import {
  requireCoachOrAdmin,
  getActiveCoach,
  isAdminEmail,
} from "../middleware/coachAuth.js";
import { createNotification } from "../utils/notifications.js";
import { logger } from "../utils/logger.js";
import { dbErrorStatus, EmptyPatchError } from "../utils/httpStatus.js";

const router: Router = express.Router();

// =======================================================
// SQL(具名常數;值一律 $n 參數)
// =======================================================

/**
 * 筆記本列表:sort_order 是 040 新欄位,原程式在欄位不存在時退回 updated_at 排序(容錯)→ 保留兩條常數 SQL。
 * $1 = client_user_id(owner 給 null = 不篩)
 */
const NOTEBOOKS_LIST_SQL = `
  SELECT id, client_user_id, course_id, title, root_page_id, sort_order, updated_at, created_at
    FROM notebooks
   WHERE deleted_at IS NULL AND ($1::int IS NULL OR client_user_id = $1)
   ORDER BY sort_order ASC, id ASC`;
const NOTEBOOKS_LIST_LEGACY_SQL = `
  SELECT id, client_user_id, course_id, title, root_page_id, updated_at, created_at
    FROM notebooks
   WHERE deleted_at IS NULL AND ($1::int IS NULL OR client_user_id = $1)
   ORDER BY updated_at DESC`;

/** PATCH /notebooks/:id 可能出現的欄位 */
const NOTEBOOK_PATCH_COLS = ["title", "client_user_id", "sort_order", "updated_at"] as const;
/** PATCH /pages/:id 可能出現的欄位(meta + stamp + content 樂觀鎖) */
const PAGE_PATCH_COLS = [
  "title", "icon", "category_id", "sort_order", "categories", "updated_at", "updated_by", "content", "version",
] as const;
/** POST /pages/:id/move 可能出現的欄位 */
const PAGE_MOVE_COLS = ["parent_id", "ancestors", "updated_at", "updated_by", "sort_order", "category_id"] as const;
/** DELETE /pages/:id 本頁的欄位 */
const PAGE_DELETE_COLS = ["deleted_at", "updated_by"] as const;

// =======================================================
// 常數與驗證
// =======================================================

const LIMITS = {
  title: 300,
  icon: 16,
  categoryId: 64,
  categoryName: 50,
  categoryColor: 30,
  categoriesMax: 50,
  contentBytes: 1_500_000, // BlockNote JSON 字串上限（express json limit 10mb，此處保守）
  subtreeMax: 300, // move/delete 一次可處理的子樹上限（serverless 10s 預算）
};

type NoteRole = "owner" | "client";

interface NotebookRow {
  id: number;
  client_user_id: number;
  course_id: number;
  title: string;
  root_page_id: number | null;
}

interface PageCore {
  id: number;
  notebook_id: number;
  parent_id: number | null;
  ancestors: number[];
  type: "page" | "database";
  title: string;
}

/**
 * PostgREST「資料表／欄位不存在」→ 給清楚的 503 而不是含糊 500（039/040 未貼時）。
 * ⚠️ 缺「欄位」時 PostgREST 回 42703（不是 42P01）——040 剛上線時漏了這個碼，
 *    導致 fallback 分支全部沒接到、列表直接 500（agent E2E 抓到）。
 */
function isMissingTable(err: unknown): boolean {
  const e = err as { code?: string; message?: string } | null;
  if (!e) return false;
  if (
    e.code === "42P01" ||
    e.code === "42703" ||
    e.code === "PGRST205" ||
    e.code === "PGRST204"
  ) {
    return true;
  }
  return /could not find the table|relation .* does not exist|column .* does not exist/i.test(
    e.message || "",
  );
}

function missingTableRes(res: Response): void {
  res.status(503).json({
    error: "筆記本資料表或欄位尚未同步，請套用最新的 schema migration（database/migrations-pg，見 docs/schema-migration.md）",
  });
}

/** 該用戶對該課程是否有有效授權（user_courses：is_active 且未過期） */
async function hasActiveCourseAccess(
  userId: number,
  courseId: number,
): Promise<boolean> {
  // 原 `if (error || !data) return false`:查詢錯誤 = 沒有授權
  let data: { user_course_id: number; access_expires_at: string | null }[];
  try {
    data = await db.many(
      `SELECT user_course_id, access_expires_at FROM user_courses
        WHERE user_id = $1 AND course_id = $2 AND is_active = true`,
      [userId, courseId],
    );
  } catch {
    return false;
  }
  const now = Date.now();
  return data.some(
    (r) => !r.access_expires_at || new Date(r.access_expires_at).getTime() > now,
  );
}

/** 呼叫者是否為 coach 本人或 admin（notes 的 owner 角色） */
async function isOwnerRequester(req: Request): Promise<boolean> {
  const userId = req.user?.userId;
  const email = req.user?.email;
  if (!userId) return false;
  const coach = await getActiveCoach();
  if (coach && Number(coach.userId) === Number(userId)) return true;
  if (email && (await isAdminEmail(email))) return true;
  return false;
}

/**
 * 解析呼叫者對某筆記本的角色。
 * 回 null = 無權限或筆記本不存在（呼叫端統一回 404，避免洩漏存在性）。
 */
async function resolveNotebookAccess(
  req: Request,
  notebookId: number,
): Promise<{ role: NoteRole; notebook: NotebookRow } | null> {
  const nb = await db.maybeOne<NotebookRow>(
    `SELECT id, client_user_id, course_id, title, root_page_id FROM notebooks WHERE id = $1 AND deleted_at IS NULL`,
    [notebookId],
  );
  if (!nb) return null;

  if (await isOwnerRequester(req)) return { role: "owner", notebook: nb };

  const userId = Number(req.user?.userId);
  if (
    Number(nb.client_user_id) === userId &&
    (await hasActiveCourseAccess(userId, nb.course_id))
  ) {
    return { role: "client", notebook: nb };
  }
  return null;
}

/** 載入單頁核心欄位（不含 content），並解析其筆記本存取權 */
async function resolvePageAccess(
  req: Request,
  pageId: number,
): Promise<{ role: NoteRole; notebook: NotebookRow; page: PageCore } | null> {
  const page = await db.maybeOne<PageCore>(
    `SELECT id, notebook_id, parent_id, ancestors, type, title FROM note_pages WHERE id = $1 AND deleted_at IS NULL`,
    [pageId],
  );
  if (!page) return null;
  const access = await resolveNotebookAccess(req, page.notebook_id);
  if (!access) return null;
  return { ...access, page: page as PageCore };
}

/** 驗證 database 頁的 categories 輸入 → 正規化，失敗回 null */
function parseCategories(
  raw: unknown,
): Array<{ id: string; name: string; color: string }> | null {
  if (!Array.isArray(raw) || raw.length > LIMITS.categoriesMax) return null;
  const out: Array<{ id: string; name: string; color: string }> = [];
  const seen = new Set<string>();
  for (const item of raw) {
    const c = item as Record<string, unknown>;
    if (
      typeof c.id !== "string" ||
      !c.id ||
      c.id.length > LIMITS.categoryId ||
      typeof c.name !== "string" ||
      c.name.length > LIMITS.categoryName ||
      seen.has(c.id)
    ) {
      return null;
    }
    const color =
      typeof c.color === "string" && c.color.length <= LIMITS.categoryColor
        ? c.color
        : "";
    seen.add(c.id);
    out.push({ id: c.id, name: c.name, color });
  }
  return out;
}

/** 驗證 BlockNote content：必須是陣列且序列化大小在上限內 */
function validateContent(raw: unknown): { ok: boolean; error?: string } {
  if (!Array.isArray(raw)) return { ok: false, error: "content 需為 block 陣列" };
  try {
    if (JSON.stringify(raw).length > LIMITS.contentBytes) {
      return { ok: false, error: "內容過大（上限約 1.5MB），請拆頁或改用圖片連結" };
    }
  } catch {
    return { ok: false, error: "content 無法序列化" };
  }
  return { ok: true };
}

const toId = (v: unknown): number | null => {
  const n = Number(v);
  return Number.isInteger(n) && n > 0 ? n : null;
};

/** 開通課程授權（= fake 購買）：已有列就重新啟用，否則插入（order_id 留 null） */
async function grantCourseAccess(
  userId: number,
  courseId: number,
): Promise<{ reactivated: boolean }> {
  const existing = await db.maybeOne<{ user_course_id: number }>(
    `SELECT user_course_id FROM user_courses WHERE user_id = $1 AND course_id = $2 LIMIT 1`,
    [userId, courseId],
  );
  if (existing) {
    await db.query(
      `UPDATE user_courses SET is_active = true, access_expires_at = NULL WHERE user_course_id = $1`,
      [existing.user_course_id],
    );
    return { reactivated: true };
  }
  await db.query(
    `INSERT INTO user_courses (user_id, course_id, order_id, is_active) VALUES ($1, $2, NULL, true)`,
    [userId, courseId],
  );
  return { reactivated: false };
}

// =======================================================
// 筆記本
// =======================================================

/** GET /api/notes/notebooks — 依角色列出可見筆記本 */
router.get(
  "/notebooks",
  authenticateToken,
  async (req: Request, res: Response): Promise<void> => {
    try {
      const owner = await isOwnerRequester(req);
      const userId = Number(req.user?.userId);

      // sort_order 為 040 新欄位：未貼時整段退回 updated_at 排序（容錯，不 503）
      const clientFilter = owner ? null : userId;
      let notebooks: unknown[];
      try {
        notebooks = await db.many(NOTEBOOKS_LIST_SQL, [clientFilter]);
      } catch (e) {
        if (!isMissingTable(e)) throw e;
        notebooks = await db.many(NOTEBOOKS_LIST_LEGACY_SQL, [clientFilter]);
      }
      let rows = notebooks as Array<{
        id: number;
        client_user_id: number;
        course_id: number;
        title: string;
        root_page_id: number | null;
        sort_order?: number;
        updated_at: string;
      }>;

      // 客戶：過濾掉沒有有效課程授權的
      if (!owner && rows.length > 0) {
        const courseIds = [...new Set(rows.map((n) => n.course_id))];
        // 原程式不看 error(查不到 = 全部沒授權)→ 錯誤當空陣列
        let grants: { course_id: number; access_expires_at: string | null }[] = [];
        try {
          grants = await db.many(
            `SELECT course_id, access_expires_at FROM user_courses
              WHERE user_id = $1 AND is_active = true AND course_id = ANY($2::int[])`,
            [userId, courseIds],
          );
        } catch {
          grants = [];
        }
        const now = Date.now();
        const ok = new Set(
          grants
            .filter(
              (g) =>
                !g.access_expires_at ||
                new Date(g.access_expires_at).getTime() > now,
            )
            .map((g) => g.course_id),
        );
        rows = rows.filter((n) => ok.has(n.course_id));
      }

      // 附上客戶與課程名稱（owner 端管理需要；client 端顯示課程名）
      const userIds = [...new Set(rows.map((n) => n.client_user_id))];
      const courseIds = [...new Set(rows.map((n) => n.course_id))];
      // 原程式只取 .data、不看 error(查不到就顯示空字串)→ 錯誤當空陣列
      const [usersData, coursesData] = await Promise.all([
        userIds.length
          ? db
              .many<{ user_id: number; display_name: string | null; email: string }>(
                `SELECT user_id, display_name, email FROM users WHERE user_id = ANY($1::int[])`,
                [userIds],
              )
              .catch(() => [])
          : Promise.resolve([] as Array<{ user_id: number; display_name: string | null; email: string }>),
        courseIds.length
          ? db
              .many<{ course_id: number; course_title: string }>(
                `SELECT course_id, course_title FROM courses WHERE course_id = ANY($1::int[])`,
                [courseIds],
              )
              .catch(() => [])
          : Promise.resolve([] as Array<{ course_id: number; course_title: string }>),
      ]);
      const userMap = new Map(usersData.map((u) => [u.user_id, u]));
      const courseMap = new Map(coursesData.map((c) => [c.course_id, c]));

      res.json({
        role: owner ? "owner" : "client",
        notebooks: rows.map((n) => ({
          id: n.id,
          title: n.title,
          rootPageId: n.root_page_id,
          courseId: n.course_id,
          courseTitle: courseMap.get(n.course_id)?.course_title || "",
          clientUserId: n.client_user_id,
          clientName:
            userMap.get(n.client_user_id)?.display_name ||
            userMap.get(n.client_user_id)?.email ||
            "",
          sortOrder: n.sort_order ?? null,
          updatedAt: n.updated_at,
        })),
      });
    } catch (err) {
      if (isMissingTable(err)) return missingTableRes(res);
      logger.error("列出筆記本失敗", err as Error);
      res.status(dbErrorStatus(err)).json({ error: "列出筆記本失敗" });
    }
  },
);

/** POST /api/notes/notebooks — 建立筆記本 + root database 頁（僅 owner） */
router.post(
  "/notebooks",
  authenticateToken,
  requireCoachOrAdmin,
  async (req: Request, res: Response): Promise<void> => {
    try {
      const clientUserId = toId(req.body?.clientUserId);
      const courseId = toId(req.body?.courseId);
      const title = typeof req.body?.title === "string" ? req.body.title.trim() : "";
      if (!clientUserId || !courseId || !title || title.length > LIMITS.title) {
        res.status(400).json({ error: "clientUserId / courseId / title 必填且格式正確" });
        return;
      }

      // 原程式不看 error:查詢失敗 = 不存在(→ 400)
      const [user, course] = await Promise.all([
        db
          .maybeOne(`SELECT user_id, display_name FROM users WHERE user_id = $1`, [clientUserId])
          .catch(() => null),
        db
          .maybeOne(`SELECT course_id, course_title FROM courses WHERE course_id = $1`, [courseId])
          .catch(() => null),
      ]);
      if (!user) {
        res.status(400).json({ error: "客戶不存在" });
        return;
      }
      if (!course) {
        res.status(400).json({ error: "課程不存在" });
        return;
      }

      // sort_order 為 040 新欄位：未貼時退回不帶該欄位的插入（容錯）
      // 三步(筆記本 → root 頁 → 回填 root_page_id)維持原本的非交易語意:欄位容錯的重試在交易裡做不到
      // (第一條失敗會讓整個交易作廢),且原程式刻意不看第三步的 error(見回報)
      let nb: NotebookRow;
      try {
        try {
          nb = await db.one<NotebookRow>(
            `INSERT INTO notebooks (client_user_id, course_id, title, sort_order) VALUES ($1, $2, $3, $4)
             RETURNING id, client_user_id, course_id, title, root_page_id`,
            [clientUserId, courseId, title, Date.now()],
          );
        } catch (e) {
          if (!isMissingTable(e)) throw e;
          nb = await db.one<NotebookRow>(
            `INSERT INTO notebooks (client_user_id, course_id, title) VALUES ($1, $2, $3)
             RETURNING id, client_user_id, course_id, title, root_page_id`,
            [clientUserId, courseId, title],
          );
        }
      } catch (nbErr) {
        if (isUniqueViolation(nbErr)) {
          res.status(409).json({ error: "該客戶 × 課程的筆記本已存在" });
          return;
        }
        throw nbErr;
      }

      // root：database 頁（Notion 用法的「季方案」看板）
      const root = await db.one<{ id: number }>(
        `INSERT INTO note_pages (notebook_id, parent_id, ancestors, type, title, categories, created_by, updated_by)
         VALUES ($1, NULL, $2, 'database', $3, $4::jsonb, $5, $6) RETURNING id`,
        [nb.id, [], title, db.json([]), req.user?.userId ?? null, req.user?.userId ?? null],
      );

      // 原程式不看這步的 error → 錯誤只記 log、照樣回 201
      try {
        await db.query(`UPDATE notebooks SET root_page_id = $2 WHERE id = $1`, [nb.id, root.id]);
      } catch (e) {
        logger.error("回填 root_page_id 失敗", e as Error, { notebookId: nb.id });
      }

      void createNotification({
        userId: clientUserId,
        type: "note_shared",
        title: "📓 教練為你建立了課程筆記本",
        body: title,
        link: "/notes",
        metadata: { notebook_id: nb.id },
      }).catch(() => {});

      res.status(201).json({ ...nb, root_page_id: root.id });
    } catch (err) {
      if (isMissingTable(err)) return missingTableRes(res);
      logger.error("建立筆記本失敗", err as Error);
      res.status(dbErrorStatus(err)).json({ error: "建立筆記本失敗" });
    }
  },
);

/** DELETE /api/notes/notebooks/:id — 軟刪（僅 owner） */
router.delete(
  "/notebooks/:id",
  authenticateToken,
  requireCoachOrAdmin,
  async (req: Request, res: Response): Promise<void> => {
    try {
      const id = toId(req.params.id);
      if (!id) {
        res.status(400).json({ error: "id 格式錯誤" });
        return;
      }
      const data = await db.many(
        `UPDATE notebooks SET deleted_at = $2 WHERE id = $1 AND deleted_at IS NULL RETURNING id`,
        [id, new Date().toISOString()],
      );
      if (data.length === 0) {
        res.status(404).json({ error: "筆記本不存在" });
        return;
      }
      // 連帶軟刪整本的頁面——否則子頁的 deleted_at 恆為 null，
      // 讀取雖然都經過 notebook 過濾看不到，但資料會無人回收地累積
      // 原程式不看這步的 error(best-effort 回收)→ 錯誤只記 log;維持非交易
      try {
        await db.query(`UPDATE note_pages SET deleted_at = $2 WHERE notebook_id = $1 AND deleted_at IS NULL`, [
          id,
          new Date().toISOString(),
        ]);
      } catch (e) {
        logger.error("連帶軟刪筆記本頁面失敗", e as Error, { notebookId: id });
      }
      res.json({ ok: true });
    } catch (err) {
      if (isMissingTable(err)) return missingTableRes(res);
      logger.error("刪除筆記本失敗", err as Error);
      res.status(dbErrorStatus(err)).json({ error: "刪除筆記本失敗" });
    }
  },
);

/**
 * PATCH /api/notes/notebooks/:id — 改標題／轉移給另一個會員（僅 owner）
 *
 * 轉移（clientUserId）＝後台樹把整本筆記本拖到另一個會員底下：
 * 舊會員即刻失去存取、新會員取得（仍需其對該課程有有效授權才看得到；
 * grantCourse=true 順便開通）。撞 (client, course) 部分唯一索引 → 409。
 */
router.patch(
  "/notebooks/:id",
  authenticateToken,
  requireCoachOrAdmin,
  async (req: Request, res: Response): Promise<void> => {
    try {
      const id = toId(req.params.id);
      if (!id) {
        res.status(400).json({ error: "id 格式錯誤" });
        return;
      }
      const nb = await db.maybeOne<Omit<NotebookRow, "root_page_id">>(
        `SELECT id, client_user_id, course_id, title FROM notebooks WHERE id = $1 AND deleted_at IS NULL`,
        [id],
      );
      if (!nb) {
        res.status(404).json({ error: "筆記本不存在" });
        return;
      }

      const b = req.body || {};
      const patch: Record<string, unknown> = {};

      if (b.title !== undefined) {
        if (
          typeof b.title !== "string" ||
          !b.title.trim() ||
          b.title.trim().length > LIMITS.title
        ) {
          res.status(400).json({ error: "標題格式錯誤或過長" });
          return;
        }
        patch.title = b.title.trim();
      }

      let newClientId: number | null = null;
      if (b.clientUserId !== undefined) {
        const cid = toId(b.clientUserId);
        if (!cid) {
          res.status(400).json({ error: "clientUserId 格式錯誤" });
          return;
        }
        if (cid !== Number(nb.client_user_id)) {
          // 原程式不看 error:查詢失敗 = 不存在(→ 400)
          const user = await db
            .maybeOne(`SELECT user_id FROM users WHERE user_id = $1`, [cid])
            .catch(() => null);
          if (!user) {
            res.status(400).json({ error: "目標會員不存在" });
            return;
          }
          newClientId = cid;
          patch.client_user_id = cid;
        }
      }

      if (b.sortOrder !== undefined) {
        if (typeof b.sortOrder !== "number" || !Number.isFinite(b.sortOrder)) {
          res.status(400).json({ error: "sortOrder 格式錯誤" });
          return;
        }
        patch.sort_order = b.sortOrder; // 040 欄位；未貼時 update 會落入 503 容錯訊息
      }

      if (Object.keys(patch).length === 0) {
        res.status(400).json({ error: "沒有要更新的欄位" });
        return;
      }
      patch.updated_at = new Date().toISOString();

      const set = patchSet(patch, NOTEBOOK_PATCH_COLS, 2);
      if (!set) throw new EmptyPatchError("更新筆記本:沒有任何欄位"); // 不會發生(至少有 updated_at)
      let updated: NotebookRow;
      try {
        updated = await db.one<NotebookRow>(
          `UPDATE notebooks SET ${set.sql} WHERE id = $1
           RETURNING id, client_user_id, course_id, title, root_page_id`,
          [id, ...set.values],
        );
      } catch (error) {
        if (isUniqueViolation(error)) {
          res.status(409).json({ error: "目標會員已有此課程的筆記本" });
          return;
        }
        throw error;
      }

      if (newClientId) {
        if (b.grantCourse === true) {
          await grantCourseAccess(newClientId, nb.course_id);
        }
        void createNotification({
          userId: newClientId,
          type: "note_shared",
          title: "📓 教練為你建立了課程筆記本",
          body: updated.title,
          link: "/notes",
          metadata: { notebook_id: id },
        }).catch(() => {});
      }

      res.json(updated);
    } catch (err) {
      if (isMissingTable(err)) return missingTableRes(res);
      logger.error("更新筆記本失敗", err as Error);
      res.status(dbErrorStatus(err)).json({ error: "更新筆記本失敗" });
    }
  },
);

/** GET /api/notes/notebooks/:id/tree — 頁面樹（輕量，無 content） */
router.get(
  "/notebooks/:id/tree",
  authenticateToken,
  async (req: Request, res: Response): Promise<void> => {
    try {
      const id = toId(req.params.id);
      if (!id) {
        res.status(400).json({ error: "id 格式錯誤" });
        return;
      }
      const access = await resolveNotebookAccess(req, id);
      if (!access) {
        res.status(404).json({ error: "筆記本不存在或無權限" });
        return;
      }
      const pages = await db.many(
        `SELECT id, parent_id, type, title, icon, category_id, sort_order, version, updated_at
           FROM note_pages
          WHERE notebook_id = $1 AND deleted_at IS NULL
          ORDER BY sort_order ASC
          LIMIT 1000`, // 保留 PostgREST 預設上限(KD-06,note_pages 會一直長)
        [id],
      );
      res.json({
        role: access.role,
        notebook: {
          id: access.notebook.id,
          title: access.notebook.title,
          rootPageId: access.notebook.root_page_id,
          courseId: access.notebook.course_id,
          clientUserId: access.notebook.client_user_id,
        },
        pages,
      });
    } catch (err) {
      if (isMissingTable(err)) return missingTableRes(res);
      logger.error("讀取頁面樹失敗", err as Error);
      res.status(dbErrorStatus(err)).json({ error: "讀取頁面樹失敗" });
    }
  },
);

// =======================================================
// 頁面
// =======================================================

/** GET /api/notes/pages/:id — 單頁完整內容 */
router.get(
  "/pages/:id",
  authenticateToken,
  async (req: Request, res: Response): Promise<void> => {
    try {
      const id = toId(req.params.id);
      if (!id) {
        res.status(400).json({ error: "id 格式錯誤" });
        return;
      }
      const access = await resolvePageAccess(req, id);
      if (!access) {
        res.status(404).json({ error: "頁面不存在或無權限" });
        return;
      }
      const page = await db.one(
        `SELECT id, notebook_id, parent_id, ancestors, type, title, icon, content, categories, category_id,
                sort_order, version, updated_at, updated_by
           FROM note_pages WHERE id = $1`,
        [id],
      );
      res.json({ role: access.role, page });
    } catch (err) {
      if (isMissingTable(err)) return missingTableRes(res);
      logger.error("讀取頁面失敗", err as Error);
      res.status(dbErrorStatus(err)).json({ error: "讀取頁面失敗" });
    }
  },
);

/** POST /api/notes/pages — 建立子頁（parentId 必填；root 只在建筆記本時產生） */
router.post(
  "/pages",
  authenticateToken,
  async (req: Request, res: Response): Promise<void> => {
    try {
      const notebookId = toId(req.body?.notebookId);
      const parentId = toId(req.body?.parentId);
      const type = req.body?.type === "database" ? "database" : "page";
      const title = typeof req.body?.title === "string" ? req.body.title.slice(0, LIMITS.title) : "";
      const categoryId =
        typeof req.body?.categoryId === "string" && req.body.categoryId.length <= LIMITS.categoryId
          ? req.body.categoryId
          : null;
      if (!notebookId || !parentId) {
        res.status(400).json({ error: "notebookId 與 parentId 必填" });
        return;
      }
      const access = await resolveNotebookAccess(req, notebookId);
      if (!access) {
        res.status(404).json({ error: "筆記本不存在或無權限" });
        return;
      }
      const parent = await db.maybeOne<{ id: number; notebook_id: number; ancestors: number[] }>(
        `SELECT id, notebook_id, ancestors FROM note_pages WHERE id = $1 AND deleted_at IS NULL`,
        [parentId],
      );
      if (!parent || Number(parent.notebook_id) !== notebookId) {
        res.status(400).json({ error: "父頁不存在或不屬於此筆記本" });
        return;
      }

      const sortOrder =
        typeof req.body?.sortOrder === "number" && Number.isFinite(req.body.sortOrder)
          ? req.body.sortOrder
          : Date.now();

      const page = await db.one(
        `INSERT INTO note_pages
           (notebook_id, parent_id, ancestors, type, title, category_id, categories, sort_order, created_by, updated_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8, $9, $10)
         RETURNING id, parent_id, type, title, icon, category_id, sort_order, version, updated_at`,
        [
          notebookId,
          parentId,
          [...(parent.ancestors || []), parentId],
          type,
          title,
          categoryId,
          type === "database" ? db.json([]) : null,
          sortOrder,
          req.user?.userId ?? null,
          req.user?.userId ?? null,
        ],
      );
      res.status(201).json(page);
    } catch (err) {
      if (isMissingTable(err)) return missingTableRes(res);
      logger.error("建立頁面失敗", err as Error);
      res.status(dbErrorStatus(err)).json({ error: "建立頁面失敗" });
    }
  },
);

/**
 * PATCH /api/notes/pages/:id — 更新
 *
 * - content 更新必須帶 version（樂觀鎖）：不符 → 409 + currentVersion，
 *   前端提示重載。version 只隨 content 遞增，metadata 不動它——
 *   否則改個標題就會讓另一端的自動儲存誤撞 409。
 * - metadata（title/icon/categoryId/sortOrder/categories）last-write-wins。
 */
router.patch(
  "/pages/:id",
  authenticateToken,
  async (req: Request, res: Response): Promise<void> => {
    try {
      const id = toId(req.params.id);
      if (!id) {
        res.status(400).json({ error: "id 格式錯誤" });
        return;
      }
      const access = await resolvePageAccess(req, id);
      if (!access) {
        res.status(404).json({ error: "頁面不存在或無權限" });
        return;
      }

      const b = req.body || {};
      const meta: Record<string, unknown> = {};
      if (b.title !== undefined) {
        if (typeof b.title !== "string" || b.title.length > LIMITS.title) {
          res.status(400).json({ error: "標題格式錯誤或過長" });
          return;
        }
        meta.title = b.title;
      }
      if (b.icon !== undefined) {
        if (b.icon !== null && (typeof b.icon !== "string" || b.icon.length > LIMITS.icon)) {
          res.status(400).json({ error: "icon 格式錯誤" });
          return;
        }
        meta.icon = b.icon;
      }
      if (b.categoryId !== undefined) {
        if (b.categoryId !== null && (typeof b.categoryId !== "string" || b.categoryId.length > LIMITS.categoryId)) {
          res.status(400).json({ error: "categoryId 格式錯誤" });
          return;
        }
        meta.category_id = b.categoryId;
      }
      if (b.sortOrder !== undefined) {
        if (typeof b.sortOrder !== "number" || !Number.isFinite(b.sortOrder)) {
          res.status(400).json({ error: "sortOrder 格式錯誤" });
          return;
        }
        meta.sort_order = b.sortOrder;
      }
      if (b.categories !== undefined) {
        if (access.page.type !== "database") {
          res.status(400).json({ error: "只有 database 頁可設定 categories" });
          return;
        }
        const cats = parseCategories(b.categories);
        if (!cats) {
          res.status(400).json({ error: "categories 格式錯誤" });
          return;
        }
        meta.categories = db.json(cats); // jsonb 欄位
      }

      const hasContent = b.content !== undefined;
      if (!hasContent && Object.keys(meta).length === 0) {
        res.status(400).json({ error: "沒有要更新的欄位" });
        return;
      }

      const stamp = {
        updated_at: new Date().toISOString(),
        updated_by: req.user?.userId,
      };

      if (hasContent) {
        const check = validateContent(b.content);
        if (!check.ok) {
          res.status(400).json({ error: check.error });
          return;
        }
        const version = Number(b.version);
        if (!Number.isInteger(version) || version < 1) {
          res.status(400).json({ error: "content 更新必須帶當前 version" });
          return;
        }
        const set = patchSet(
          { ...meta, ...stamp, content: db.json(b.content), version: version + 1 },
          PAGE_PATCH_COLS,
          3,
        );
        if (!set) throw new EmptyPatchError("更新頁面:沒有任何欄位"); // 不會發生(至少有 content)
        const updated = await db.maybeOne(
          `UPDATE note_pages SET ${set.sql} WHERE id = $1 AND version = $2 RETURNING id, version, updated_at`,
          [id, version, ...set.values],
        );
        if (!updated) {
          // 原程式不看 error(取不到就回 currentVersion: null)
          const cur = await db
            .maybeOne<{ version: number; updated_by: number | null }>(
              `SELECT version, updated_by FROM note_pages WHERE id = $1`,
              [id],
            )
            .catch(() => null);
          res.status(409).json({
            error: "內容已被對方更新，請重新載入後再編輯",
            currentVersion: cur?.version ?? null,
          });
          return;
        }
        res.json(updated);
        return;
      }

      const set = patchSet({ ...meta, ...stamp }, PAGE_PATCH_COLS, 2);
      if (!set) throw new EmptyPatchError("更新頁面:沒有任何欄位"); // 不會發生(至少有 updated_at)
      const updated = await db.one(
        `UPDATE note_pages SET ${set.sql} WHERE id = $1 RETURNING id, version, updated_at`,
        [id, ...set.values],
      );
      res.json(updated);
    } catch (err) {
      if (isMissingTable(err)) return missingTableRes(res);
      logger.error("更新頁面失敗", err as Error);
      res.status(dbErrorStatus(err)).json({ error: "更新頁面失敗" });
    }
  },
);

/** POST /api/notes/pages/:id/move — 搬移（同筆記本內；重寫子樹 ancestors） */
router.post(
  "/pages/:id/move",
  authenticateToken,
  async (req: Request, res: Response): Promise<void> => {
    try {
      const id = toId(req.params.id);
      const parentId = toId(req.body?.parentId);
      if (!id || !parentId) {
        res.status(400).json({ error: "id 與 parentId 必填" });
        return;
      }
      const access = await resolvePageAccess(req, id);
      if (!access) {
        res.status(404).json({ error: "頁面不存在或無權限" });
        return;
      }
      if (access.page.parent_id === null) {
        res.status(400).json({ error: "root 頁不可搬移" });
        return;
      }
      if (parentId === id) {
        res.status(400).json({ error: "不可移到自己底下" });
        return;
      }
      const parent = await db.maybeOne<{ id: number; notebook_id: number; ancestors: number[] }>(
        `SELECT id, notebook_id, ancestors FROM note_pages WHERE id = $1 AND deleted_at IS NULL`,
        [parentId],
      );
      if (!parent || Number(parent.notebook_id) !== access.page.notebook_id) {
        res.status(400).json({ error: "目標父頁不存在或不屬於同一筆記本" });
        return;
      }
      if ((parent.ancestors || []).includes(id)) {
        res.status(400).json({ error: "不可移到自己的子頁底下" });
        return;
      }

      const newAncestors = [...(parent.ancestors || []), parentId];
      const patch: Record<string, unknown> = {
        parent_id: parentId,
        ancestors: newAncestors,
        updated_at: new Date().toISOString(),
        updated_by: req.user?.userId,
      };
      if (typeof req.body?.sortOrder === "number" && Number.isFinite(req.body.sortOrder)) {
        patch.sort_order = req.body.sortOrder;
      }
      if (req.body?.categoryId !== undefined) {
        patch.category_id =
          typeof req.body.categoryId === "string" && req.body.categoryId.length <= LIMITS.categoryId
            ? req.body.categoryId
            : null;
      }
      // 本頁 + 子樹 ancestors 重寫包成一個交易(規範 §6.5):原本逐條非交易,中途失敗會留下半搬移的樹。
      // 子樹過大 → 整個交易回滾再回 400(原本是本頁已搬、子樹沒動就回 400,見回報)
      class SubtreeTooLarge extends Error {}
      let movedSubtreePages: number;
      try {
        movedSubtreePages = await db.tx(async (t) => {
          const set = patchSet(patch, PAGE_MOVE_COLS, 2);
          if (!set) throw new EmptyPatchError("搬移頁面:沒有任何欄位"); // 不會發生
          await t.query(`UPDATE note_pages SET ${set.sql} WHERE id = $1`, [id, ...set.values]);

          // 子樹 ancestors 前綴替換：[...舊前綴, id, ...尾段] → [...newAncestors, id, ...尾段]
          const nodes = await t.many<{ id: number; ancestors: number[] }>(
            `SELECT id, ancestors FROM note_pages
              WHERE ancestors @> $1::bigint[] AND deleted_at IS NULL
              LIMIT 1000`, // 保留 PostgREST 預設上限(KD-06);超過 subtreeMax 本來就拒絕
            [[id]],
          );
          if (nodes.length > LIMITS.subtreeMax) throw new SubtreeTooLarge();
          for (const node of nodes) {
            const anc: number[] = node.ancestors || [];
            const idx = anc.indexOf(id);
            if (idx < 0) continue;
            const next = [...newAncestors, ...anc.slice(idx)];
            await t.query(`UPDATE note_pages SET ancestors = $2 WHERE id = $1`, [node.id, next]);
          }
          return nodes.length;
        });
      } catch (e) {
        if (e instanceof SubtreeTooLarge) {
          res.status(400).json({ error: `子樹過大（>${LIMITS.subtreeMax} 頁），請分段搬移` });
          return;
        }
        throw e;
      }

      res.json({ ok: true, movedSubtreePages });
    } catch (err) {
      if (isMissingTable(err)) return missingTableRes(res);
      logger.error("搬移頁面失敗", err as Error);
      res.status(dbErrorStatus(err)).json({ error: "搬移頁面失敗" });
    }
  },
);

/** DELETE /api/notes/pages/:id — 軟刪頁 + 子樹（root 不可刪） */
router.delete(
  "/pages/:id",
  authenticateToken,
  async (req: Request, res: Response): Promise<void> => {
    try {
      const id = toId(req.params.id);
      if (!id) {
        res.status(400).json({ error: "id 格式錯誤" });
        return;
      }
      const access = await resolvePageAccess(req, id);
      if (!access) {
        res.status(404).json({ error: "頁面不存在或無權限" });
        return;
      }
      if (access.page.parent_id === null) {
        res.status(400).json({ error: "root 頁不可刪除（請改刪整本筆記本）" });
        return;
      }
      const now = new Date().toISOString();
      // 本頁 + 子樹軟刪包成交易(規範 §6.5;兩步原本都 throw,正常路徑結果相同)
      await db.tx(async (t) => {
        const set = patchSet({ deleted_at: now, updated_by: req.user?.userId }, PAGE_DELETE_COLS, 2);
        if (!set) throw new EmptyPatchError("刪除頁面:沒有任何欄位"); // 不會發生(至少有 deleted_at)
        await t.query(`UPDATE note_pages SET ${set.sql} WHERE id = $1`, [id, ...set.values]);
        await t.query(
          `UPDATE note_pages SET deleted_at = $2 WHERE ancestors @> $1::bigint[] AND deleted_at IS NULL`,
          [[id], now],
        );
      });
      res.json({ ok: true });
    } catch (err) {
      if (isMissingTable(err)) return missingTableRes(res);
      logger.error("刪除頁面失敗", err as Error);
      res.status(dbErrorStatus(err)).json({ error: "刪除頁面失敗" });
    }
  },
);

// =======================================================
// 管理：手動開通課程授權（= 金流未接前的 fake 購買）
// =======================================================

/** POST /api/notes/admin/grant-course — {userId, courseId}（僅 coach/admin） */
router.post(
  "/admin/grant-course",
  authenticateToken,
  requireCoachOrAdmin,
  async (req: Request, res: Response): Promise<void> => {
    try {
      const userId = toId(req.body?.userId);
      const courseId = toId(req.body?.courseId);
      if (!userId || !courseId) {
        res.status(400).json({ error: "userId 與 courseId 必填" });
        return;
      }
      const existing = await db.maybeOne<{ user_course_id: number; is_active: boolean | null }>(
        `SELECT user_course_id, is_active FROM user_courses WHERE user_id = $1 AND course_id = $2 LIMIT 1`,
        [userId, courseId],
      );

      if (existing) {
        await db.query(
          `UPDATE user_courses SET is_active = true, access_expires_at = NULL WHERE user_course_id = $1`,
          [existing.user_course_id],
        );
        res.json({ ok: true, reactivated: true });
        return;
      }
      // 手動開通（fake 購買）：不掛訂單（order_id NULL）；真金流上線後由結帳流程寫入
      await db.query(
        `INSERT INTO user_courses (user_id, course_id, order_id, is_active) VALUES ($1, $2, NULL, true)`,
        [userId, courseId],
      );
      res.status(201).json({ ok: true, granted: true });
    } catch (err) {
      logger.error("開通課程授權失敗", err as Error);
      res.status(dbErrorStatus(err)).json({ error: "開通課程授權失敗" });
    }
  },
);

export default router;
