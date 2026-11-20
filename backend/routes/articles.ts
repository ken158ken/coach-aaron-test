/**
 * @fileoverview 文章管理路由
 * 處理公開文章查詢、文章評分、留言及管理員文章 CRUD 操作
 *
 * @security 實施多層輸入驗證與消毒機制
 */

import express, { Request, Response, Router } from "express";
import { db, patchSet, rangeToLimit, likePattern, badInputAsNull } from "../db/index.js";
import {
  authenticateToken,
  requireAdmin,
  optionalAuth,
} from "../middleware/auth.js";
import { logger } from "../utils/logger.js";
import {
  sanitizeComment,
  sanitizeRating,
  sanitizeId,
  sanitizeApiResponse,
  sanitizeApiResponseArray,
  logSecurityEvent,
} from "../utils/sanitizer.js";
import { isAllowedImageUrl, imageUrlErrorMessage } from "../utils/imageUrl.js";
import { sanitizeSearchQuery } from "../utils/sanitizer.js";
import {
  finalizeHtmlImages,
  finalizeImageUrl,
  replaceCleanup,
  replaceHtmlCleanup,
} from "../utils/imageStorage.js";
import {
  AEO_MIGRATION_HINT,
  ARTICLE_AEO_FIELDS,
  ARTICLE_LIST_COLUMNS,
  ARTICLE_LIST_LEGACY_COLUMNS,
  parseAeoFields,
} from "../utils/aeoFields.js";
import {
  fillMissingFields,
  isUndefinedColumn,
} from "../utils/selectWithFallback.js";
import {
  articleUrl,
  pingIndexNowBounded,
  sitemapUrl,
} from "../utils/indexNow.js";
import { dbErrorStatus, EmptyPatchError } from "../utils/httpStatus.js";

const router: Router = express.Router();

/** jsonb 欄位(AEO):值要包 db.json();null 照寫 SQL NULL(PostgREST 對 null 也是 SQL NULL) */
const ARTICLE_JSONB_COLS = new Set(["key_points", "key_points_en", "faq", "faq_en", "related_article_ids"]);
function aeoParam(col: string, v: unknown): unknown {
  if (v === undefined || v === null) return null;
  return ARTICLE_JSONB_COLS.has(col) ? db.json(v) : v;
}

/** PUT /:id 可更新的欄位(patchSet 白名單) */
const ARTICLE_PATCH_COLS = [
  "article_title",
  "article_slug",
  "article_description",
  "article_content",
  "article_thumbnail_url",
  "article_banner_url",
  "article_keywords",
  "article_category",
  "status",
  "is_featured",
  "published_at",
  ...ARTICLE_AEO_FIELDS,
] as const;

/** 建立文章後把 temp 圖片搬到正式路徑,只會更新這三欄 */
const ARTICLE_FINALIZE_COLS = ["article_thumbnail_url", "article_banner_url", "article_content"] as const;

/** 公開列表的 WHERE($1 分類、$2 featured);資料與 count 共用 */
const PUBLIC_LIST_WHERE = `status = 'published' AND deleted_at IS NULL
        AND ($1::text IS NULL OR article_category = $1 OR article_category_en = $1)
        AND ($2::boolean IS NULL OR is_featured = $2)`;

/** 後台列表的 WHERE($1 狀態、$2 搜尋樣式);資料與 count 共用 */
const ADMIN_LIST_WHERE = `deleted_at IS NULL
          AND ($1::text IS NULL OR status = $1)
          AND ($2::text IS NULL OR article_title ILIKE $2 OR article_description ILIKE $2)`;

/** 嵌入 users:author_id / users:user_id (display_name, avatar_url) 的子查詢(別名 t 由呼叫處決定) */
const USER_BRIEF_BY_AUTHOR = `(SELECT to_jsonb(x) FROM (
          SELECT users.display_name, users.avatar_url FROM users WHERE users.user_id = a.author_id
        ) x) AS users`;
const USER_BRIEF_BY_USER = `(SELECT to_jsonb(x) FROM (
          SELECT users.display_name, users.avatar_url FROM users WHERE users.user_id = t.user_id
        ) x) AS users`;

// ===== 公開 API =====

/**
 * 取得所有已發布文章
 * @route GET /api/articles
 */
router.get("/", async (req: Request, res: Response): Promise<void> => {
  try {
    const { page = 1, limit = 10, category, featured } = req.query;
    const offset = (Number(page) - 1) * Number(limit);

    // 分類過濾：中文或英文分類名皆可精確比對（/articles/topic/:category 用）
    // 進 .or() 前必過 sanitizeSearchQuery（資安紅線：PostgREST filter 注入）
    const safeCategory = sanitizeSearchQuery(category, 120);

    const { limit: take, offset: skip } = rangeToLimit(offset, offset + Number(limit) - 1);
    const params = [safeCategory || null, featured === "true" ? true : null];

    // 041 還沒貼時 42703 → 退回舊欄位並把新欄位補 null，
    // 整支 API 不能因為「SQL 還沒貼」而 500（同 utils/selectWithFallback 的語意)
    let data: Record<string, unknown>[];
    let count: number;
    try {
      let degraded = false;
      try {
        data = await db.many(
          `SELECT ${ARTICLE_LIST_COLUMNS} FROM articles WHERE ${PUBLIC_LIST_WHERE}
            ORDER BY published_at DESC, article_id DESC LIMIT $3 OFFSET $4`,
          [...params, take, skip],
        );
      } catch (e) {
        if (!isUndefinedColumn(e)) throw e;
        degraded = true;
        data = await db.many(
          `SELECT ${ARTICLE_LIST_LEGACY_COLUMNS} FROM articles WHERE ${PUBLIC_LIST_WHERE}
            ORDER BY published_at DESC, article_id DESC LIMIT $3 OFFSET $4`,
          [...params, take, skip],
        );
      }
      fillMissingFields(data, ARTICLE_AEO_FIELDS);
      if (degraded) {
        logger.warn("articles 列表退回舊欄位（AEO 欄位尚未建立）", {
          hint: AEO_MIGRATION_HINT,
        });
      }
      count = await db.count(`SELECT count(*) FROM articles WHERE ${PUBLIC_LIST_WHERE}`, params);
    } catch (error) {
      const e = error as { code?: string; message?: string };
      logger.error("Articles query error:", {
        code: e.code,
        message: e.message,
      });
      throw error;
    }

    res.json({
      articles: data,
      total: count || 0,
      page: Number(page),
      totalPages: Math.ceil((count || 0) / Number(limit)),
    });
  } catch (err) {
    const error = err as { code?: string; message?: string; details?: string };
    logger.error("Get articles error:", {
      code: error.code,
      message: error.message,
      details: error.details,
    });
    res.status(dbErrorStatus(err)).json({ error: "取得文章失敗" });
  }
});

/**
 * 檢查文章 slug 是否已存在
 * @route GET /api/articles/check-slug?slug=xxx&excludeId=xxx
 *
 * 刻意差異 KD-15(P-10):必須定義在 `GET /:identifier` 之前,否則被當成 slug「check-slug」查文章 → 永遠 404。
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
      const count = await db.count(
        `SELECT count(*) FROM articles
          WHERE article_slug = $1 AND deleted_at IS NULL
            AND ($2::int IS NULL OR article_id <> $2::int)`,
        [slug, excludeId && typeof excludeId === "string" ? excludeId : null],
      );

      res.json({ exists: (count ?? 0) > 0 });
    } catch (err) {
      logger.error("Check slug error:", err);
      res.status(dbErrorStatus(err)).json({ error: "檢查 slug 失敗" });
    }
  },
);

/**
 * 取得單一文章（依 slug 或 id）
 * @route GET /api/articles/:identifier
 */
router.get(
  "/:identifier",
  async (req: Request, res: Response): Promise<void> => {
    try {
      const identifier = req.params.identifier as string;

      // 判斷是 id 還是 slug
      const isNumeric = /^\d+$/.test(identifier);

      // 0 列 / 壞輸入(例如超過 int 範圍)→ 404(同舊的 if (error || !data))
      const data = await badInputAsNull(
        db.maybeOne<Record<string, unknown> & { article_id: number; view_count: number | null }>(
          isNumeric
            ? `SELECT a.*, ${USER_BRIEF_BY_AUTHOR}
                 FROM articles a
                WHERE a.article_id = $1 AND a.status = 'published' AND a.deleted_at IS NULL`
            : `SELECT a.*, ${USER_BRIEF_BY_AUTHOR}
                 FROM articles a
                WHERE a.article_slug = $1 AND a.status = 'published' AND a.deleted_at IS NULL`,
          [identifier],
        ),
      );

      if (!data) {
        res.status(404).json({ error: "文章不存在" });
        return;
      }

      // 增加瀏覽次數(原程式不看這個 update 的 error,照常回文章)
      try {
        await db.query(`UPDATE articles SET view_count = $2 WHERE article_id = $1`, [
          data.article_id,
          (data.view_count || 0) + 1,
        ]);
      } catch (e) {
        logger.warn("文章瀏覽次數更新失敗", { message: e instanceof Error ? e.message : String(e) });
      }

      // 041 未貼時 select * 不會有 AEO 欄位 → 補 null，回應形狀固定
      fillMissingFields(data as Record<string, unknown>, ARTICLE_AEO_FIELDS);

      res.json(data);
    } catch (err) {
      logger.error("Get article error:", err);
      res.status(dbErrorStatus(err)).json({ error: "取得文章失敗" });
    }
  },
);

/**
 * 取得文章評分
 * @route GET /api/articles/:id/ratings
 */
router.get(
  "/:id/ratings",
  async (req: Request, res: Response): Promise<void> => {
    try {
      const { id } = req.params;

      const data = await db.many(
        `SELECT t.*, ${USER_BRIEF_BY_USER}
           FROM article_ratings t
          WHERE t.article_id = $1
          ORDER BY t.created_at DESC`,
        [id],
      );
      res.json(data);
    } catch (err) {
      logger.error("Get article ratings error:", err);
      res.status(dbErrorStatus(err)).json({ error: "取得評分失敗" });
    }
  },
);

/**
 * 取得文章留言
 * @route GET /api/articles/:id/comments
 * @security 輸出內容經過消毒處理
 */
router.get(
  "/:id/comments",
  async (req: Request, res: Response): Promise<void> => {
    try {
      const { id } = req.params;

      // 驗證 ID 格式
      const idValidation = sanitizeId(id, "article_id");
      if (!idValidation.isValid) {
        res.status(400).json({ error: idValidation.errorMessage });
        return;
      }

      const articleId = idValidation.numericValue;

      // 取得頂層留言（不含回覆）
      const data = await db.many<Record<string, unknown> & { comment_id: number }>(
        `SELECT t.*, ${USER_BRIEF_BY_USER}
           FROM article_comments t
          WHERE t.article_id = $1 AND t.is_visible = true
            AND t.parent_comment_id IS NULL AND t.deleted_at IS NULL
          ORDER BY t.created_at DESC`,
        [articleId],
      );

      // 取得所有回覆
      const replies = await db.many<Record<string, unknown>>(
        `SELECT t.*, ${USER_BRIEF_BY_USER}
           FROM article_comments t
          WHERE t.article_id = $1 AND t.is_visible = true
            AND t.parent_comment_id IS NOT NULL AND t.deleted_at IS NULL
          ORDER BY t.created_at ASC`,
        [articleId],
      );

      // 消毒回覆內容
      const sanitizedReplies = replies
        ? sanitizeApiResponseArray(replies as Record<string, unknown>[], [
            "content",
          ])
        : [];

      // 組合留言和回覆，並消毒內容
      const commentsWithReplies = data?.map((comment) => {
        const sanitizedComment = sanitizeApiResponse(
          comment as Record<string, unknown>,
          ["content"],
        );
        return {
          ...sanitizedComment,
          replies:
            sanitizedReplies.filter(
              (r: Record<string, unknown>) =>
                r.parent_comment_id === comment.comment_id,
            ) || [],
        };
      });

      res.json(commentsWithReplies);
    } catch (err) {
      logger.error("Get article comments error:", err);
      res.status(dbErrorStatus(err)).json({ error: "取得留言失敗" });
    }
  },
);

// ===== 需登入的 API =====

/**
 * 新增文章評分
 * @route POST /api/articles/:id/ratings
 * @security 多層輸入驗證
 */
router.post(
  "/:id/ratings",
  authenticateToken,
  async (req: Request, res: Response): Promise<void> => {
    try {
      const { id } = req.params;
      const { rating } = req.body;
      const userId = (req as Request & { user?: { userId: number } }).user
        ?.userId;
      const userIp = req.ip || req.socket.remoteAddress || "unknown";

      if (!userId) {
        res.status(401).json({ error: "請先登入" });
        return;
      }

      // ===== 安全驗證層 =====

      // 1. 驗證文章 ID
      const idValidation = sanitizeId(id, "article_id");
      if (!idValidation.isValid) {
        logSecurityEvent("INVALID_ARTICLE_ID", {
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
          articleId: idValidation.numericValue,
          providedRating: rating,
          reason: ratingValidation.errorMessage,
        });
        res.status(400).json({ error: ratingValidation.errorMessage });
        return;
      }

      const articleId = idValidation.numericValue;
      const validatedRating = Number(ratingValidation.sanitizedValue);

      // 使用 upsert 來處理新增或更新
      const data = await db.one(
        `INSERT INTO article_ratings (article_id, user_id, rating) VALUES ($1, $2, $3)
         ON CONFLICT (article_id, user_id) DO UPDATE
           SET article_id = EXCLUDED.article_id, user_id = EXCLUDED.user_id, rating = EXCLUDED.rating
         RETURNING *`,
        [articleId, userId, validatedRating],
      );

      // 更新文章平均分和評分數
      await updateArticleRatingStats(articleId);

      logger.info("Article rating updated", {
        userId,
        articleId,
        rating: validatedRating,
      });

      res.json(data);
    } catch (err) {
      logger.error("Create article rating error:", err);
      res.status(dbErrorStatus(err)).json({ error: "評分失敗" });
    }
  },
);

/**
 * 新增文章留言
 * @route POST /api/articles/:id/comments
 * @security 多層輸入驗證與消毒
 * - ID 格式驗證
 * - 留言內容 XSS/注入防護
 * - 父留言 ID 驗證
 */
router.post(
  "/:id/comments",
  authenticateToken,
  async (req: Request, res: Response): Promise<void> => {
    try {
      const { id } = req.params;
      const { content, parentCommentId } = req.body;
      const userId = (req as Request & { user?: { userId: number } }).user
        ?.userId;
      const userIp = req.ip || req.socket.remoteAddress || "unknown";

      if (!userId) {
        res.status(401).json({ error: "請先登入" });
        return;
      }

      // ===== 安全驗證層 =====

      // 1. 驗證文章 ID
      const idValidation = sanitizeId(id, "article_id");
      if (!idValidation.isValid) {
        logSecurityEvent("INVALID_ARTICLE_ID", {
          userId,
          ip: userIp,
          providedId: id,
          reason: idValidation.errorMessage,
        });
        res.status(400).json({ error: idValidation.errorMessage });
        return;
      }

      // 2. 驗證父留言 ID（如果有提供）
      let validatedParentId: number | null = null;
      if (parentCommentId !== undefined && parentCommentId !== null) {
        const parentIdValidation = sanitizeId(
          parentCommentId,
          "parent_comment_id",
        );
        if (!parentIdValidation.isValid) {
          logSecurityEvent("INVALID_PARENT_COMMENT_ID", {
            userId,
            ip: userIp,
            articleId: idValidation.numericValue,
            providedParentId: parentCommentId,
            reason: parentIdValidation.errorMessage,
          });
          res.status(400).json({ error: parentIdValidation.errorMessage });
          return;
        }
        validatedParentId = parentIdValidation.numericValue;
      }

      // 3. 驗證並消毒留言內容
      const contentValidation = sanitizeComment(content, {
        maxLength: 2000,
        minLength: 1,
        allowNewlines: true,
        strictMode: true,
        fieldName: "留言內容",
      });

      if (!contentValidation.isValid) {
        // 如果偵測到潛在攻擊，記錄安全事件
        if (contentValidation.threatDetected) {
          logSecurityEvent("COMMENT_THREAT_DETECTED", {
            userId,
            ip: userIp,
            articleId: idValidation.numericValue,
            threatType: contentValidation.threatType,
            inputPreview:
              typeof content === "string"
                ? content.substring(0, 100)
                : "[non-string]",
          });
        }
        res.status(400).json({ error: contentValidation.errorMessage });
        return;
      }

      // ===== 業務邏輯 =====

      const articleId = idValidation.numericValue;
      const sanitizedContent = contentValidation.sanitizedValue;

      const data = await db.one<Record<string, unknown> & { comment_id: number }>(
        `WITH t AS (
           INSERT INTO article_comments (article_id, user_id, parent_comment_id, content)
           VALUES ($1, $2, $3, $4)
           RETURNING *
         )
         SELECT t.*, ${USER_BRIEF_BY_USER} FROM t`,
        [articleId, userId, validatedParentId, sanitizedContent],
      );

      // 更新文章留言數
      await updateArticleCommentCount(articleId);

      logger.info("Article comment created", {
        userId,
        articleId,
        commentId: (data as any)?.comment_id,
        isReply: validatedParentId !== null,
      });

      res.json(data);
    } catch (err) {
      logger.error("Create article comment error:", err);
      res.status(dbErrorStatus(err)).json({ error: "留言失敗" });
    }
  },
);

// ===== 管理員 API =====

/**
 * 取得所有文章（管理員）
 * @route GET /api/articles/admin/all
 */
router.get(
  "/admin/all",
  authenticateToken,
  requireAdmin,
  async (req: Request, res: Response): Promise<void> => {
    try {
      const { page = 1, limit = 20, status, search } = req.query;
      const offset = (Number(page) - 1) * Number(limit);

      const { limit: take, offset: skip } = rangeToLimit(offset, offset + Number(limit) - 1);
      const safeSearch = sanitizeSearchQuery(search);
      const params = [
        status && status !== "all" ? String(status) : null,
        safeSearch ? likePattern(safeSearch) : null,
      ];

      let data: Record<string, unknown>[];
      let count: number;
      try {
        [data, count] = await Promise.all([
          db.many(
            `SELECT * FROM articles WHERE ${ADMIN_LIST_WHERE}
              ORDER BY created_at DESC, article_id DESC LIMIT $3 OFFSET $4`,
            [...params, take, skip],
          ),
          db.count(`SELECT count(*) FROM articles WHERE ${ADMIN_LIST_WHERE}`, params),
        ]);
      } catch (error) {
        const e = error as { code?: string; message?: string };
        logger.error("Admin articles query error:", {
          code: e.code,
          message: e.message,
        });
        throw error;
      }

      // select * 在 041 未貼時不會有 AEO 欄位 → 補 null（編輯器可直接綁定）
      fillMissingFields(data, ARTICLE_AEO_FIELDS);

      res.json({
        articles: data,
        total: count || 0,
        page: Number(page),
        totalPages: Math.ceil((count || 0) / Number(limit)),
      });
    } catch (err) {
      const error = err as { code?: string; message?: string };
      logger.error("Get all articles error:", {
        code: error.code,
        message: error.message,
      });
      res.status(dbErrorStatus(err)).json({ error: "取得文章失敗" });
    }
  },
);

/**
 * 建立文章（管理員）
 * @route POST /api/articles
 */
router.post(
  "/",
  authenticateToken,
  requireAdmin,
  async (req: Request, res: Response): Promise<void> => {
    try {
      const {
        title,
        slug,
        description,
        content,
        thumbnailUrl,
        bannerUrl,
        keywords,
        category,
        status,
        isFeatured,
      } = req.body;
      const userId = (req as Request & { user?: { userId: number } }).user
        ?.userId;

      if (!title) {
        res.status(400).json({ error: "標題為必填" });
        return;
      }

      // AEO 答案區塊（041 欄位）：驗證型別/長度並 strip HTML
      const aeo = parseAeoFields(req.body, "article");
      if (aeo.error) {
        res.status(400).json({ error: aeo.error });
        return;
      }
      if (!isAllowedImageUrl(thumbnailUrl)) {
        res.status(400).json({ error: imageUrlErrorMessage("文章封面") });
        return;
      }
      if (!isAllowedImageUrl(bannerUrl)) {
        res.status(400).json({ error: imageUrlErrorMessage("文章橫幅") });
        return;
      }

      // 原物件裡 undefined 的鍵 supabase-js 會丟掉 → 用欄位預設值;這些欄位預設值都是 NULL → 傳 null。
      // AEO 欄位:只有請求碰到時才寫(沒給的 AEO 欄位預設值也是 NULL),沒碰到就不列這些欄,
      // 讓 041 未貼的資料庫照樣能建立文章(同舊行為)。
      const baseValues = [
        userId ?? null,
        title,
        slug || generateSlug(title),
        description ?? null,
        content ?? null,
        thumbnailUrl ?? null,
        bannerUrl ?? null,
        keywords ?? null,
        category ?? null,
        status || "draft",
        isFeatured || false,
        status === "published" ? new Date().toISOString() : null,
      ];
      let data: Record<string, unknown> & {
        article_id: number;
        article_slug: string | null;
        status: string | null;
        article_thumbnail_url: string | null;
        article_banner_url: string | null;
        article_content: string | null;
      };
      try {
        data = aeo.touched
          ? await db.one(
              `INSERT INTO articles (author_id, article_title, article_slug, article_description, article_content,
                 article_thumbnail_url, article_banner_url, article_keywords, article_category, status, is_featured,
                 published_at, answer_summary, answer_summary_en, key_points, key_points_en, faq, faq_en,
                 related_article_ids, related_course_id)
               VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15::jsonb, $16::jsonb, $17::jsonb,
                 $18::jsonb, $19::jsonb, $20)
               RETURNING *`,
              [...baseValues, ...ARTICLE_AEO_FIELDS.map((c) => aeoParam(c, aeo.updates[c]))],
            )
          : await db.one(
              `INSERT INTO articles (author_id, article_title, article_slug, article_description, article_content,
                 article_thumbnail_url, article_banner_url, article_keywords, article_category, status, is_featured,
                 published_at)
               VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
               RETURNING *`,
              baseValues,
            );
      } catch (error) {
        // 041 還沒貼就送了 AEO 欄位 → 明確 503，不要讓業主看到「建立失敗」卻不知原因
        if (aeo.touched && isUndefinedColumn(error)) {
          res.status(503).json({ error: AEO_MIGRATION_HINT });
          return;
        }
        throw error;
      }

      // 拿到 article_id 後，把封面／橫幅／內文插圖從 temp 搬到 `{article_id}/`
      if (data?.article_id) {
        try {
          const finalized: Record<string, unknown> = {};

          const cover = await finalizeImageUrl({
            entity: "article",
            entityKey: data.article_id,
            url: data.article_thumbnail_url as string | null,
            kind: "cover",
          });
          if (cover !== data.article_thumbnail_url) {
            finalized.article_thumbnail_url = cover;
          }

          const banner = await finalizeImageUrl({
            entity: "article",
            entityKey: data.article_id,
            url: data.article_banner_url as string | null,
            kind: "banner",
          });
          if (banner !== data.article_banner_url) {
            finalized.article_banner_url = banner;
          }

          const html = await finalizeHtmlImages({
            entity: "article",
            entityKey: data.article_id,
            html: data.article_content as string | null,
          });
          if (html !== data.article_content) finalized.article_content = html;

          if (Object.keys(finalized).length > 0) {
            const set = patchSet(finalized, ARTICLE_FINALIZE_COLS, 2);
            if (set) {
              try {
                await db.query(`UPDATE articles SET ${set.sql} WHERE article_id = $1`, [data.article_id, ...set.values]);
              } catch {
                // 原程式不看這個 update 的 error,照樣把搬好的網址回給前端
              }
            }
            Object.assign(data, finalized);
          }
        } catch (imgErr) {
          logger.error("文章圖片 finalize 失敗", imgErr, {
            articleId: data.article_id,
          });
        }
      }

      fillMissingFields(data as Record<string, unknown>, ARTICLE_AEO_FIELDS);

      // 新發布 → 通知 IndexNow（最多等 1.5 秒，失敗不影響結果）
      if (data?.status === "published") {
        await pingIndexNowBounded([
          articleUrl(data.article_slug, data.article_id),
          sitemapUrl(),
        ]);
      }

      res.json(data);
    } catch (err) {
      logger.error("Create article error:", err);
      res.status(dbErrorStatus(err)).json({ error: "建立文章失敗" });
    }
  },
);

/**
 * 更新文章（管理員）
 * @route PUT /api/articles/:id
 */
router.put(
  "/:id",
  authenticateToken,
  requireAdmin,
  async (req: Request, res: Response): Promise<void> => {
    try {
      const { id } = req.params;
      const {
        title,
        slug,
        description,
        content,
        thumbnailUrl,
        bannerUrl,
        keywords,
        category,
        status,
        isFeatured,
      } = req.body;

      if (thumbnailUrl !== undefined && !isAllowedImageUrl(thumbnailUrl)) {
        res.status(400).json({ error: imageUrlErrorMessage("文章封面") });
        return;
      }
      if (bannerUrl !== undefined && !isAllowedImageUrl(bannerUrl)) {
        res.status(400).json({ error: imageUrlErrorMessage("文章橫幅") });
        return;
      }

      // AEO 答案區塊（041 欄位）
      const aeo = parseAeoFields(req.body, "article");
      if (aeo.error) {
        res.status(400).json({ error: aeo.error });
        return;
      }

      // 取得現有文章狀態 + 舊圖片值（更新成功後才拿來刪舊檔）
      // 原程式不看 error(查不到 / id 格式錯 → existing = null,照常往下走)
      const existing = await badInputAsNull(
        db.maybeOne<{
          status: string | null;
          published_at: string | null;
          article_slug: string | null;
          article_thumbnail_url: string | null;
          article_banner_url: string | null;
          article_content: string | null;
        }>(
          `SELECT status, published_at, article_slug, article_thumbnail_url, article_banner_url, article_content
             FROM articles WHERE article_id = $1`,
          [id],
        ),
      );

      const updateData: Record<string, unknown> = {};

      if (title !== undefined) updateData.article_title = title;
      if (slug !== undefined) updateData.article_slug = slug;
      if (description !== undefined)
        updateData.article_description = description;
      if (content !== undefined) {
        updateData.article_content = await finalizeHtmlImages({
          entity: "article",
          entityKey: String(id),
          html: content,
        });
      }
      if (thumbnailUrl !== undefined) {
        updateData.article_thumbnail_url = await finalizeImageUrl({
          entity: "article",
          entityKey: String(id),
          url: thumbnailUrl,
          kind: "cover",
        });
      }
      if (bannerUrl !== undefined) {
        updateData.article_banner_url = await finalizeImageUrl({
          entity: "article",
          entityKey: String(id),
          url: bannerUrl,
          kind: "banner",
        });
      }
      if (keywords !== undefined) updateData.article_keywords = keywords;
      if (category !== undefined) updateData.article_category = category;
      if (status !== undefined) updateData.status = status;
      if (isFeatured !== undefined) updateData.is_featured = isFeatured;
      Object.assign(updateData, aeo.updates);

      // 如果狀態從非發布變為發布，設定發布時間
      if (
        status === "published" &&
        existing?.status !== "published" &&
        !existing?.published_at
      ) {
        updateData.published_at = new Date().toISOString();
      }

      // jsonb 欄位包 db.json()(updateData 本身不動,後面清圖還要用原值)
      const patch: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(updateData)) patch[k] = ARTICLE_JSONB_COLS.has(k) ? aeoParam(k, v) : v;

      let data: Record<string, unknown> & { status?: string | null; article_slug?: string | null; article_id?: number };
      try {
        // 空 PATCH / 0 列 → 舊程式 single() 報 PGRST116 → 500;db.one 0 列同樣 throw → 500
        const set = patchSet(patch, ARTICLE_PATCH_COLS, 2);
        if (!set) throw new EmptyPatchError("articles 更新:沒有任何欄位");
        data = await db.one(`UPDATE articles SET ${set.sql} WHERE article_id = $1 RETURNING *`, [id, ...set.values]);
      } catch (error) {
        // 041 還沒貼就送了 AEO 欄位 → 明確 503（其餘欄位未寫入，業主貼完 SQL 再存一次即可）
        if (aeo.touched && isUndefinedColumn(error)) {
          res.status(503).json({ error: AEO_MIGRATION_HINT });
          return;
        }
        throw error;
      }

      // DB 更新成功才刪舊檔（含內文被移除的插圖）
      try {
        if (updateData.article_thumbnail_url !== undefined) {
          await replaceCleanup(
            existing?.article_thumbnail_url,
            updateData.article_thumbnail_url,
          );
        }
        if (updateData.article_banner_url !== undefined) {
          await replaceCleanup(
            existing?.article_banner_url,
            updateData.article_banner_url,
          );
        }
        if (updateData.article_content !== undefined) {
          await replaceHtmlCleanup(
            existing?.article_content,
            updateData.article_content,
          );
        }
      } catch (imgErr) {
        // 舊檔沒刪掉不影響資料正確性，cron 孤兒掃描會補刀
        logger.error("文章舊圖清理失敗", imgErr, { articleId: id });
      }

      fillMissingFields(data as Record<string, unknown>, ARTICLE_AEO_FIELDS);

      // 發布 / 更新已發布 / 下架 都要通知 IndexNow（下架也要讓引擎回頭重抓）
      const wasPublished = existing?.status === "published";
      const nowPublished = (data?.status ?? existing?.status) === "published";
      if (wasPublished || nowPublished) {
        await pingIndexNowBounded([
          articleUrl(
            data?.article_slug ?? existing?.article_slug,
            data?.article_id ?? id,
          ),
          sitemapUrl(),
        ]);
      }

      res.json(data);
    } catch (err) {
      logger.error("Update article error:", err);
      res.status(dbErrorStatus(err)).json({ error: "更新文章失敗" });
    }
  },
);

/**
 * 刪除文章（軟刪除，管理員）
 * @route DELETE /api/articles/:id
 */
router.delete(
  "/:id",
  authenticateToken,
  requireAdmin,
  async (req: Request, res: Response): Promise<void> => {
    try {
      const { id } = req.params;

      // 先取 slug/status：刪掉後就查不到，IndexNow 需要知道要讓引擎重抓哪個 URL
      // 原程式不看 error(查不到 / id 格式錯 → existing = null)
      const existing = await badInputAsNull(
        db.maybeOne<{ article_slug: string | null; status: string | null }>(
          `SELECT article_slug, status FROM articles WHERE article_id = $1`,
          [id],
        ),
      );

      await db.query(`UPDATE articles SET deleted_at = $2 WHERE article_id = $1`, [id, new Date().toISOString()]);

      // 下架：通知引擎回頭重抓（會抓到 404 而移除索引）
      if (existing?.status === "published") {
        await pingIndexNowBounded([
          articleUrl(existing.article_slug, id),
          sitemapUrl(),
        ]);
      }

      res.json({ message: "文章已刪除" });
    } catch (err) {
      logger.error("Delete article error:", err);
      res.status(dbErrorStatus(err)).json({ error: "刪除文章失敗" });
    }
  },
);

/**
 * 管理留言可見性（管理員）
 * @route PUT /api/articles/comments/:commentId/visibility
 */
router.put(
  "/comments/:commentId/visibility",
  authenticateToken,
  requireAdmin,
  async (req: Request, res: Response): Promise<void> => {
    try {
      const { commentId } = req.params;
      const { isVisible } = req.body;

      // isVisible 沒給 → 原本 supabase-js 丟掉該鍵 = 空 PATCH → single() PGRST116 → 500
      const set = patchSet({ is_visible: isVisible }, ["is_visible"], 2);
      if (!set) throw new EmptyPatchError("article_comments 更新:沒有任何欄位");
      const data = await db.one<Record<string, unknown> & { article_id: number }>(
        `UPDATE article_comments SET ${set.sql} WHERE comment_id = $1 RETURNING *`,
        [commentId, ...set.values],
      );

      // 更新文章留言數
      if (data?.article_id) {
        await updateArticleCommentCount(data.article_id);
      }

      res.json(data);
    } catch (err) {
      logger.error("Update comment visibility error:", err);
      res.status(dbErrorStatus(err)).json({ error: "更新留言失敗" });
    }
  },
);

// ===== 輔助函數 =====


/**
 * 更新文章評分統計
 */
async function updateArticleRatingStats(articleId: number): Promise<void> {
  // 原程式兩條都不看 error:統計更新失敗不影響評分本身的回應
  let data: { rating: number }[] | null = null;
  try {
    data = await db.many<{ rating: number }>(`SELECT rating FROM article_ratings WHERE article_id = $1`, [articleId]);
  } catch (e) {
    logger.warn("文章評分統計讀取失敗", { articleId, message: e instanceof Error ? e.message : String(e) });
  }

  if (data && data.length > 0) {
    const sum = data.reduce(
      (acc: number, r: { rating: number }) => acc + r.rating,
      0,
    );
    const avg = sum / data.length;

    try {
      await db.query(`UPDATE articles SET rating_average = $2, rating_count = $3 WHERE article_id = $1`, [
        articleId,
        Math.round(avg * 100) / 100,
        data.length,
      ]);
    } catch (e) {
      logger.warn("文章評分統計更新失敗", { articleId, message: e instanceof Error ? e.message : String(e) });
    }
  }
}

/**
 * 更新文章留言數
 */
async function updateArticleCommentCount(articleId: number): Promise<void> {
  // 原程式兩條都不看 error:count 失敗 → 當 0 照寫(同舊行為),update 失敗 → 略過
  let count = 0;
  try {
    count = await db.count(
      `SELECT count(*) FROM article_comments WHERE article_id = $1 AND is_visible = true AND deleted_at IS NULL`,
      [articleId],
    );
  } catch (e) {
    logger.warn("文章留言數讀取失敗", { articleId, message: e instanceof Error ? e.message : String(e) });
  }

  try {
    await db.query(`UPDATE articles SET comment_count = $2 WHERE article_id = $1`, [articleId, count || 0]);
  } catch (e) {
    logger.warn("文章留言數更新失敗", { articleId, message: e instanceof Error ? e.message : String(e) });
  }
}

/**
 * 生成 slug
 */
function generateSlug(title: string): string {
  return title
    .toLowerCase()
    .replace(/[^\w\s\u4e00-\u9fff-]/g, "")
    .replace(/\s+/g, "-")
    .slice(0, 100);
}

export default router;
