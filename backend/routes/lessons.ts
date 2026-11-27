/**
 * @fileoverview 教學影片（Loom）路由
 *
 * 公開：
 *   GET    /api/lessons             — 列表（已發佈）
 *   GET    /api/lessons/:id         — 單筆 + 增加 view_count
 *
 * Admin（需 authenticateToken + requireAdmin）：
 *   GET    /api/lessons/admin/all   — 含未發佈
 *   POST   /api/lessons             — 新增（給 loom_url + 選填 transcript_raw）
 *   PUT    /api/lessons/:id         — 更新
 *   DELETE /api/lessons/:id         — 軟刪除
 *
 * 注意：transcript 由 admin 提供 VTT/SRT，後端 parse 成 [{start,end,text}] JSON。
 */

import express, { Request, Response, Router } from "express";
import { db, patchSet, badInputAsNull } from "../db/index.js";
import { authenticateToken, requireAdmin } from "../middleware/auth.js";
import { logger } from "../utils/logger.js";
import {
  extractLoomId,
  fetchLoomMetadata,
  fetchLoomTranscript,
  parseTranscript,
  type TranscriptEntry,
} from "../utils/loom.js";
import {
  isAllowedLessonThumbnailUrl,
  imageUrlErrorMessage,
} from "../utils/imageUrl.js";
import { finalizeImageUrl, replaceCleanup } from "../utils/imageStorage.js";
import { uploadBase64AsTemp } from "./uploads.js";
import { dbErrorStatus, EmptyPatchError } from "../utils/httpStatus.js";

const router: Router = express.Router();

/** PUT 可更新的欄位(patchSet 白名單 = UpdateRow 的鍵) */
const LESSON_PATCH_COLS = [
  "title", "title_en", "description", "description_en", "loom_id", "loom_url", "thumbnail_url",
  "category", "category_en", "keywords", "duration_seconds", "sort_order", "is_published",
  "transcript", "transcript_lang",
] as const;

/** transcript 是 jsonb:null → SQL NULL(PostgREST 對 JSON null 也是寫 NULL,不是 jsonb 'null') */
const transcriptParam = (t: TranscriptEntry[] | null) => (t === null ? null : db.json(t));

// ===== 公開 API =====

/** GET /api/lessons */
router.get("/", async (_req: Request, res: Response): Promise<void> => {
  try {
    const rows = await db.many(
      `SELECT id, title, title_en, description, description_en, provider, loom_id, thumbnail_url, category, category_en, keywords, duration_seconds, view_count, sort_order, created_at
         FROM lesson_videos
        WHERE is_published = true AND deleted_at IS NULL
        ORDER BY sort_order ASC, created_at DESC`,
    );
    res.json(rows);
  } catch (err) {
    logger.error("取得教學影片列表失敗", err as Error);
    res.status(dbErrorStatus(err)).json({ error: "取得教學影片失敗" });
  }
});

/** GET /api/lessons/:id — 詳情，含 transcript */
router.get("/:id", async (req: Request, res: Response): Promise<void> => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: "id 不合法" });
      return;
    }
    const data = await badInputAsNull(
      db.maybeOne<{ view_count: number | null }>(
        `SELECT * FROM lesson_videos WHERE id = $1 AND is_published = true AND deleted_at IS NULL`,
        [id],
      ),
    );
    if (!data) {
      res.status(404).json({ error: "影片不存在" });
      return;
    }
    // 累計 view（不阻擋回應）
    // 刻意差異 KD-08:舊程式 `void supabaseAdmin…update()` 從未 await / then,
    // postgrest-js 的查詢是 lazy 的 → 這條 UPDATE 從來沒送出,view_count 永遠不變。這裡真的寫入。
    db.query(`UPDATE lesson_videos SET view_count = $2 WHERE id = $1`, [id, (data.view_count || 0) + 1]).catch(
      (e) => logger.error("累計教學影片觀看數失敗", e as Error, { lessonId: id }),
    );
    res.json(data);
  } catch (err) {
    logger.error("取得教學影片失敗", err as Error);
    res.status(dbErrorStatus(err)).json({ error: "取得教學影片失敗" });
  }
});

// ===== Admin API =====

/** GET /api/lessons/admin/all — 含未發佈 */
router.get(
  "/admin/all",
  authenticateToken,
  requireAdmin,
  async (_req: Request, res: Response): Promise<void> => {
    try {
      const rows = await db.many(
        `SELECT * FROM lesson_videos WHERE deleted_at IS NULL ORDER BY sort_order ASC, created_at DESC`,
      );
      res.json(rows);
    } catch (err) {
      logger.error("admin 取得教學影片失敗", err as Error);
      res.status(dbErrorStatus(err)).json({ error: "取得教學影片失敗" });
    }
  },
);

interface UpsertBody {
  title?: string;
  title_en?: string | null;
  description?: string | null;
  description_en?: string | null;
  loom_url?: string;
  thumbnail_url?: string | null;
  category?: string | null;
  category_en?: string | null;
  keywords?: string | null;
  duration_seconds?: number | null;
  sort_order?: number;
  is_published?: boolean;
  /** Admin 直接貼 VTT/SRT 文字 — 後端 parse 成 JSON 存 */
  transcript_raw?: string | null;
  /** 直接給 parsed entries（覆寫 raw） */
  transcript?: TranscriptEntry[] | null;
  transcript_lang?: string | null;
  /** 若未提供 transcript_raw，是否要嘗試從 Loom 抓 */
  fetch_transcript?: boolean;
}

interface InsertRow {
  title: string;
  title_en: string | null;
  description: string | null;
  description_en: string | null;
  provider: "loom";
  loom_id: string;
  loom_url: string;
  thumbnail_url: string | null;
  category: string | null;
  category_en: string | null;
  keywords: string | null;
  duration_seconds: number | null;
  sort_order: number;
  is_published: boolean;
  transcript: TranscriptEntry[] | null;
  transcript_lang: string;
}

interface UpdateRow {
  title?: string;
  title_en?: string | null;
  description?: string | null;
  description_en?: string | null;
  loom_id?: string;
  loom_url?: string;
  thumbnail_url?: string | null;
  category?: string | null;
  category_en?: string | null;
  keywords?: string | null;
  duration_seconds?: number | null;
  sort_order?: number;
  is_published?: boolean;
  transcript?: TranscriptEntry[] | null;
  transcript_lang?: string;
}

/** POST /api/lessons */
router.post(
  "/",
  authenticateToken,
  requireAdmin,
  async (req: Request<unknown, unknown, UpsertBody>, res: Response): Promise<void> => {
    try {
      const body = req.body || {};
      if (!body.title || !body.loom_url) {
        res.status(400).json({ error: "title 與 loom_url 必填" });
        return;
      }
      const loomId = extractLoomId(body.loom_url);
      if (!loomId) {
        res.status(400).json({ error: "loom_url 無法解析出影片 id" });
        return;
      }
      if (
        body.thumbnail_url !== undefined &&
        !isAllowedLessonThumbnailUrl(body.thumbnail_url)
      ) {
        res.status(400).json({ error: imageUrlErrorMessage("影片縮圖") });
        return;
      }

      // 處理 transcript
      let transcript = await resolveTranscript(loomId, body);

      // admin 沒給 thumbnail / duration，用 oEmbed 抓
      let thumbnailUrl = body.thumbnail_url?.trim() || null;
      let durationSeconds = body.duration_seconds ?? null;
      if (!thumbnailUrl || durationSeconds == null) {
        const meta = await fetchLoomMetadata(body.loom_url);
        if (meta) {
          if (!thumbnailUrl && meta.thumbnailUrl) thumbnailUrl = meta.thumbnailUrl;
          if (durationSeconds == null && meta.durationSeconds != null) {
            durationSeconds = meta.durationSeconds;
          }
        }
      }

      const row: InsertRow = {
        title: body.title.trim(),
        title_en: body.title_en?.trim() || null,
        description: body.description?.trim() || null,
        description_en: body.description_en?.trim() || null,
        provider: "loom",
        loom_id: loomId,
        loom_url: body.loom_url.trim(),
        thumbnail_url: thumbnailUrl,
        category: body.category?.trim() || null,
        category_en: body.category_en?.trim() || null,
        keywords: body.keywords?.trim() || null,
        duration_seconds: durationSeconds,
        sort_order: body.sort_order ?? 0,
        is_published: body.is_published ?? true,
        transcript,
        transcript_lang: body.transcript_lang || "zh-TW",
      };

      const data = await db.one<{ id: number; thumbnail_url: string | null | undefined } & Record<string, unknown>>(
        `INSERT INTO lesson_videos (title, title_en, description, description_en, provider, loom_id, loom_url, thumbnail_url,
                                    category, category_en, keywords, duration_seconds, sort_order, is_published, transcript, transcript_lang)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15::jsonb, $16)
         RETURNING *`,
        [row.title, row.title_en, row.description, row.description_en, row.provider, row.loom_id, row.loom_url, row.thumbnail_url,
          row.category, row.category_en, row.keywords, row.duration_seconds, row.sort_order, row.is_published,
          transcriptParam(row.transcript), row.transcript_lang],
      );

      // 拿到 id 後把暫存縮圖搬到 `{id}/` 正式路徑
      if (data?.id) {
        try {
          const finalUrl = await finalizeImageUrl({
            entity: "lesson",
            entityKey: data.id,
            url: data.thumbnail_url as string | null,
            kind: "thumb",
          });
          if (finalUrl !== data.thumbnail_url) {
            await db.query(`UPDATE lesson_videos SET thumbnail_url = $2 WHERE id = $1`, [data.id, finalUrl]);
            data.thumbnail_url = finalUrl;
          }
        } catch (imgErr) {
          logger.error("教學影片縮圖 finalize 失敗", imgErr as Error, {
            lessonId: data.id,
          });
        }
      }

      res.json(data);
    } catch (err) {
      logger.error("新增教學影片失敗", err as Error);
      res.status(dbErrorStatus(err)).json({ error: "新增教學影片失敗" });
    }
  },
);

/** PUT /api/lessons/:id */
router.put(
  "/:id",
  authenticateToken,
  requireAdmin,
  async (req: Request<{ id: string }, unknown, UpsertBody>, res: Response): Promise<void> => {
    try {
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) {
        res.status(400).json({ error: "id 不合法" });
        return;
      }
      const body = req.body || {};

      if (
        body.thumbnail_url !== undefined &&
        !isAllowedLessonThumbnailUrl(body.thumbnail_url)
      ) {
        // 寬限舊資料：新驗證上線前存的任意外站網址，只要「沒有改動」就放行，
        // 否則舊 lesson 連改標題都會被縮圖驗證卡死
        const existing = await db.maybeOne<{ thumbnail_url: string | null }>(
          `SELECT thumbnail_url FROM lesson_videos WHERE id = $1`,
          [id],
        );
        if (body.thumbnail_url !== existing?.thumbnail_url) {
          res.status(400).json({ error: imageUrlErrorMessage("影片縮圖") });
          return;
        }
      }

      const update: UpdateRow = {};
      if (body.title !== undefined) update.title = body.title.trim();
      if (body.title_en !== undefined)
        update.title_en = body.title_en?.trim() || null;
      if (body.description !== undefined)
        update.description = body.description?.trim() || null;
      if (body.description_en !== undefined)
        update.description_en = body.description_en?.trim() || null;
      if (body.thumbnail_url !== undefined)
        update.thumbnail_url = body.thumbnail_url?.trim() || null;
      if (body.category !== undefined)
        update.category = body.category?.trim() || null;
      if (body.category_en !== undefined)
        update.category_en = body.category_en?.trim() || null;
      if (body.keywords !== undefined)
        update.keywords = body.keywords?.trim() || null;
      if (body.duration_seconds !== undefined)
        update.duration_seconds = body.duration_seconds;
      if (body.sort_order !== undefined) update.sort_order = body.sort_order;
      if (body.is_published !== undefined)
        update.is_published = body.is_published;
      if (body.transcript_lang !== undefined && body.transcript_lang)
        update.transcript_lang = body.transcript_lang;

      // 換 Loom URL → 重新解析 + 重抓 metadata
      let loomIdForFetch: string | null = null;
      let loomUrlForMeta: string | null = null;
      if (body.loom_url !== undefined && body.loom_url) {
        const newId = extractLoomId(body.loom_url);
        if (!newId) {
          res.status(400).json({ error: "loom_url 無法解析" });
          return;
        }
        update.loom_id = newId;
        update.loom_url = body.loom_url.trim();
        loomIdForFetch = newId;
        loomUrlForMeta = body.loom_url.trim();
        // 改 URL 同時重抓縮圖（除非 admin 自己貼）
        if (body.thumbnail_url === undefined) {
          update.thumbnail_url = null; // 先清，下面再補
        }
      }
      if (body.thumbnail_url !== undefined) {
        update.thumbnail_url = body.thumbnail_url?.trim() || null;
      }

      // 自動補縮圖：thumbnail_url 還是空就用 oEmbed 抓
      const needsThumbnail =
        update.thumbnail_url === null ||
        (body.thumbnail_url !== undefined && !body.thumbnail_url?.trim());
      if (needsThumbnail) {
        let urlToUse = loomUrlForMeta;
        if (!urlToUse) {
          const cur = await db.maybeOne<{ loom_url: string | null }>(
            `SELECT loom_url FROM lesson_videos WHERE id = $1`,
            [id],
          );
          urlToUse = cur?.loom_url || null;
        }
        if (urlToUse) {
          const meta = await fetchLoomMetadata(urlToUse);
          if (meta?.thumbnailUrl) update.thumbnail_url = meta.thumbnailUrl;
          if (
            meta?.durationSeconds != null &&
            update.duration_seconds == null &&
            body.duration_seconds === undefined
          ) {
            update.duration_seconds = meta.durationSeconds;
          }
        }
      }

      // Transcript：只有當有提供 transcript_raw / transcript / fetch_transcript 才動
      if (
        body.transcript_raw !== undefined ||
        body.transcript !== undefined ||
        body.fetch_transcript === true
      ) {
        // 拿 loom id 給 fetch 用：優先用 update 中的新 id，否則撈舊的
        if (!loomIdForFetch) {
          const cur = await db.maybeOne<{ loom_id: string | null }>(
            `SELECT loom_id FROM lesson_videos WHERE id = $1`,
            [id],
          );
          loomIdForFetch = cur?.loom_id || null;
        }
        update.transcript = await resolveTranscript(loomIdForFetch || "", body);
      }

      // ── 縮圖：finalize 暫存檔 → 更新成功後刪舊檔 ──
      let previousThumbnail: string | null = null;
      const thumbnailChanged = update.thumbnail_url !== undefined;
      if (thumbnailChanged) {
        const prev = await db.maybeOne<{ thumbnail_url: string | null }>(
          `SELECT thumbnail_url FROM lesson_videos WHERE id = $1`,
          [id],
        );
        previousThumbnail = prev?.thumbnail_url ?? null;

        update.thumbnail_url = (await finalizeImageUrl({
          entity: "lesson",
          entityKey: String(id),
          url: update.thumbnail_url,
          kind: "thumb",
        })) as string | null;
      }

      // 空 PATCH / 0 列 → 舊程式 single() 報 PGRST116 → 500;這裡同樣 throw → 500
      const set = patchSet(
        { ...update, transcript: update.transcript === undefined ? undefined : transcriptParam(update.transcript) },
        LESSON_PATCH_COLS,
        2,
      );
      if (!set) throw new EmptyPatchError("更新教學影片:沒有任何欄位");
      const data = await db.one(`UPDATE lesson_videos SET ${set.sql} WHERE id = $1 RETURNING *`, [id, ...set.values]);

      if (thumbnailChanged) {
        await replaceCleanup(previousThumbnail, update.thumbnail_url);
      }

      res.json(data);
    } catch (err) {
      logger.error("更新教學影片失敗", err as Error);
      res.status(dbErrorStatus(err)).json({ error: "更新教學影片失敗" });
    }
  },
);

/** DELETE /api/lessons/:id — 軟刪除 */
router.delete(
  "/:id",
  authenticateToken,
  requireAdmin,
  async (req: Request, res: Response): Promise<void> => {
    try {
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) {
        res.status(400).json({ error: "id 不合法" });
        return;
      }
      await db.query(`UPDATE lesson_videos SET deleted_at = $2 WHERE id = $1`, [id, new Date().toISOString()]);
      res.json({ success: true });
    } catch (err) {
      logger.error("刪除教學影片失敗", err as Error);
      res.status(dbErrorStatus(err)).json({ error: "刪除教學影片失敗" });
    }
  },
);

// ===========================================================
// helpers
// ===========================================================

async function resolveTranscript(
  loomId: string,
  body: UpsertBody,
): Promise<TranscriptEntry[] | null> {
  // 1. 直接給 parsed JSON：最高優先
  if (Array.isArray(body.transcript)) {
    return body.transcript;
  }
  // 2. 給 raw VTT/SRT：parse
  if (body.transcript_raw && body.transcript_raw.trim()) {
    const parsed = parseTranscript(body.transcript_raw);
    return parsed.length > 0 ? parsed : null;
  }
  // 3. 要求自動抓
  if (body.fetch_transcript === true && loomId) {
    return await fetchLoomTranscript(loomId);
  }
  return null;
}

/**
 * 上傳教學影片截圖
 * @route POST /api/lessons/upload-thumbnail
 * body: { image: string }  // "data:image/...;base64,..."
 *
 * @deprecated 相容期保留 — 請改用 `POST /api/uploads/lesson/:id|temp`。
 * 薄轉發到共用邏輯，檔案落在 `lesson-thumbnails/temp/`，
 * 影片儲存時由 finalizeImageUrl 搬到 `{id}/`。
 */
router.post(
  "/upload-thumbnail",
  authenticateToken,
  requireAdmin,
  async (req: Request, res: Response): Promise<void> => {
    try {
      const { image } = req.body as { image?: string };
      const result = await uploadBase64AsTemp("lesson", "thumb", image);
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
      logger.error("上傳教學影片截圖失敗", err as Error);
      res.status(dbErrorStatus(err)).json({ error: "上傳截圖失敗" });
    }
  },
);

export default router;
