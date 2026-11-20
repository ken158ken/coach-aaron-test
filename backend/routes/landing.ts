/**
 * @fileoverview Landing Page 模板 & 專案路由
 *
 * 公開路由（無需登入）：
 *   GET /api/landing/templates          — 模板列表（page_kind / tags 篩選）
 *   GET /api/landing/templates/:id      — 單一模板 + sections + fields
 *   GET /api/landing/projects/slug/:slug — 已發布專案（by custom_slug）
 *   POST /api/landing/leads             — LP 表單報名（限流 + 蜜罐，寫入 lp_leads 並寄信通知）
 *
 * 管理員路由（需 requireAdmin）：
 *   GET    /api/landing/projects         — 所有專案列表
 *   POST   /api/landing/projects         — 建立新專案
 *   GET    /api/landing/projects/:id     — 單一專案（含解析後欄位值）
 *   PUT    /api/landing/projects/:id     — 更新專案基本資料
 *   PUT    /api/landing/projects/:id/fields — 批次更新欄位覆寫值
 *   DELETE /api/landing/projects/:id     — 刪除專案
 */

import express, { Request, Response, Router } from "express";
import rateLimit from "express-rate-limit";
import multer from "multer";
import sharp from "sharp";
import { supabaseAdmin } from "../config/supabase.js"; // 只剩 Storage(lp-images)用;查詢一律走 db
import { db, patchSet, rangeToLimit, likePattern, badInputAsNull } from "../db/index.js";
import { authenticateToken, requireAdmin, optionalAuth } from "../middleware/auth.js";
import { sanitizeId, sanitizeSearchQuery } from "../utils/sanitizer.js";
import { logger } from "../utils/logger.js";
import { IMAGE_BUCKETS, deleteFolder } from "../utils/imageStorage.js";

/** LP 專案圖片 bucket（常數集中在 utils/imageStorage.ts） */
const LP_IMAGE_BUCKET = IMAGE_BUCKETS.LANDING;

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024 }, // 5 MB
  fileFilter: (_req, file, cb) => {
    const ok = ["image/jpeg", "image/png", "image/webp", "image/gif"].includes(file.mimetype);
    cb(null, ok);
  },
});

const router: Router = express.Router();

// ─────────────────────────────────────────────────────────────
// 輔助：統一錯誤回應
// ─────────────────────────────────────────────────────────────
function sendError(res: Response, status: number, message: string): void {
  res.status(status).json({ error: message });
}

/**
 * 查詢字串的值 → 與 supabase-js `.eq(c, v)` 相同的字串(陣列 `?a=x&a=y` 會被它串成 "x,y")。
 */
function qstr(v: unknown): string {
  return String(v);
}

/**
 * 原程式 `Number(x)` 放進 insert 物件:supabase-js 以 JSON 送出,NaN / Infinity 會變成 null。
 * 改成參數時照樣轉成 null,行為才一致。
 */
function jsonNumber(n: number): number | null {
  return Number.isFinite(n) ? n : null;
}

/** 模板列表的 WHERE($1 page_kind、$2 animation、$3 featured、$4 tag 陣列);資料與 count 共用 */
const TEMPLATE_LIST_WHERE = `is_active = true
        AND ($1::text IS NULL OR page_kind = $1)
        AND ($2::text IS NULL OR animation_type = $2)
        AND ($3::boolean IS NULL OR is_featured = $3)
        AND ($4::text[] IS NULL OR category_tags @> $4::text[])`;

/** 專案列表的 WHERE($1 status);資料與 count 共用 */
const PROJECT_LIST_WHERE = `($1::text IS NULL OR p.status = $1)`;

/** 已發布清單的 WHERE;資料與 count 共用 */
const PUBLISHED_PROJECTS_WHERE = `status = 'published' AND custom_slug IS NOT NULL`;

/** 名單列表的 WHERE($1 status、$2 搜尋樣式);資料與 count 共用 */
const LEAD_LIST_WHERE = `($1::text IS NULL OR status = $1)
          AND ($2::text IS NULL OR name ILIKE $2 OR phone ILIKE $2 OR email ILIKE $2)`;

// ─────────────────────────────────────────────────────────────
// 公開 API
// ─────────────────────────────────────────────────────────────

/**
 * GET /api/landing/templates
 * 模板列表，支援篩選與分頁
 *
 * Query params:
 *   page_kind   — 'brand_narrative' | 'product_shop' | 'pricing' | 'lead_gen'
 *   tag         — 單一 category_tags 值（包含比對）
 *   animation   — animation_type 篩選
 *   featured    — '1' → 只取 is_featured=true
 *   page        — 頁碼（從 1 開始，預設 1）
 *   limit       — 每頁筆數（最大 100，預設 24）
 */
router.get("/templates", async (req: Request, res: Response): Promise<void> => {
  try {
    const { page_kind, tag, animation, featured } = req.query;
    const page  = Math.max(1, parseInt(req.query.page as string) || 1);
    const limit = Math.min(100, Math.max(1, parseInt(req.query.limit as string) || 24));
    const from  = (page - 1) * limit;
    const to    = from + limit - 1;

    const { limit: take, offset: skip } = rangeToLimit(from, to);
    const params = [
      page_kind ? qstr(page_kind) : null,
      animation ? qstr(animation) : null,
      featured === "1" ? true : null,
      // .contains("category_tags", [tag]);重複的 ?tag=a&tag=b 在 supabase-js 會變成 {a,b} → 攤平成兩個元素
      tag ? ([] as unknown[]).concat(tag).map(String) : null,
    ];
    const [data, count] = await Promise.all([
      db.many(
        `SELECT id, template_code, template_slug, page_kind, category_tags,
                page_layout, animation_type, brand_name, html_title,
                thumbnail_url, preview_url, jsx_component_key, color_vars,
                is_featured, sort_order, is_active
           FROM lp_templates
          WHERE ${TEMPLATE_LIST_WHERE}
          ORDER BY sort_order ASC, id ASC
          LIMIT $5 OFFSET $6`,
        [...params, take, skip],
      ),
      db.count(`SELECT count(*) FROM lp_templates WHERE ${TEMPLATE_LIST_WHERE}`, params),
    ]);

    res.json({
      data:       data,
      total:      count ?? 0,
      page,
      limit,
      totalPages: Math.ceil((count ?? 0) / limit),
    });
  } catch (err) {
    logger.error("landing templates 列表失敗", err);
    sendError(res, 500, "無法取得模板列表");
  }
});


/**
 * GET /api/landing/templates/:id
 * 單一模板，含所有 sections 和 fields（不含 options，options 另行按需取得）
 *
 * Query params:
 *   include_options — '1' → 同時回傳 field_options（資料量較大）
 */
router.get("/templates/:id", async (req: Request, res: Response): Promise<void> => {
  const { isValid, numericValue, errorMessage } = sanitizeId(req.params.id, "id");
  if (!isValid) { sendError(res, 400, errorMessage!); return; }

  try {
    const template = await badInputAsNull(
      db.maybeOne(`SELECT * FROM lp_templates WHERE id = $1 AND is_active = true`, [numericValue]),
    );

    if (!template) { sendError(res, 404, "找不到此模板"); return; }

    // sections（排序後回傳）
    const sections = await db.many(
      `SELECT * FROM lp_template_sections WHERE template_id = $1 ORDER BY sort_order ASC`,
      [numericValue],
    );

    // fields（含 section_id 對應）
    const fields = await db.many<{ id: number }>(
      `SELECT * FROM lp_template_fields WHERE template_id = $1 AND is_visible = true ORDER BY sort_order ASC`,
      [numericValue],
    );

    // 若要求同時回傳 options
    let options: unknown[] = [];
    if (req.query.include_options === "1" && fields && fields.length > 0) {
      const fieldIds = fields.map((f: { id: number }) => f.id);
      options = await db.many(
        `SELECT * FROM lp_template_field_options WHERE field_id = ANY($1::bigint[]) ORDER BY sort_order ASC`,
        [fieldIds],
      );
    }

    res.json({ template, sections: sections ?? [], fields: fields ?? [], options });
  } catch (err) {
    logger.error("landing template 詳情失敗", err);
    sendError(res, 500, "無法取得模板詳情");
  }
});


/**
 * GET /api/landing/projects/slug/:slug
 * 已發布專案（前端公開頁面用，by custom_slug）
 */
router.get("/projects/slug/:slug", async (req: Request, res: Response): Promise<void> => {
  const slug = String(req.params.slug || "").trim().slice(0, 255);
  if (!slug) { sendError(res, 400, "slug 不可為空"); return; }

  try {
    // 主查詢：不 join lp_template_variants（避免 migration 023 未跑時整個 query 壞掉）
    // lp_templates 是多對一(lp_projects.template_id → lp_templates.id),規範 §5.5
    const project = await badInputAsNull(
      db.maybeOne<Record<string, unknown> & { id: number; lp_templates: Record<string, unknown> | null }>(
        `SELECT p.*,
                (SELECT to_jsonb(x) FROM (
                   SELECT lp_templates.template_code, lp_templates.jsx_component_key,
                          lp_templates.color_vars, lp_templates.animation_type
                     FROM lp_templates WHERE lp_templates.id = p.template_id
                 ) x) AS lp_templates
           FROM lp_projects p
          WHERE p.custom_slug = $1 AND p.status = 'published'`,
        [slug],
      ),
    );

    if (!project) { sendError(res, 404, "找不到此頁面"); return; }

    // 若 project 有 variant_id，另外查 variant color_vars 並合併
    // 用 try-catch 包住，確保 migration 023 未跑時不影響主流程
    const variantId = (project as Record<string, unknown>).variant_id as number | null;
    if (variantId && project.lp_templates) {
      try {
        const variant = await db.maybeOne<{ color_vars: unknown }>(
          `SELECT color_vars FROM lp_template_variants WHERE id = $1`,
          [variantId],
        );
        if (variant?.color_vars) {
          (project.lp_templates as { color_vars: Record<string, string> }).color_vars = {
            ...(project.lp_templates as { color_vars: Record<string, string> }).color_vars,
            ...(variant.color_vars as Record<string, string>),
          };
        }
      } catch {
        // variant 表未建立或查詢失敗，略過，不影響頁面顯示
      }
    }

    // 解析後的欄位值（用 view）
    const resolvedFields = await db.many(
      `SELECT * FROM vw_lp_project_resolved_fields WHERE project_id = $1 ORDER BY field_sort_order ASC`,
      [project.id],
    );

    res.json({ project, resolvedFields });
  } catch (err) {
    logger.error("landing project slug 查詢失敗", err);
    sendError(res, 500, "無法取得頁面資料");
  }
});


// ─────────────────────────────────────────────────────────────
// 管理員 API（requireAdmin）
// ─────────────────────────────────────────────────────────────

/**
 * GET /api/landing/projects
 * 所有專案列表（含草稿）
 */
router.get("/projects", authenticateToken, requireAdmin, async (req: Request, res: Response): Promise<void> => {
  try {
    const page  = Math.max(1, parseInt(req.query.page as string) || 1);
    const limit = Math.min(100, Math.max(1, parseInt(req.query.limit as string) || 20));
    const from  = (page - 1) * limit;
    const to    = from + limit - 1;
    const status = req.query.status as string | undefined;

    const { limit: take, offset: skip } = rangeToLimit(from, to);
    const params = [status ? qstr(status) : null];
    const [data, count] = await Promise.all([
      db.many(
        `SELECT p.id, p.project_code, p.project_name, p.customer_name, p.status,
                p.custom_slug, p.published_at, p.created_at, p.updated_at,
                (SELECT to_jsonb(x) FROM (
                   SELECT lp_templates.template_code, lp_templates.template_slug, lp_templates.thumbnail_url
                     FROM lp_templates WHERE lp_templates.id = p.template_id
                 ) x) AS lp_templates
           FROM lp_projects p
          WHERE ${PROJECT_LIST_WHERE}
          ORDER BY p.updated_at DESC
          LIMIT $2 OFFSET $3`,
        [...params, take, skip],
      ),
      db.count(`SELECT count(*) FROM lp_projects p WHERE ${PROJECT_LIST_WHERE}`, params),
    ]);

    res.json({
      data:       data,
      total:      count ?? 0,
      page,
      limit,
      totalPages: Math.ceil((count ?? 0) / limit),
    });
  } catch (err) {
    logger.error("landing projects 列表失敗", err);
    sendError(res, 500, "無法取得專案列表");
  }
});


/**
 * POST /api/landing/projects
 * 建立新專案
 *
 * Body: { template_id, project_name, customer_name?, locale?, custom_slug?, ... }
 */
router.post("/projects", authenticateToken, requireAdmin, async (req: Request, res: Response): Promise<void> => {
  const {
    template_id,
    project_name,
    customer_name,
    course_id,
    locale,
    custom_slug,
    seo_title,
    seo_description,
    seo_keywords,
    og_title,
    og_description,
    hero_image_url,
    logo_url,
    og_image_url,
    favicon_url,
    settings_json,
  } = req.body;

  if (!template_id || !project_name) {
    sendError(res, 400, "template_id 與 project_name 為必填");
    return;
  }

  // 驗證 template 存在
  // 0 列 / 壞輸入(Number("abc") = NaN → 22P02)→ 404(同舊的 if (tmplErr || !tmpl))
  const tmpl = await badInputAsNull(
    db.maybeOne(`SELECT id FROM lp_templates WHERE id = $1 AND is_active = true`, [Number(template_id)]),
  );

  if (!tmpl) {
    sendError(res, 404, "找不到此模板");
    return;
  }

  // 自動產生唯一 project_code（LP_YYYYMMDD_XXXX）
  const datePart = new Date().toISOString().slice(0, 10).replace(/-/g, "");
  const randPart = Math.random().toString(36).slice(2, 6).toUpperCase();
  const project_code = `LP_${datePart}_${randPart}`;

  try {
    const data = await db.one(
      `INSERT INTO lp_projects (template_id, project_code, project_name, customer_name, course_id, locale,
         custom_slug, seo_title, seo_description, seo_keywords, og_title, og_description,
         hero_image_url, logo_url, og_image_url, favicon_url, settings_json, status)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::text[], $11, $12, $13, $14, $15, $16, $17::jsonb, 'draft')
       RETURNING *`,
      [
        jsonNumber(Number(template_id)),
        project_code,
        String(project_name).trim().slice(0, 255),
        customer_name  ? String(customer_name).trim().slice(0, 255)  : null,
        course_id      ? jsonNumber(Number(course_id)) : null,
        locale         ? String(locale).slice(0, 16) : "zh-Hant",
        custom_slug    ? String(custom_slug).trim().slice(0, 255).toLowerCase() : null,
        seo_title      || null,
        seo_description || null,
        Array.isArray(seo_keywords) ? seo_keywords : [],
        og_title       || null,
        og_description || null,
        hero_image_url || null,
        logo_url       || null,
        og_image_url   || null,
        favicon_url    || null,
        db.json(settings_json  || {}),
      ],
    );

    logger.info("建立 LP 專案", { project_code, template_id, admin: req.user?.email });
    res.status(201).json(data);
  } catch (err) {
    logger.error("建立 LP 專案失敗", err);
    sendError(res, 500, "建立專案失敗");
  }
});


/**
 * GET /api/landing/projects/published
 * 已發布頁面清單（公開，無需登入）
 * 回傳: { data: [...], total: number }
 */
router.get("/projects/published", async (req: Request, res: Response): Promise<void> => {
  try {
    const [data, count] = await Promise.all([
      db.many(
        `SELECT id, project_name, custom_slug, seo_title, seo_description, published_at, updated_at
           FROM lp_projects
          WHERE ${PUBLISHED_PROJECTS_WHERE}
          ORDER BY published_at DESC
          LIMIT 50`,
      ),
      db.count(`SELECT count(*) FROM lp_projects WHERE ${PUBLISHED_PROJECTS_WHERE}`),
    ]);

    res.json({ data, total: count });
  } catch (err) {
    logger.error("landing published projects 列表失敗", err);
    sendError(res, 500, "無法取得頁面列表");
  }
});


/**
 * GET /api/landing/projects/:id
 * 單一專案詳情（含解析後欄位值）
 */
router.get("/projects/:id", authenticateToken, requireAdmin, async (req: Request, res: Response): Promise<void> => {
  const { isValid, numericValue, errorMessage } = sanitizeId(req.params.id, "id");
  if (!isValid) { sendError(res, 400, errorMessage!); return; }

  try {
    const project = await badInputAsNull(
      db.maybeOne(
        `SELECT p.*,
                (SELECT to_jsonb(x) FROM (
                   SELECT lp_templates.* FROM lp_templates WHERE lp_templates.id = p.template_id
                 ) x) AS lp_templates
           FROM lp_projects p
          WHERE p.id = $1`,
        [numericValue],
      ),
    );

    if (!project) { sendError(res, 404, "找不到此專案"); return; }

    // 解析後的欄位值（用 view）
    const resolvedFields = await db.many(
      `SELECT * FROM vw_lp_project_resolved_fields WHERE project_id = $1 ORDER BY field_sort_order ASC`,
      [numericValue],
    );

    res.json({ project, resolvedFields });
  } catch (err) {
    logger.error("landing project 詳情失敗", err);
    sendError(res, 500, "無法取得專案詳情");
  }
});


/**
 * PUT /api/landing/projects/:id
 * 更新專案基本資料（不含欄位覆寫值）
 */
router.put("/projects/:id", authenticateToken, requireAdmin, async (req: Request, res: Response): Promise<void> => {
  const { isValid, numericValue, errorMessage } = sanitizeId(req.params.id, "id");
  if (!isValid) { sendError(res, 400, errorMessage!); return; }

  const ALLOWED_FIELDS = [
    "project_name", "customer_name", "course_id", "locale",
    "custom_slug", "status", "published_at", "expires_at",
    "seo_title", "seo_description", "seo_keywords",
    "og_title", "og_description",
    "hero_image_url", "logo_url", "og_image_url", "favicon_url",
    "settings_json",
    "variant_id",
  ] as const;

  const VALID_STATUSES = ["draft", "review", "published", "archived"];

  // 只取允許的欄位
  const updates: Record<string, unknown> = {};
  for (const key of ALLOWED_FIELDS) {
    if (key in req.body) updates[key] = req.body[key];
  }

  if (updates.status && !VALID_STATUSES.includes(updates.status as string)) {
    sendError(res, 400, "status 值無效");
    return;
  }

  // 發布時自動填入 published_at
  if (updates.status === "published" && !updates.published_at) {
    updates.published_at = new Date().toISOString();
  }

  if (Object.keys(updates).length === 0) {
    sendError(res, 400, "沒有可更新的欄位");
    return;
  }

  try {
    // settings_json 是 jsonb → 包 db.json();null 照寫 SQL NULL(NOT NULL → 23502,同舊行為)
    const patch: Record<string, unknown> = { ...updates };
    if (patch.settings_json !== undefined && patch.settings_json !== null) patch.settings_json = db.json(patch.settings_json);
    const set = patchSet(patch, ALLOWED_FIELDS, 2);
    if (!set) throw new Error("lp_projects 更新:沒有任何欄位");
    // 0 列 → 舊程式 single() 報 PGRST116 → 500(下面的 404 分支原本就到不了);db.one 0 列同樣 throw → 500
    const data = await db.one(
      `WITH p AS (
         UPDATE lp_projects SET ${set.sql} WHERE id = $1 RETURNING *
       )
       SELECT p.*,
              (SELECT to_jsonb(x) FROM (
                 SELECT lp_templates.template_code, lp_templates.template_slug, lp_templates.thumbnail_url
                   FROM lp_templates WHERE lp_templates.id = p.template_id
               ) x) AS lp_templates
         FROM p`,
      [numericValue, ...set.values],
    );
    if (!data) { sendError(res, 404, "找不到此專案"); return; }

    logger.info("更新 LP 專案", { id: numericValue, fields: Object.keys(updates), admin: req.user?.email });
    res.json(data);
  } catch (err) {
    logger.error("更新 LP 專案失敗", err);
    sendError(res, 500, "更新專案失敗");
  }
});


/**
 * PUT /api/landing/projects/:id/fields
 * 批次更新（upsert）欄位覆寫值
 *
 * Body: { values: Array<{ field_id, value_text?, value_json?, cloudinary_url?, cloudinary_public_id?, sort_order? }> }
 */
router.put(
  "/projects/:id/fields",
  authenticateToken,
  requireAdmin,
  async (req: Request, res: Response): Promise<void> => {
    const { isValid, numericValue, errorMessage } = sanitizeId(req.params.id, "id");
    if (!isValid) { sendError(res, 400, errorMessage!); return; }

    const values: unknown[] = req.body.values;
    if (!Array.isArray(values) || values.length === 0) {
      sendError(res, 400, "values 必須是非空陣列");
      return;
    }

    // 確認專案存在
    // 這段在 try 外(同原程式):查詢失敗 → 交給 Express 錯誤處理
    const proj = await badInputAsNull(db.maybeOne(`SELECT id FROM lp_projects WHERE id = $1`, [numericValue]));

    if (!proj) { sendError(res, 404, "找不到此專案"); return; }

    // 建立 upsert rows
    const rows = values
      .filter((v): v is Record<string, unknown> => typeof v === "object" && v !== null && "field_id" in v)
      .map((v) => ({
        project_id:          numericValue,
        field_id:            Number(v.field_id),
        value_text:          v.value_text          != null ? String(v.value_text) : null,
        value_json:          v.value_json           != null ? v.value_json        : {},
        cloudinary_url:      v.cloudinary_url       != null ? String(v.cloudinary_url)       : null,
        cloudinary_public_id: v.cloudinary_public_id != null ? String(v.cloudinary_public_id) : null,
        sort_order:          Number(v.sort_order)   || 0,
        updated_by:          req.user?.email        || null,
      }));

    if (rows.length === 0) {
      sendError(res, 400, "沒有有效的欄位值");
      return;
    }

    try {
      // 陣列 upsert(規範 §6.1 / §6.3):json_populate_recordset 轉型(NaN 經 JSON 變 null,同 supabase-js)
      const data = await db.many(
        `INSERT INTO lp_project_field_values
           (project_id, field_id, value_text, value_json, cloudinary_url, cloudinary_public_id, sort_order, updated_by)
         SELECT project_id, field_id, value_text, value_json, cloudinary_url, cloudinary_public_id, sort_order, updated_by
           FROM json_populate_recordset(null::lp_project_field_values, $1::json)
         ON CONFLICT (project_id, field_id, sort_order) DO UPDATE
           SET project_id = EXCLUDED.project_id, field_id = EXCLUDED.field_id, value_text = EXCLUDED.value_text,
               value_json = EXCLUDED.value_json, cloudinary_url = EXCLUDED.cloudinary_url,
               cloudinary_public_id = EXCLUDED.cloudinary_public_id, sort_order = EXCLUDED.sort_order,
               updated_by = EXCLUDED.updated_by
         RETURNING *`,
        [db.json(rows)],
      );

      logger.info("更新 LP 專案欄位值", { project_id: numericValue, count: rows.length, admin: req.user?.email });
      res.json({ updated: data?.length ?? 0, data: data ?? [] });
    } catch (err) {
      logger.error("更新 LP 專案欄位值失敗", err);
      sendError(res, 500, "更新欄位值失敗");
    }
  },
);


/**
 * DELETE /api/landing/projects/:id
 * 刪除專案（CASCADE 會同步清除 field_values）
 */
router.delete("/projects/:id", authenticateToken, requireAdmin, async (req: Request, res: Response): Promise<void> => {
  const { isValid, numericValue, errorMessage } = sanitizeId(req.params.id, "id");
  if (!isValid) { sendError(res, 400, errorMessage!); return; }

  try {
    await db.query(`DELETE FROM lp_projects WHERE id = $1`, [numericValue]);

    // 硬刪除 → 清掉 `lp-images/{projectId}/` 整個資料夾
    const removed = await deleteFolder(LP_IMAGE_BUCKET, String(numericValue));

    logger.info("刪除 LP 專案", {
      id: numericValue,
      imagesRemoved: removed,
      admin: req.user?.email,
    });
    res.json({ success: true });
  } catch (err) {
    logger.error("刪除 LP 專案失敗", err);
    sendError(res, 500, "刪除專案失敗");
  }
});

// ─────────────────────────────────────────────────────────────
// 樣式 Variant
// ─────────────────────────────────────────────────────────────

/**
 * GET /api/landing/templates/:id/variants
 * 取得某模板的所有樣式方案（公開）
 */
router.get("/templates/:id/variants", async (req: Request, res: Response): Promise<void> => {
  const { isValid, numericValue, errorMessage } = sanitizeId(req.params.id, "id");
  if (!isValid) { sendError(res, 400, errorMessage!); return; }

  try {
    const data = await db.many(
      `SELECT id, variant_key, label, label_en, color_vars, preview_thumbnail, is_default, sort_order
         FROM lp_template_variants
        WHERE template_id = $1
        ORDER BY sort_order ASC`,
      [numericValue],
    );
    res.json({ variants: data });
  } catch (err) {
    logger.error("取得 variant 失敗", err);
    sendError(res, 500, "取得樣式方案失敗");
  }
});

// ─────────────────────────────────────────────────────────────
// 圖片上傳（Landing Page 用）
// ─────────────────────────────────────────────────────────────

/**
 * POST /api/landing/projects/:id/images
 * 上傳圖片至 Supabase Storage lp-images bucket
 * Body: multipart/form-data, field name: "image"
 * Returns: { url, path }
 */
router.post(
  "/projects/:id/images",
  authenticateToken,
  requireAdmin,
  upload.single("image"),
  async (req: Request, res: Response): Promise<void> => {
    const { isValid, numericValue, errorMessage } = sanitizeId(req.params.id, "id");
    if (!isValid) { sendError(res, 400, errorMessage!); return; }

    if (!req.file) { sendError(res, 400, "請附上圖片檔案（field: image）"); return; }

    try {
      // 壓縮 → webp，max 1920px
      const webpBuffer = await sharp(req.file.buffer)
        .resize({ width: 1920, height: 1920, fit: "inside", withoutEnlargement: true })
        .webp({ quality: 85 })
        .toBuffer();

      const filename = `${numericValue}/${Date.now()}.webp`;

      const { error: uploadErr } = await supabaseAdmin.storage
        .from(LP_IMAGE_BUCKET)
        .upload(filename, webpBuffer, { contentType: "image/webp", upsert: false });

      if (uploadErr) throw uploadErr;

      const { data: publicData } = supabaseAdmin.storage
        .from(LP_IMAGE_BUCKET)
        .getPublicUrl(filename);

      logger.info("LP 圖片上傳成功", { projectId: numericValue, path: filename });
      res.json({ url: publicData.publicUrl, path: filename });
    } catch (err) {
      logger.error("LP 圖片上傳失敗", { error: (err as Error).message });
      sendError(res, 500, "圖片上傳失敗，請稍後再試");
    }
  },
);

/**
 * DELETE /api/landing/projects/:id/images
 * 刪除已上傳的圖片
 * Body: { path }
 */
router.delete(
  "/projects/:id/images",
  authenticateToken,
  requireAdmin,
  async (req: Request, res: Response): Promise<void> => {
    const path = String(req.body.path || "").trim();
    if (!path) { sendError(res, 400, "path 不可為空"); return; }
    // 基本安全：path 只允許 projectId/timestamp.webp 格式
    if (!/^\d+\/\d+\.webp$/.test(path)) {
      sendError(res, 400, "path 格式無效");
      return;
    }
    try {
      const { error } = await supabaseAdmin.storage.from(LP_IMAGE_BUCKET).remove([path]);
      if (error) throw error;
      res.json({ success: true });
    } catch (err) {
      logger.error("LP 圖片刪除失敗", err);
      sendError(res, 500, "圖片刪除失敗");
    }
  },
);

// ─────────────────────────────────────────────────────────────
// 公開 API：Landing Page 表單報名（lead）
// ─────────────────────────────────────────────────────────────

/** 報名表單限流：每 IP 15 分鐘 8 次 */
const leadLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 8,
  message: { error: "送出次數過多，請 15 分鐘後再試" },
});

/** 去除標籤與危險前綴，但保留換行（摘要是多行的） */
function cleanLine(input: unknown, max: number): string {
  return String(input ?? "")
    .replace(/<[^>]*>/g, "")
    .replace(/javascript:/gi, "")
    .replace(/vbscript:/gi, "")
    .replace(/on\w+\s*=/gi, "")
    .trim()
    .slice(0, max);
}

/**
 * POST /api/landing/leads
 * 公開端點：LP 版面的預約/報名表單送出。
 *
 * 完整答案以結構化 JSON 存進 lp_leads.answers，並同時寄信通知教練，
 * 兩條路徑任一成功即視為送出成功（不會有「假送出」）。
 */
router.post("/leads", leadLimiter, async (req: Request, res: Response) => {
  try {
    const body = req.body ?? {};

    // 蜜罐：機器人填了就靜默成功
    if (body.website || body.honeypot) {
      res.json({ success: true });
      return;
    }

    const name = cleanLine(body.name, 60);
    const phone = cleanLine(body.phone, 40);
    const email = cleanLine(body.email, 254);
    const summary = cleanLine(body.summary, 8000);

    if (!name || !phone) {
      sendError(res, 400, "請填寫姓名與聯絡電話");
      return;
    }
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) {
      sendError(res, 400, "電子信箱格式不正確");
      return;
    }

    const answers =
      body.answers && typeof body.answers === "object" && !Array.isArray(body.answers)
        ? (body.answers as Record<string, unknown>)
        : {};

    const projectId = Number(body.project_id);
    const row = {
      project_id: Number.isFinite(projectId) && projectId > 0 ? projectId : null,
      project_slug: cleanLine(body.project_slug, 255) || null,
      project_name: cleanLine(body.project_name, 255) || null,
      name,
      phone,
      email: email || null,
      line_id: cleanLine(body.line_id, 100) || null,
      instagram: cleanLine(body.instagram, 100) || null,
      answers,
      summary,
      status: "new",
    };

    // 1) 落地：寫入 lp_leads
    let stored = false;
    try {
      await db.query(
        `INSERT INTO lp_leads (project_id, project_slug, project_name, name, phone, email, line_id, instagram,
           answers, summary, status)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, $10, $11)`,
        [row.project_id, row.project_slug, row.project_name, row.name, row.phone, row.email, row.line_id,
          row.instagram, db.json(row.answers), row.summary, row.status],
      );
      stored = true;
    } catch (dbErr) {
      // 資料表尚未建立（migration 未套用）時不擋使用者，改由信件保底
      logger.error("lp_leads 寫入失敗", dbErr);
    }

    // 2) 通知：寄信給教練（附完整逐題答案）
    let mailed = false;
    const resendApiKey = process.env.RESEND_API_KEY;
    const coachEmail = process.env.COACH_EMAIL || "s330221@gmail.com";
    if (resendApiKey) {
      try {
        const esc = (s: string) =>
          s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
        const mailRes = await fetch("https://api.resend.com/emails", {
          method: "POST",
          headers: {
            Authorization: `Bearer ${resendApiKey}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            from: "Coach Aaron 網站 <onboarding@resend.dev>",
            to: [coachEmail],
            ...(email ? { reply_to: email } : {}),
            subject: `[LP 報名] ${row.project_name || "Landing Page"} - ${name}`,
            html:
              `<h2>新的 Landing Page 報名</h2>` +
              `<p><b>頁面：</b>${esc(row.project_name || "-")}` +
              (row.project_slug ? `（/page/${esc(row.project_slug)}）` : "") +
              `</p><hr/><pre style="white-space:pre-wrap;font-family:inherit;font-size:15px">${esc(summary)}</pre>`,
          }),
        });
        mailed = mailRes.ok;
        if (!mailRes.ok) logger.error("lead 通知信寄送失敗", await mailRes.text());
      } catch (mailErr) {
        logger.error("lead 通知信例外", mailErr);
      }
    }

    if (!stored && !mailed) {
      sendError(res, 500, "送出失敗，請稍後再試或直接用 LINE 聯繫");
      return;
    }

    res.json({ success: true, stored, mailed });
  } catch (err) {
    logger.error("LP lead 送出失敗", err);
    sendError(res, 500, "送出失敗，請稍後再試");
  }
});

// ─────────────────────────────────────────────────────────────
// 管理員 API：表單報名（lp_leads）管理
// ─────────────────────────────────────────────────────────────
//
// 教練後台檢視／處理 Landing Page 報名。全掛 requireAdmin、一律 supabaseAdmin。
// 路由順序：literal 前綴（/leads/stats）必須註冊在動態 `/leads/:id` 之前，
//           否則 stats 會被 :id 攔截。
//

/** lead 狀態白名單 */
const LEAD_STATUSES = [
  "new",
  "contacted",
  "booked",
  "closed",
  "spam",
] as const;
type LeadStatus = (typeof LEAD_STATUSES)[number];

/** 列表卡片用欄位（不含較大的 answers）*/
const LEAD_LIST_COLUMNS =
  "id, project_id, project_slug, project_name, name, phone, email, " +
  "line_id, instagram, summary, status, coach_note, created_at, updated_at";

const COACH_NOTE_MAX = 5000;

/**
 * GET /api/landing/leads
 * 報名列表（分頁 + 搜尋姓名/電話/email + status 篩選），依建立時間新→舊
 */
router.get(
  "/leads",
  authenticateToken,
  requireAdmin,
  async (req: Request, res: Response): Promise<void> => {
    try {
      const page = Math.max(1, parseInt(req.query.page as string) || 1);
      const limit = Math.min(100, Math.max(1, parseInt(req.query.limit as string) || 20));
      const from = (page - 1) * limit;
      const to = from + limit - 1;
      const statusFilter = String(req.query.status || "").trim();

      const { limit: take, offset: skip } = rangeToLimit(from, to);
      const safeSearch = sanitizeSearchQuery(req.query.search);
      const params = [
        statusFilter && (LEAD_STATUSES as readonly string[]).includes(statusFilter) ? statusFilter : null,
        safeSearch ? likePattern(safeSearch) : null,
      ];
      const [data, count] = await Promise.all([
        db.many(
          `SELECT ${LEAD_LIST_COLUMNS} FROM lp_leads
            WHERE ${LEAD_LIST_WHERE}
            ORDER BY created_at DESC
            LIMIT $3 OFFSET $4`,
          [...params, take, skip],
        ),
        db.count(`SELECT count(*) FROM lp_leads WHERE ${LEAD_LIST_WHERE}`, params),
      ]);

      res.json({
        data: data,
        total: count ?? 0,
        page,
        limit,
        totalPages: Math.ceil((count ?? 0) / limit),
      });
    } catch (err) {
      logger.error("取得報名列表失敗", err);
      sendError(res, 500, "無法取得報名列表");
    }
  },
);

/**
 * GET /api/landing/leads/stats
 * 各狀態計數（literal，須在 /leads/:id 之前）
 */
router.get(
  "/leads/stats",
  authenticateToken,
  requireAdmin,
  async (_req: Request, res: Response): Promise<void> => {
    try {
      const results = await Promise.all(
        LEAD_STATUSES.map(async (status) => {
          const count = await db.count(`SELECT count(*) FROM lp_leads WHERE status = $1`, [status]);
          return [status, count || 0] as const;
        }),
      );
      const total = await db.count(`SELECT count(*) FROM lp_leads`);

      const byStatus = Object.fromEntries(results) as Record<LeadStatus, number>;
      res.json({ total: total || 0, ...byStatus });
    } catch (err) {
      logger.error("取得報名統計失敗", err);
      sendError(res, 500, "無法取得報名統計");
    }
  },
);

/**
 * GET /api/landing/leads/:id
 * 單筆完整報名（含 answers / summary）
 */
router.get(
  "/leads/:id",
  authenticateToken,
  requireAdmin,
  async (req: Request, res: Response): Promise<void> => {
    const { isValid, numericValue, errorMessage } = sanitizeId(req.params.id, "id");
    if (!isValid) { sendError(res, 400, errorMessage!); return; }

    try {
      const data = await db.maybeOne(`SELECT * FROM lp_leads WHERE id = $1`, [numericValue]);
      if (!data) { sendError(res, 404, "找不到此報名"); return; }
      res.json(data);
    } catch (err) {
      logger.error("取得報名詳情失敗", err);
      sendError(res, 500, "無法取得報名詳情");
    }
  },
);

/**
 * PUT /api/landing/leads/:id/status
 * 切換處理狀態
 */
router.put(
  "/leads/:id/status",
  authenticateToken,
  requireAdmin,
  async (req: Request, res: Response): Promise<void> => {
    const { isValid, numericValue, errorMessage } = sanitizeId(req.params.id, "id");
    if (!isValid) { sendError(res, 400, errorMessage!); return; }

    const status = String(req.body.status || "");
    if (!(LEAD_STATUSES as readonly string[]).includes(status)) {
      sendError(res, 400, "狀態值無效");
      return;
    }

    try {
      const data = await db.maybeOne(
        `UPDATE lp_leads SET status = $2, updated_at = $3 WHERE id = $1 RETURNING id, status, updated_at`,
        [numericValue, status, new Date().toISOString()],
      );
      if (!data) { sendError(res, 404, "找不到此報名"); return; }
      res.json(data);
    } catch (err) {
      logger.error("切換報名狀態失敗", err);
      sendError(res, 500, "切換狀態失敗");
    }
  },
);

/**
 * PUT /api/landing/leads/:id/note
 * 更新教練備註（coach_note）
 */
router.put(
  "/leads/:id/note",
  authenticateToken,
  requireAdmin,
  async (req: Request, res: Response): Promise<void> => {
    const { isValid, numericValue, errorMessage } = sanitizeId(req.params.id, "id");
    if (!isValid) { sendError(res, 400, errorMessage!); return; }

    const note = String(req.body.coach_note ?? "").slice(0, COACH_NOTE_MAX);

    try {
      const data = await db.maybeOne(
        `UPDATE lp_leads SET coach_note = $2, updated_at = $3 WHERE id = $1 RETURNING id, coach_note, updated_at`,
        [numericValue, note || null, new Date().toISOString()],
      );
      if (!data) { sendError(res, 404, "找不到此報名"); return; }
      res.json(data);
    } catch (err) {
      logger.error("更新報名備註失敗", err);
      sendError(res, 500, "更新備註失敗");
    }
  },
);

/**
 * DELETE /api/landing/leads/:id
 * 刪除單筆報名
 */
router.delete(
  "/leads/:id",
  authenticateToken,
  requireAdmin,
  async (req: Request, res: Response): Promise<void> => {
    const { isValid, numericValue, errorMessage } = sanitizeId(req.params.id, "id");
    if (!isValid) { sendError(res, 400, errorMessage!); return; }

    try {
      // 原程式不看這條的 error(失敗 → existing = null → 404)
      const existing = await badInputAsNull(db.maybeOne(`SELECT id FROM lp_leads WHERE id = $1`, [numericValue]));
      if (!existing) { sendError(res, 404, "找不到此報名"); return; }

      await db.query(`DELETE FROM lp_leads WHERE id = $1`, [numericValue]);

      logger.info("刪除 LP 報名", { id: numericValue, admin: req.user?.email });
      res.json({ success: true });
    } catch (err) {
      logger.error("刪除報名失敗", err);
      sendError(res, 500, "刪除失敗");
    }
  },
);

export default router;
