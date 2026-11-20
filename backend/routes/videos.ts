/**
 * @fileoverview 影片管理路由
 * 處理公開影片查詢及管理員影片 CRUD 操作
 *
 * 縮圖結構設計：
 *   - Storage bucket: `thumbnails`
 *   - 最終檔名：`{video_id}.webp`（一個影片對應一個固定檔名）
 *   - 上傳暫存檔名：`temp_{timestamp}_{random}.webp`（送出批次後會被 move 成最終檔）
 *   - URL 加 `?v={timestamp}` 做 cache-bust（同檔名覆蓋後舊快取不會卡住）
 *   - PUT 換縮圖：自動搬動並 cache-bust；DELETE 影片：連縮圖一併清掉
 */

import express, { Request, Response, Router } from 'express';
import sharp from 'sharp';
import * as mediaStore from '../storage/mediaStore.js'; // 縮圖:本機檔案(取代 Supabase Storage)
import { parseStorageUrl } from '../utils/imageUrl.js';
import { db, patchSet, rangeToLimit } from '../db/index.js';
import { authenticateToken, requireAdmin } from '../middleware/auth.js';
import { dbErrorStatus, EmptyPatchError } from "../utils/httpStatus.js";

const router: Router = express.Router();
const THUMBNAIL_BUCKET = 'thumbnails';

/** PUT /:id 可更新的欄位(patchSet 白名單) */
const VIDEO_PATCH_COLS = ['title', 'url', 'type', 'sort_order', 'is_visible', 'description', 'thumbnail_url'] as const;

type VideoRow = Record<string, unknown> & { video_id: number; thumbnail_url: string | null };

// ───────────────────────────────────────────────────────────────
// Storage 輔助函式
// ───────────────────────────────────────────────────────────────

/**
 * 從公開 URL 擷取 bucket 內的檔名；不屬於本 bucket 則回 null。
 * 原本比對 `${SUPABASE_URL}/storage/v1/object/public/thumbnails/` 前綴、不解碼;改用 utils/imageUrl.ts 的
 * parseStorageUrl(新網址 `${PUBLIC_MEDIA_BASE}thumbnails/…`,過渡期也認舊網址)。縮圖檔名一律 ASCII,解碼與否結果相同。
 */
function parseStorageFilename(url: string | null | undefined): string | null {
  const parsed = parseStorageUrl(url);
  if (!parsed || parsed.bucket !== THUMBNAIL_BUCKET) return null;
  return parsed.path;
}

/** 在 URL 尾端加上 ?v=timestamp 以破除瀏覽器快取 */
function cacheBust(url: string): string {
  const sep = url.includes('?') ? '&' : '?';
  return `${url}${sep}v=${Date.now()}`;
}

/** 安全刪除 Storage 檔案（找不到也不報錯） */
async function removeStorageFile(filename: string): Promise<void> {
  try {
    await mediaStore.remove(THUMBNAIL_BUCKET, [filename]);
  } catch {
    /* best effort */
  }
}

/**
 * 把暫存檔 move 成最終檔名 `{videoId}.webp`，回傳帶 cache-bust 的 public URL。
 * 若 source 已經是最終檔名，僅回傳新 URL。
 */
async function finalizeThumbnail(
  sourceFilename: string,
  videoId: number
): Promise<string> {
  const targetFilename = `${videoId}.webp`;

  if (sourceFilename !== targetFilename) {
    // 目的檔若已存在，先刪除再 move（Supabase move 不支援 overwrite）
    await removeStorageFile(targetFilename);
    try {
      await mediaStore.move(THUMBNAIL_BUCKET, sourceFilename, targetFilename);
    } catch (error) {
      throw new Error(`Storage move failed: ${(error as Error).message}`);
    }
  }

  return cacheBust(mediaStore.publicUrl(THUMBNAIL_BUCKET, targetFilename));
}

// ===== 公開 API =====

/**
 * 取得所有可見影片
 * @route GET /api/videos
 */
router.get('/', async (req: Request, res: Response): Promise<void> => {
  try {
    const offset = Math.max(0, parseInt(req.query.offset as string) || 0);
    const limit = Math.min(
      50,
      Math.max(1, parseInt(req.query.limit as string) || 50)
    );

    // Get total count
    const count = await db.count(`SELECT count(*) FROM videos WHERE is_visible = true`);

    // Get paginated data(count 是另一條查詢,offset 超過總數兩邊都是空清單)
    const { limit: take, offset: skip } = rangeToLimit(offset, offset + limit - 1);
    const data = await db.many(
      `SELECT * FROM videos WHERE is_visible = true ORDER BY sort_order ASC, video_id ASC LIMIT $1 OFFSET $2`,
      [take, skip],
    );

    res.json({ data, total: count ?? 0 });
  } catch (err) {
    console.error('Get videos error:', err);
    res.status(dbErrorStatus(err)).json({ error: '取得影片失敗' });
  }
});

// ===== 管理員 API =====

/**
 * 取得所有影片
 * @route GET /api/videos/admin/all
 */
router.get(
  '/admin/all',
  authenticateToken,
  requireAdmin,
  async (req: Request, res: Response): Promise<void> => {
    try {
      const data = await db.many(`SELECT * FROM videos ORDER BY sort_order ASC`);
      res.json(data);
    } catch (err) {
      console.error('Get all videos error:', err);
      res.status(dbErrorStatus(err)).json({ error: '取得影片失敗' });
    }
  }
);

/**
 * 批量新增影片
 * @route POST /api/videos/batch
 * body: { videos: Array<{ title, url, type, description?, thumbnail? }> }
 *
 * thumbnail 傳的是 /upload-thumbnail 回傳的暫存 URL；
 * 本 handler 會在 INSERT 取得 video_id 後，把暫存檔 move 成 `{video_id}.webp`。
 */
router.post(
  '/batch',
  authenticateToken,
  requireAdmin,
  async (req: Request, res: Response): Promise<void> => {
    try {
      const { videos: items } = req.body as {
        videos: Array<{
          title: string;
          url: string;
          type?: string;
          description?: string;
          thumbnail?: string;
        }>;
      };

      if (!Array.isArray(items) || items.length === 0) {
        res.status(400).json({ error: 'videos 陣列不可為空' });
        return;
      }

      // 取得目前最小 sort_order，新影片放到最前面（越小越前）
      // 舊程式不看 error(沒有影片 / 失敗 → 從 1 開始算)
      const minRow = await db
        .maybeOne<{ sort_order: number | null }>(`SELECT sort_order FROM videos ORDER BY sort_order ASC LIMIT 1`)
        .catch(() => null);

      const baseOrder = (minRow?.sort_order ?? 1) as number;

      // 第一筆新影片 → baseOrder - items.length (最小、最前)
      // 最後一筆新影片 → baseOrder - 1 (仍比原先最小的還小)
      //
      // 插入時 thumbnail_url 先留空，等 INSERT 拿到 video_id 再 move 並填回。
      const rows = items.map((item, i) => ({
        title: item.title,
        url: item.url,
        type: item.type ?? 'instagram',
        is_visible: true,
        sort_order: baseOrder - items.length + i,
        ...(item.description ? { description: item.description } : {}),
      }));

      // 陣列 insert:缺的鍵補 NULL(= postgrest-js defaultToNull);description 只有部分列有 → 其他列 NULL,
      // 全部沒有 → 欄位預設值也是 NULL,所以欄位清單固定含 description 結果相同
      const data = await db.many<VideoRow>(
        `INSERT INTO videos (title, url, type, is_visible, sort_order, description)
         SELECT title, url, type, is_visible, sort_order, description
           FROM json_populate_recordset(null::videos, $1::json)
         RETURNING *`,
        [db.json(rows)],
      );

      if (!data) {
        res.json({ inserted: 0, data: [] });
        return;
      }

      // 依順序處理每筆縮圖：temp_xxx.webp → {video_id}.webp
      for (let i = 0; i < data.length; i++) {
        const inserted = data[i];
        const tempUrl = items[i]?.thumbnail;
        if (!tempUrl) continue;

        const tempFilename = parseStorageFilename(tempUrl);
        if (!tempFilename) {
          // 外部 URL 或格式不符，直接存原值
          const ok = await db
            .query(`UPDATE videos SET thumbnail_url = $2 WHERE video_id = $1`, [inserted.video_id, tempUrl])
            .then(() => true, () => false);
          if (ok) inserted.thumbnail_url = tempUrl;
          continue;
        }

        try {
          const finalUrl = await finalizeThumbnail(tempFilename, inserted.video_id);
          // 舊程式不看這條 update 的 error
          await db
            .query(`UPDATE videos SET thumbnail_url = $2 WHERE video_id = $1`, [inserted.video_id, finalUrl])
            .catch((e) => console.warn('Update video thumbnail_url failed (ignored, same as before):', e instanceof Error ? e.message : e));
          inserted.thumbnail_url = finalUrl;
        } catch (err) {
          console.error(
            `Finalize thumbnail for video_id=${inserted.video_id} failed:`,
            err
          );
          // 讓該筆影片的 thumbnail_url 維持空值，使用者可事後再編輯
        }
      }

      res.json({ inserted: data.length, data });
    } catch (err) {
      console.error('Batch create videos error:', err);
      res.status(dbErrorStatus(err)).json({ error: '批量新增失敗' });
    }
  }
);

/**
 * 新增單部影片
 * @route POST /api/videos
 *
 * thumbnail 同 /batch：傳暫存 URL，取得 video_id 後 rename 成 `{video_id}.webp`。
 */
router.post(
  '/',
  authenticateToken,
  requireAdmin,
  async (req: Request, res: Response): Promise<void> => {
    try {
      const { title, url, type, sortOrder, description, thumbnail } = req.body;

      // description 沒給 → 欄位預設值 NULL
      const data = await db.one<VideoRow>(
        `INSERT INTO videos (title, url, type, sort_order, is_visible, description)
         VALUES ($1, $2, $3, $4, true, $5)
         RETURNING *`,
        [title ?? null, url ?? null, type || 'instagram', sortOrder || 0, description ?? null],
      );

      if (!data) {
        res.status(500).json({ error: '新增影片失敗' });
        return;
      }

      if (thumbnail) {
        const tempFilename = parseStorageFilename(thumbnail);
        if (tempFilename) {
          try {
            const finalUrl = await finalizeThumbnail(tempFilename, data.video_id);
            // 舊程式不看這條 update 的 error
            await db
              .query(`UPDATE videos SET thumbnail_url = $2 WHERE video_id = $1`, [data.video_id, finalUrl])
              .catch((e) => console.warn('Update video thumbnail_url failed (ignored, same as before):', e instanceof Error ? e.message : e));
            data.thumbnail_url = finalUrl;
          } catch (err) {
            console.error('Finalize thumbnail failed:', err);
          }
        } else {
          // 外部 URL，直接存
          // 舊程式不看這條 update 的 error
          await db
            .query(`UPDATE videos SET thumbnail_url = $2 WHERE video_id = $1`, [data.video_id, thumbnail])
            .catch((e) => console.warn('Update video thumbnail_url failed (ignored, same as before):', e instanceof Error ? e.message : e));
          data.thumbnail_url = thumbnail;
        }
      }

      res.json(data);
    } catch (err) {
      console.error('Create video error:', err);
      res.status(dbErrorStatus(err)).json({ error: '新增影片失敗' });
    }
  }
);

/**
 * 上傳縮圖 — 前端傳 base64 data URL，後端壓縮成 WebP 並上傳到 Supabase Storage
 * @route POST /api/videos/upload-thumbnail
 * body: { image: string }  // "data:image/png;base64,..."
 * response: { url: string }
 *
 * 產生的是暫存檔（`temp_*.webp`），送出 POST /batch 或 PUT /:id 時會被搬成 `{video_id}.webp`。
 */
router.post(
  '/upload-thumbnail',
  authenticateToken,
  requireAdmin,
  async (req: Request, res: Response): Promise<void> => {
    try {
      const { image } = req.body as { image?: string };
      if (!image || !image.startsWith('data:image/')) {
        res.status(400).json({ error: '請提供有效的圖片 (base64 data URL)' });
        return;
      }

      const base64 = image.replace(/^data:image\/\w+;base64,/, '');
      const inputBuffer = Buffer.from(base64, 'base64');

      const webpBuffer = await sharp(inputBuffer)
        .resize({ width: 480, withoutEnlargement: true })
        .webp({ quality: 80 })
        .toBuffer();

      const filename = `temp_${Date.now()}_${Math.random().toString(36).slice(2, 8)}.webp`;
      await mediaStore.upload(THUMBNAIL_BUCKET, filename, webpBuffer, {
        contentType: 'image/webp',
        upsert: false,
      });

      res.json({ url: mediaStore.publicUrl(THUMBNAIL_BUCKET, filename) });
    } catch (err) {
      console.error('Upload thumbnail error:', err);
      res.status(dbErrorStatus(err)).json({ error: '上傳縮圖失敗' });
    }
  }
);

/**
 * 批量更新排序 — 必須在 /:id 之前，否則 Express 會把 "admin" 當 id
 * @route PUT /api/videos/admin/reorder
 */
router.put(
  '/admin/reorder',
  authenticateToken,
  requireAdmin,
  async (req: Request, res: Response): Promise<void> => {
    try {
      const { orders } = req.body; // [{ id: 1, sortOrder: 0 }, ...]

      for (const item of orders) {
        // 舊程式不看每一筆 update 的 error(id 格式錯 / 不存在 → 略過該筆);sortOrder 沒給 = 空 PATCH(不更新)
        const set = patchSet({ sort_order: item.sortOrder }, ['sort_order'], 2);
        if (!set) continue;
        await db
          .query(`UPDATE videos SET ${set.sql} WHERE video_id = $1`, [item.id ?? null, ...set.values])
          .catch((e) => console.warn('Reorder video failed (skipped, same as before):', item.id, e instanceof Error ? e.message : e));
      }

      res.json({ success: true });
    } catch (err) {
      console.error('Reorder videos error:', err);
      res.status(dbErrorStatus(err)).json({ error: '更新排序失敗' });
    }
  }
);

/**
 * 更新影片
 * @route PUT /api/videos/:id
 *
 * thumbnail 欄位語意：
 *   - undefined → 不動縮圖
 *   - '' (空字串) → 移除縮圖（連 Storage 檔一併刪）
 *   - 暫存 URL (temp_*.webp) → move 成 `{id}.webp` 並 cache-bust
 *   - 最終 URL (`{id}.webp`) → 只做 cache-bust（內容可能被 upload-thumbnail 覆蓋過）
 *   - 外部 URL → 直接存 URL（不處理 Storage）
 */
router.put(
  '/:id',
  authenticateToken,
  requireAdmin,
  async (req: Request, res: Response): Promise<void> => {
    try {
      const { id } = req.params;
      const videoId = Number(id);
      const { title, url, type, sortOrder, isVisible, description, thumbnail } =
        req.body;

      // 處理 thumbnail 變更 → 決定最終要寫入 DB 的 URL
      let finalThumbnailUrl: string | undefined = undefined;
      if (thumbnail !== undefined) {
        if (thumbnail === '') {
          // 移除縮圖
          await removeStorageFile(`${videoId}.webp`);
          finalThumbnailUrl = '';
        } else {
          const sourceFilename = parseStorageFilename(thumbnail);
          if (sourceFilename) {
            try {
              finalThumbnailUrl = await finalizeThumbnail(sourceFilename, videoId);
            } catch (err) {
              console.error('Finalize thumbnail on PUT failed:', err);
              finalThumbnailUrl = thumbnail; // 退回原 URL，避免資料遺失
            }
          } else {
            // 外部 URL，直接存
            finalThumbnailUrl = thumbnail;
          }
        }
      }

      // 空 PATCH / 0 列 → 舊程式 single() 報 PGRST116 → 500;這裡同樣 throw → 500
      const set = patchSet(
        {
          title,
          url,
          type,
          sort_order: sortOrder,
          is_visible: isVisible,
          description,
          thumbnail_url: finalThumbnailUrl,
        },
        VIDEO_PATCH_COLS,
        2,
      );
      if (!set) throw new EmptyPatchError('更新影片:沒有任何欄位');
      const data = await db.one(`UPDATE videos SET ${set.sql} WHERE video_id = $1 RETURNING *`, [id, ...set.values]);
      res.json(data);
    } catch (err) {
      console.error('Update video error:', err);
      res.status(dbErrorStatus(err)).json({ error: '更新影片失敗' });
    }
  }
);

/**
 * 刪除影片（連 Storage 縮圖一併刪除）
 * @route DELETE /api/videos/:id
 */
router.delete(
  '/:id',
  authenticateToken,
  requireAdmin,
  async (req: Request, res: Response): Promise<void> => {
    try {
      const { id } = req.params;

      await db.query(`DELETE FROM videos WHERE video_id = $1`, [id]);

      // 清掉對應的縮圖檔（找不到也不報錯）
      await removeStorageFile(`${id}.webp`);

      res.json({ success: true });
    } catch (err) {
      console.error('Delete video error:', err);
      res.status(dbErrorStatus(err)).json({ error: '刪除影片失敗' });
    }
  }
);

export default router;
