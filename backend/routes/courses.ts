/**
 * @fileoverview 課程管理路由
 * 處理公開課程查詢及管理員課程 CRUD 操作
 *
 * @security 實施多層輸入驗證與消毒機制
 */

import express, { Request, Response, Router } from "express";
import { db, patchSet, sqlIdentList, badInputAsNull } from "../db/index.js";
import {
  authenticateToken,
  requireAdmin,
  optionalAuth,
} from "../middleware/auth.js";
import { UpdateCourseData } from "../types/database.js";
import {
  sanitizeComment,
  sanitizeRating,
  sanitizeId,
  sanitizeApiResponseArray,
  logSecurityEvent,
} from "../utils/sanitizer.js";
import { logger } from "../utils/logger.js";
import {
  CLOUDINARY_PREFIX,
  isAllowedImageUrl,
  isCloudinaryUrl,
  imageUrlErrorMessage,
} from "../utils/imageUrl.js";
import {
  finalizeHtmlImages,
  finalizeImageUrl,
  replaceCleanup,
} from "../utils/imageStorage.js";
import { uploadBase64AsTemp } from "./uploads.js";
import {
  AEO_MIGRATION_HINT,
  COURSE_AEO_FIELDS,
  parseAeoFields,
} from "../utils/aeoFields.js";
import {
  fillMissingFields,
  isUndefinedColumn,
} from "../utils/selectWithFallback.js";
import {
  courseUrl,
  pingIndexNowBounded,
  sitemapUrl,
} from "../utils/indexNow.js";
import { dbErrorStatus, EmptyPatchError } from "../utils/httpStatus.js";

const router: Router = express.Router();

/** 課程的圖片欄位 → 上傳 kind（決定壓縮尺寸與檔名） */
const COURSE_IMAGE_FIELDS = [
  { column: "course_thumbnail_url", kind: "cover", label: "課程封面" },
  { column: "course_banner_url", kind: "banner", label: "課程橫幅" },
] as const;
const COURSE_IMAGE_COLUMNS = COURSE_IMAGE_FIELDS.map((f) => f.column);

/** AEO 欄位裡的 jsonb 欄(其餘是 text) */
const COURSE_AEO_JSONB = ["key_points", "key_points_en", "faq", "faq_en", "related_article_ids"];

/** jsonb 欄位的值:undefined 原樣(patchSet 略過)、null → SQL NULL、其餘 db.json */
function jsonbParam(v: unknown): unknown {
  return v === undefined || v === null ? v : db.json(v);
}

/** AEO 更新物件 → jsonb 欄位包 db.json(鍵不變) */
function aeoParams(updates: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(updates)) out[k] = COURSE_AEO_JSONB.includes(k) ? jsonbParam(v) : v;
  return out;
}

/** PUT 可更新的欄位(patchSet 白名單 = 原 allowedFields 對應的實際欄位 + AEO 欄位) */
const COURSE_PATCH_COLS = [
  "course_title", "course_slug", "course_description", "course_content", "course_video_url",
  "course_thumbnail_url", "course_banner_url", "course_level", "course_category", "course_keywords",
  "price", "currency", "access_duration_days", "status",
  "seo_title", "seo_description", "seo_keywords", "seo_title_en", "seo_description_en", "seo_keywords_en",
  ...COURSE_AEO_FIELDS,
] as const;

/** 新增後回寫的欄位(圖片 finalize + 內文插圖) */
const COURSE_FINALIZE_COLS = ["course_thumbnail_url", "course_banner_url", "course_content"] as const;

/** 評論 + 作者(原 select `*, users:user_id (display_name, avatar_url)`) */
const REVIEW_USERS_EMBED = `(SELECT to_jsonb(u) FROM (
           SELECT users.display_name, users.avatar_url FROM users WHERE users.user_id = r.user_id
         ) u) AS users`;

// ===== 公開 API =====

/**
 * 取得所有已發布課程
 * 已登入使用者會附帶各課程的售價可見性
 * @route GET /api/courses
 */
router.get(
  "/",
  optionalAuth,
  async (req: Request, res: Response): Promise<void> => {
    try {
      const data = await db.many(
        `SELECT * FROM courses WHERE status = 'published' AND deleted_at IS NULL ORDER BY created_at DESC`,
      );

      // select * 在 041 未貼時不含 AEO 欄位 → 補 null，回應形狀固定
      fillMissingFields((data || []) as Record<string, unknown>[], COURSE_AEO_FIELDS);

      // 若已登入，附加該使用者的售價可見性
      const userId = req.user?.userId ? Number(req.user.userId) : null;
      if (userId && data) {
        // 舊程式不看 error(查不到 = 全部 false)→ 失敗當作空清單
        const vis = await db
          .many<{ course_id: number; show_price: boolean }>(
            `SELECT course_id, show_price FROM user_course_price_visibility WHERE user_id = $1`,
            [userId],
          )
          .catch(() => null);

        const visMap = new Map(
          (vis || []).map((v: { course_id: number; show_price: boolean }) => [
            v.course_id,
            v.show_price,
          ]),
        );

        const enriched = data.map((c: Record<string, unknown>) => ({
          ...c,
          show_price: visMap.get(c.course_id as number) ?? false,
        }));
        res.json(enriched);
        return;
      }

      res.json(data);
    } catch (err) {
      console.error("Get courses error:", err);
      res.status(dbErrorStatus(err)).json({ error: "取得課程失敗" });
    }
  },
);

/**
 * 檢查課程 slug 是否已存在
 * @route GET /api/courses/check-slug?slug=xxx&excludeId=xxx
 *
 * 刻意差異 KD-15(P-11):必須定義在 `GET /:id` 之前,否則被當成課程 id「check-slug」→ 永遠 404。
 */
router.get(
  "/check-slug",
  authenticateToken,
  requireAdmin,
  async (req: Request, res: Response): Promise<void> => {
    try {
      const { slug, excludeId } = req.query;
      if (!slug || typeof slug !== "string") {
        res.status(400).json({ error: "請提供 slug 參數" });
        return;
      }

      // 編輯時排除自己
      const exclude = excludeId && typeof excludeId === "string" ? excludeId : null;
      const count = await db.count(
        `SELECT count(*) FROM courses
          WHERE course_slug = $1 AND deleted_at IS NULL
            AND ($2::int IS NULL OR course_id <> $2)`,
        [slug, exclude],
      );

      res.json({ exists: (count ?? 0) > 0 });
    } catch (err) {
      console.error("Check course slug error:", err);
      res.status(dbErrorStatus(err)).json({ error: "檢查 slug 失敗" });
    }
  },
);

/**
 * 取得單一課程
 * 已登入使用者會附帶售價可見性
 * @route GET /api/courses/:id
 */
router.get(
  "/:id",
  optionalAuth,
  async (req: Request, res: Response): Promise<void> => {
    try {
      const { id } = req.params;
      const data = await badInputAsNull(
        db.maybeOne<Record<string, unknown>>(
          `SELECT * FROM courses WHERE course_id = $1 AND status = 'published' AND deleted_at IS NULL`,
          [id],
        ),
      );

      if (!data) {
        res.status(404).json({ error: "課程不存在" });
        return;
      }

      fillMissingFields(data as Record<string, unknown>, COURSE_AEO_FIELDS);

      // 若已登入，附加售價可見性
      const userId = req.user?.userId ? Number(req.user.userId) : null;
      if (userId) {
        // 舊程式不看 error(查不到 = false)
        const vis = await db
          .maybeOne<{ show_price: boolean }>(
            `SELECT show_price FROM user_course_price_visibility WHERE user_id = $1 AND course_id = $2`,
            [userId, id],
          )
          .catch(() => null);

        res.json({ ...data, show_price: vis?.show_price ?? false });
        return;
      }

      res.json(data);
    } catch (err) {
      console.error("Get course error:", err);
      res.status(dbErrorStatus(err)).json({ error: "取得課程失敗" });
    }
  },
);

/**
 * 取得課程評論
 * @route GET /api/courses/:id/reviews
 * @security 輸出內容經過消毒處理
 */
router.get(
  "/:id/reviews",
  async (req: Request, res: Response): Promise<void> => {
    try {
      const { id } = req.params;

      // 驗證 ID 格式
      const idValidation = sanitizeId(id, "course_id");
      if (!idValidation.isValid) {
        res.status(400).json({ error: idValidation.errorMessage });
        return;
      }

      const data = await db.many(
        `SELECT r.*,
                ${REVIEW_USERS_EMBED}
           FROM course_reviews r
          WHERE r.course_id = $1 AND r.is_visible = true AND r.deleted_at IS NULL
          ORDER BY r.created_at DESC`,
        [idValidation.numericValue],
      );

      // 消毒輸出內容，防止儲存型 XSS
      const sanitizedData = data
        ? sanitizeApiResponseArray(data as Record<string, unknown>[], [
            "comment",
          ])
        : [];

      res.json(sanitizedData);
    } catch (err) {
      logger.error("Get reviews error:", err);
      res.status(dbErrorStatus(err)).json({ error: "取得評論失敗" });
    }
  },
);

/**
 * 新增課程評論
 * @route POST /api/courses/:id/reviews
 * @security 多層輸入驗證與消毒
 * - ID 格式驗證
 * - 評分範圍驗證
 * - 評論內容 XSS/注入防護
 */
router.post(
  "/:id/reviews",
  authenticateToken,
  async (req: Request, res: Response): Promise<void> => {
    try {
      const { id } = req.params;
      const { rating, comment } = req.body;
      const userId = (req as any).user?.userId;
      const userIp = req.ip || req.socket.remoteAddress || "unknown";

      if (!userId) {
        res.status(401).json({ error: "未授權" });
        return;
      }

      // ===== 安全驗證層 =====

      // 1. 驗證課程 ID
      const idValidation = sanitizeId(id, "course_id");
      if (!idValidation.isValid) {
        logSecurityEvent("INVALID_COURSE_ID", {
          userId,
          ip: userIp,
          providedId: id,
          reason: idValidation.errorMessage,
        });
        res.status(400).json({ error: idValidation.errorMessage });
        return;
      }

      // 2. 驗證評分
      const ratingValidation = sanitizeRating(rating, "評分");
      if (!ratingValidation.isValid) {
        logSecurityEvent("INVALID_RATING", {
          userId,
          ip: userIp,
          courseId: idValidation.numericValue,
          providedRating: rating,
          reason: ratingValidation.errorMessage,
        });
        res.status(400).json({ error: ratingValidation.errorMessage });
        return;
      }

      // 3. 驗證並消毒評論內容（可選欄位）
      let sanitizedComment: string | null = null;
      if (comment !== undefined && comment !== null && comment !== "") {
        const commentValidation = sanitizeComment(comment, {
          maxLength: 2000,
          minLength: 0,
          allowNewlines: true,
          strictMode: true,
          fieldName: "評論內容",
        });

        if (!commentValidation.isValid) {
          // 如果偵測到潛在攻擊，記錄安全事件
          if (commentValidation.threatDetected) {
            logSecurityEvent("COMMENT_THREAT_DETECTED", {
              userId,
              ip: userIp,
              courseId: idValidation.numericValue,
              threatType: commentValidation.threatType,
              inputPreview:
                typeof comment === "string"
                  ? comment.substring(0, 100)
                  : "[non-string]",
            });
          }
          res.status(400).json({ error: commentValidation.errorMessage });
          return;
        }

        sanitizedComment = commentValidation.sanitizedValue || null;
      }

      // ===== 業務邏輯 =====

      const courseId = idValidation.numericValue;
      const validatedRating = Number(ratingValidation.sanitizedValue);

      // 檢查用戶是否已評論過此課程
      // 舊程式 .single() 不看 error:0 列或多列都當作「沒有評論過」→ 這裡只有剛好 1 列才算
      const existingRows = await db.many<{ review_id: number }>(
        `SELECT review_id FROM course_reviews WHERE course_id = $1 AND user_id = $2 AND deleted_at IS NULL`,
        [courseId, userId],
      );
      const existingReview = existingRows.length === 1 ? existingRows[0] : null;

      if (existingReview) {
        // 更新現有評論
        const data = await db.one(
          `WITH r AS (
             UPDATE course_reviews SET rating = $2, comment = $3, updated_at = $4
              WHERE review_id = $1
             RETURNING *
           )
           SELECT r.*,
                  ${REVIEW_USERS_EMBED}
             FROM r`,
          [existingReview.review_id, validatedRating, sanitizedComment, new Date().toISOString()],
        );

        logger.info("Course review updated", {
          userId,
          courseId,
          reviewId: existingReview.review_id,
        });

        res.json(data);
      } else {
        // 新增評論
        // 刻意差異 KD-22(P-18):雲端 course_reviews.user_course_id 是 NOT NULL 且無預設,舊程式沒給 → 23502 → 新增評論永遠 500。
        // 依原意(前端只對「已購買此課程」的人顯示評論表單:CourseDetail.tsx hasPurchasedCourse → 否則顯示「購買後才能評論」)
        // 帶入該使用者對該課程**有效**的購買紀錄(is_active、未過期;判定同 GET /api/user/courses/:id/access);
        // 沒有有效購買紀錄 → 403(最保守:不讓沒買的人評論)。更新既有評論的路徑不變。
        const purchase = await db.maybeOne<{ user_course_id: number }>(
          `SELECT user_course_id FROM user_courses
            WHERE user_id = $1 AND course_id = $2 AND is_active = true
              AND (access_expires_at IS NULL OR access_expires_at > (now() AT TIME ZONE 'UTC'))
            ORDER BY access_granted_at DESC NULLS LAST, user_course_id DESC
            LIMIT 1`,
          [userId, courseId],
        );
        if (!purchase) {
          res.status(403).json({ error: "購買此課程後才能評論" });
          return;
        }
        const data = await db.one(
          `WITH r AS (
             INSERT INTO course_reviews (course_id, user_id, user_course_id, rating, comment, is_visible)
             VALUES ($1, $2, $3, $4, $5, true)
             RETURNING *
           )
           SELECT r.*,
                  ${REVIEW_USERS_EMBED}
             FROM r`,
          [courseId, userId, purchase.user_course_id, validatedRating, sanitizedComment],
        );

        // 更新課程評分統計
        await updateCourseRatingStats(courseId);

        logger.info("Course review created", {
          userId,
          courseId,
          reviewId: (data as any)?.review_id,
        });

        res.json(data);
      }
    } catch (err) {
      logger.error("Add review error:", err);
      res.status(dbErrorStatus(err)).json({ error: "新增評論失敗" });
    }
  },
);

/**
 * 更新課程評分統計
 * @param courseId 課程 ID
 */
async function updateCourseRatingStats(courseId: number): Promise<void> {
  try {
    // 計算平均評分和評論數
    const reviews = await db.many<{ rating: number }>(
      `SELECT rating FROM course_reviews WHERE course_id = $1 AND is_visible = true AND deleted_at IS NULL`,
      [courseId],
    );

    if (reviews.length > 0) {
      const totalRating = reviews.reduce((sum, r) => sum + r.rating, 0);
      const avgRating = totalRating / reviews.length;

      await db.query(
        `UPDATE courses SET rating_average = $2, rating_count = $3 WHERE course_id = $1`,
        [courseId, Math.round(avgRating * 10) / 10, reviews.length],
      );
    }
  } catch (err) {
    console.error("Update course rating stats error:", err);
  }
}

// ===== 管理員 API =====

/**
 * 取得所有課程（含草稿、封存）
 * @route GET /api/courses/admin/all
 */
router.get(
  "/admin/all",
  authenticateToken,
  requireAdmin,
  async (req: Request, res: Response): Promise<void> => {
    try {
      const data = await db.many(`SELECT * FROM courses WHERE deleted_at IS NULL ORDER BY created_at DESC`);

      fillMissingFields((data || []) as Record<string, unknown>[], COURSE_AEO_FIELDS);

      res.json(data);
    } catch (err) {
      console.error("Get all courses error:", err);
      res.status(dbErrorStatus(err)).json({ error: "取得課程失敗" });
    }
  },
);

/**
 * 新增課程
 * @route POST /api/courses
 */
router.post(
  "/",
  authenticateToken,
  requireAdmin,
  async (req: Request, res: Response): Promise<void> => {
    try {
      const {
        course_title,
        course_slug,
        course_description,
        course_content,
        course_video_url,
        course_thumbnail_url,
        course_banner_url,
        course_level,
        category,
        keywords,
        price,
        currency,
        access_duration_days,
        status,
      } = req.body;

      // 圖片欄位驗證（只接受 Cloudinary 或本站上傳）
      for (const field of COURSE_IMAGE_FIELDS) {
        const value = field.column === "course_thumbnail_url"
          ? course_thumbnail_url
          : course_banner_url;
        if (!isAllowedImageUrl(value)) {
          res.status(400).json({ error: imageUrlErrorMessage(field.label) });
          return;
        }
      }

      // AEO 答案區塊（041 欄位）：驗證型別/長度並 strip HTML
      const aeo = parseAeoFields(req.body, "course");
      if (aeo.error) {
        res.status(400).json({ error: aeo.error });
        return;
      }

      // 欄位清單 = 原物件可能出現的所有鍵;沒給(undefined)的欄位在雲端 schema 的預設值都是 NULL
      // (course_level / price / currency / status 原程式一定會給值)→ `?? null`
      const a = aeoParams(aeo.updates as Record<string, unknown>);
      let data: Record<string, any>;
      try {
        data = await db.one(
          `INSERT INTO courses (course_title, course_slug, course_description, course_content, course_video_url,
                                course_thumbnail_url, course_banner_url, course_level, course_category, course_keywords,
                                price, currency, access_duration_days, status,
                                answer_summary, answer_summary_en, key_points, key_points_en, faq, faq_en, related_article_ids)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14,
                   $15, $16, $17::jsonb, $18::jsonb, $19::jsonb, $20::jsonb, $21::jsonb)
           RETURNING *`,
          [course_title ?? null, course_slug ?? null, course_description ?? null, course_content ?? null,
            course_video_url ?? null, course_thumbnail_url ?? null, course_banner_url ?? null,
            course_level || "beginner", category ?? null, keywords ?? null,
            price || 0, currency || "TWD", access_duration_days ?? null, status || "draft",
            a.answer_summary ?? null, a.answer_summary_en ?? null, a.key_points ?? null, a.key_points_en ?? null,
            a.faq ?? null, a.faq_en ?? null, a.related_article_ids ?? null],
        );
      } catch (error) {
        // 041 還沒貼就送了 AEO 欄位 → 明確 503，而不是籠統的「新增課程失敗」
        if (aeo.touched && isUndefinedColumn(error)) {
          res.status(503).json({ error: AEO_MIGRATION_HINT });
          return;
        }
        throw error;
      }

      // 拿到 course_id 後，把暫存圖片搬到 `{course_id}/` 正式路徑並回寫欄位
      if (data?.course_id) {
        try {
          const finalized: Record<string, unknown> = {};
          for (const field of COURSE_IMAGE_FIELDS) {
            const current = data[field.column] as string | null;
            const next = await finalizeImageUrl({
              entity: "course",
              entityKey: data.course_id,
              url: current,
              kind: field.kind,
            });
            if (next !== current) finalized[field.column] = next;
          }

          // 內文 HTML 的插圖也要從 temp 搬正式路徑
          const html = await finalizeHtmlImages({
            entity: "course",
            entityKey: data.course_id,
            html: data.course_content as string | null,
          });
          if (html !== data.course_content) finalized.course_content = html;
          if (Object.keys(finalized).length > 0) {
            const set = patchSet(finalized, COURSE_FINALIZE_COLS, 2);
            if (set) {
              await db.query(`UPDATE courses SET ${set.sql} WHERE course_id = $1`, [data.course_id, ...set.values]);
            }
            Object.assign(data, finalized);
          }
        } catch (imgErr) {
          // 圖片留在 temp（cron 24h 後會清），課程本身已建立成功，不擋回應
          logger.error("課程圖片 finalize 失敗", imgErr as Error, {
            courseId: data.course_id,
          });
        }
      }

      // 為所有現存使用者建立售價可見性記錄（預設 false）
      try {
        const allUsers = await db.many<{ user_id: number }>(`SELECT user_id FROM users WHERE deleted_at IS NULL`);

        if (allUsers && allUsers.length > 0 && data?.course_id) {
          const rows = allUsers.map((u: { user_id: number }) => ({
            user_id: u.user_id,
            course_id: data.course_id,
            show_price: false,
          }));
          await db.query(
            `INSERT INTO user_course_price_visibility (user_id, course_id, show_price)
             SELECT user_id, course_id, show_price
               FROM json_populate_recordset(null::user_course_price_visibility, $1::json)
             ON CONFLICT (user_id, course_id) DO UPDATE
               SET user_id = EXCLUDED.user_id, course_id = EXCLUDED.course_id, show_price = EXCLUDED.show_price`,
            [db.json(rows)],
          );
        }
      } catch (visErr) {
        logger.error("建立課程售價可見性記錄失敗", visErr as Error);
      }

      fillMissingFields(data as Record<string, unknown>, COURSE_AEO_FIELDS);

      // 新發布 → 通知 IndexNow（最多等 1.5 秒，失敗不影響結果）
      if (data?.status === "published" && data?.course_id) {
        await pingIndexNowBounded([courseUrl(data.course_id), sitemapUrl()]);
      }

      res.json(data);
    } catch (err) {
      console.error("Create course error:", err);
      res.status(dbErrorStatus(err)).json({ error: "新增課程失敗" });
    }
  },
);

/**
 * 更新課程
 * @route PUT /api/courses/:id
 */
router.put(
  "/:id",
  authenticateToken,
  requireAdmin,
  async (req: Request, res: Response): Promise<void> => {
    try {
      const { id } = req.params;
      const updateData: Partial<Record<string, unknown>> = {};

      // AEO 答案區塊（041 欄位）
      const aeo = parseAeoFields(req.body, "course");
      if (aeo.error) {
        res.status(400).json({ error: aeo.error });
        return;
      }

      // 直接使用資料庫欄位名稱
      const allowedFields = [
        "course_title",
        "course_slug",
        "course_description",
        "course_content",
        "course_video_url",
        "course_thumbnail_url",
        "course_banner_url",
        "course_level",
        "course_category",
        "course_keywords",
        "category",
        "keywords",
        "price",
        "currency",
        "access_duration_days",
        "status",
        // SEO 專用欄位（032 migration；NULL 時前端 fallback 至 course_* 文案）
        "seo_title",
        "seo_description",
        "seo_keywords",
        "seo_title_en",
        "seo_description_en",
        "seo_keywords_en",
      ];

      allowedFields.forEach((field) => {
        if (req.body[field] !== undefined) {
          // 處理 category 和 keywords 的別名
          if (field === "category") {
            updateData.course_category = req.body[field];
          } else if (field === "keywords") {
            updateData.course_keywords = req.body[field];
          } else {
            updateData[field] = req.body[field];
          }
        }
      });

      Object.assign(updateData, aeo.updates);

      // ── 圖片欄位：驗證 → finalize 暫存檔 → 更新後刪舊檔 ──
      for (const field of COURSE_IMAGE_FIELDS) {
        if (updateData[field.column] === undefined) continue;
        if (!isAllowedImageUrl(updateData[field.column])) {
          res.status(400).json({ error: imageUrlErrorMessage(field.label) });
          return;
        }
      }

      // 撈舊狀態：用來判斷「更新已發布 / 下架」是否要通知 IndexNow
      // 舊程式不看 error(查不到 / id 格式錯 = 沒有舊狀態)
      const prevRow = await badInputAsNull(
        db.maybeOne<{ status: string | null }>(`SELECT status FROM courses WHERE course_id = $1`, [id]),
      );
      const prevStatus = (prevRow as { status?: string } | null)?.status;

      // 撈舊值，等 DB 更新成功後才刪舊檔（先刪會在更新失敗時留下壞連結）
      const changedImageFields = COURSE_IMAGE_FIELDS.filter(
        (f) => updateData[f.column] !== undefined,
      );
      let previous: Record<string, unknown> = {};
      if (changedImageFields.length > 0) {
        const prev = await badInputAsNull(
          db.maybeOne(
            `SELECT ${sqlIdentList(changedImageFields.map((f) => f.column), COURSE_IMAGE_COLUMNS)} FROM courses WHERE course_id = $1`,
            [id],
          ),
        );
        previous = (prev as unknown as Record<string, unknown>) ?? {};

        for (const field of changedImageFields) {
          updateData[field.column] = await finalizeImageUrl({
            entity: "course",
            entityKey: String(id),
            url: updateData[field.column] as string | null,
            kind: field.kind,
          });
        }
      }

      // 內文 HTML 的插圖：temp → `{course_id}/` 正式路徑
      if (typeof updateData.course_content === "string") {
        updateData.course_content = await finalizeHtmlImages({
          entity: "course",
          entityKey: String(id),
          html: updateData.course_content,
        });
      }

      // 空 PATCH / 0 列 → 舊程式 single() 報 PGRST116 → 500;這裡同樣 throw → 500
      let data: Record<string, any>;
      try {
        const set = patchSet(aeoParams(updateData as Record<string, unknown>), COURSE_PATCH_COLS, 2);
        if (!set) throw new EmptyPatchError("更新課程:沒有任何欄位");
        data = await db.one(`UPDATE courses SET ${set.sql} WHERE course_id = $1 RETURNING *`, [id, ...set.values]);
      } catch (error) {
        // 041 還沒貼就送了 AEO 欄位 → 明確 503（貼完 SQL 再存一次即可）
        if (aeo.touched && isUndefinedColumn(error)) {
          res.status(503).json({ error: AEO_MIGRATION_HINT });
          return;
        }
        throw error;
      }

      for (const field of changedImageFields) {
        await replaceCleanup(previous[field.column], updateData[field.column]);
      }

      fillMissingFields(data as Record<string, unknown>, COURSE_AEO_FIELDS);

      // 發布 / 更新已發布 / 下架 都要通知 IndexNow
      if (data?.status === "published" || prevStatus === "published") {
        await pingIndexNowBounded([courseUrl(id), sitemapUrl()]);
      }

      res.json(data);
    } catch (err) {
      console.error("Update course error:", err);
      res.status(dbErrorStatus(err)).json({ error: "更新課程失敗" });
    }
  },
);


/**
 * 刪除課程（軟刪除）
 * @route DELETE /api/courses/:id
 */
router.delete(
  "/:id",
  authenticateToken,
  requireAdmin,
  async (req: Request, res: Response): Promise<void> => {
    try {
      const { id } = req.params;

      // 先取 status：下架後要通知引擎回頭重抓
      // 舊程式不看 error(查不到 / id 格式錯 = 沒有舊狀態)
      const existing = await badInputAsNull(
        db.maybeOne<{ status: string | null }>(`SELECT status FROM courses WHERE course_id = $1`, [id]),
      );

      await db.query(`UPDATE courses SET deleted_at = $2 WHERE course_id = $1`, [id, new Date().toISOString()]);

      if ((existing as { status?: string } | null)?.status === "published") {
        await pingIndexNowBounded([courseUrl(id), sitemapUrl()]);
      }

      res.json({ success: true });
    } catch (err) {
      console.error("Delete course error:", err);
      res.status(dbErrorStatus(err)).json({ error: "刪除課程失敗" });
    }
  },
);

/**
 * 上傳課程圖片（封面/Banner）
 * @route POST /api/courses/upload-image
 * body: { image: string }  // "data:image/...;base64,..."
 *
 * @deprecated 相容期保留 — 請改用 `POST /api/uploads/course/:entityKey|temp`。
 * 這裡只做薄轉發：走同一套壓縮參數，檔案落在 `course-images/temp/`，
 * 課程儲存時由 finalizeImageUrl 搬到 `{course_id}/`。
 */
router.post(
  "/upload-image",
  authenticateToken,
  requireAdmin,
  async (req: Request, res: Response): Promise<void> => {
    try {
      const { image, kind } = req.body as { image?: string; kind?: string };
      const result = await uploadBase64AsTemp("course", kind ?? "cover", image);
      res.json({ url: result.url, path: result.path });
    } catch (err) {
      const message = (err as Error)?.message;
      if (message === "INVALID_DATA_URL") {
        res.status(400).json({ error: "請提供有效的圖片 (base64 data URL)" });
        return;
      }
      if (message === "FILE_TOO_LARGE") {
        res.status(400).json({ error: "圖片檔案過大，請壓到 5MB 以內" });
        return;
      }
      logger.error("上傳課程圖片失敗", err as Error);
      res.status(dbErrorStatus(err)).json({ error: "上傳圖片失敗" });
    }
  },
);

/**
 * 檢查圖片 URL 是否可存取（僅允許指定 Cloudinary 帳號）
 * @route POST /api/courses/check-image-url
 * body: { url: string }
 * response: { ok: boolean, error?: string }
 */
router.post(
  "/check-image-url",
  authenticateToken,
  requireAdmin,
  async (req: Request, res: Response): Promise<void> => {
    try {
      const { url } = req.body as { url?: string };
      if (!url) {
        res.status(400).json({ ok: false, error: "請提供圖片網址" });
        return;
      }
      if (!isCloudinaryUrl(url)) {
        res.status(400).json({
          ok: false,
          error: `圖片網址必須以 ${CLOUDINARY_PREFIX} 開頭`,
        });
        return;
      }

      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 5000);
      try {
        const resp = await fetch(url, {
          method: "HEAD",
          signal: controller.signal,
        });
        clearTimeout(timeout);
        if (resp.ok) {
          res.json({ ok: true });
        } else {
          res.json({
            ok: false,
            error: `圖片無法存取（HTTP ${resp.status}）`,
          });
        }
      } catch {
        clearTimeout(timeout);
        res.json({ ok: false, error: "圖片網址無法連線，請確認連結是否正確" });
      }
    } catch (err) {
      logger.error("檢查圖片 URL 失敗", err as Error);
      res.status(dbErrorStatus(err)).json({ ok: false, error: "伺服器錯誤" });
    }
  },
);

export default router;
