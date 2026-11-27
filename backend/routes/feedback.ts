/**
 * @fileoverview 意見反饋路由（開發者 ↔ 教練）
 *
 * 定位：這是「開發者（我）↔ 教練」的內部溝通平台（類似歐捷 ERP 的 客戶↔開發者），
 * 一般學員登入後看不到、也存取不到。全部端點皆需 requireAdmin。
 *
 * 兩個角色都是 admin，共用同一個後台面板（/admin/feedback）：
 *   - 送出訊息（建串 / 回覆）時，前端「以 __ 身分」選擇器會帶 authorRole（developer|coach）
 *   - 後端驗證 authorRole ∈ {developer, coach}；若未帶則用 DEVELOPER_EMAIL 猜（預設 coach）
 *
 * 狀態機（feedback_threads.status）：
 *   waiting_coach     — 等待教練回應（開發者剛發問 / 回覆後）
 *   waiting_developer — 等待開發者回應（教練發問 / 回覆後）
 *   in_progress       — 處理中
 *   resolved          — 已完成
 *   發言後一律轉為「等待對方回應」：developer 發言 → waiting_coach；coach 發言 → waiting_developer。
 *
 * 圖片：
 *   - 私有 bucket `feedback-images`，路徑 `{thread_id}/{ts}-{rand}.{ext}`
 *   - 原檔不壓縮不裁切（不經 sharp），供截圖清晰檢視
 *   - 單訊息 ≤ 6 張、單檔 ≤ 10MB、mime jpeg/png/webp/gif
 *   - 前端透過 GET /api/feedback/images/:imageId/file 串流讀取（僅 admin 可讀）
 *
 * 路由順序注意：Express 依序比對，literal 前綴（/admin、/images、/messages）
 * 必須註冊在動態 `/:id` 之前，否則會被 `/:id` 攔截。
 *
 * DB 相依：035 建表 + 037 把 CHECK 改成 developer|coach / waiting_developer。
 * 037 套用前，若舊 CHECK（member|coach、waiting_member）還在，寫入新值會被 DB 擋下 500。
 */

import express, { Request, Response, Router } from "express";
import multer from "multer";
import * as mediaStore from "../storage/mediaStore.js"; // 私有 bucket(feedback-images):本機檔案,不經 /media 供應
import { db, likePattern, rangeToLimit } from "../db/index.js";
import { authenticateToken, requireAdmin } from "../middleware/auth.js";
import { createRateLimiter } from "../middleware/rateLimiter.js";
import { sanitizeSearchQuery } from "../utils/sanitizer.js";
import { logger } from "../utils/logger.js";
import { createNotification } from "../utils/notifications.js";
import { dbErrorStatus } from "../utils/httpStatus.js";

const router: Router = express.Router();

/** 私有 bucket（正式站已建立，原檔不壓縮） */
const FEEDBACK_BUCKET = "feedback-images";

/** thread 狀態白名單 */
const THREAD_STATUSES = [
  "waiting_developer",
  "waiting_coach",
  "in_progress",
  "resolved",
] as const;
type ThreadStatus = (typeof THREAD_STATUSES)[number];

/** 作者角色白名單 */
type AuthorRole = "developer" | "coach";

// ===== SQL(具名常數;值一律 $n 參數)=====

/** 管理列表(GET /admin)與它的 count 共用同一組 WHERE:$1 = status(null = 不篩)、$2 = 標題 ilike 樣式(null = 不搜) */
const THREADS_LIST_WHERE = `($1::text IS NULL OR status = $1)
  AND ($2::text IS NULL OR title ILIKE $2)`;

const TITLE_MAX = 200;
const CONTENT_MAX = 5000;
const MAX_IMAGES = 6;

// ===== 圖片上傳設定（memoryStorage，原檔不經 sharp）=====
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024 }, // 10 MB
  fileFilter: (_req, file, cb) => {
    const ok = ["image/jpeg", "image/png", "image/webp", "image/gif"].includes(
      file.mimetype,
    );
    cb(null, ok);
  },
});

/** 發串 / 回覆限流：同 IP 每 5 分鐘最多 30 次 */
const feedbackWriteLimiter = createRateLimiter(
  5 * 60 * 1000,
  30,
  "操作過於頻繁，請稍後再試",
);

// ===========================================================
// Helpers
// ===========================================================

/** 目前 user 是否為白名單 admin（圖片串流授權用，該路由只掛 authenticateToken）*/
async function isAdminEmail(email: string): Promise<boolean> {
  if (!email) return false;
  // 原程式不看 error:查詢失敗 = 不是 admin(→ 403),保留(規範 §4.2 ①)
  try {
    const data = await db.maybeOne(
      `SELECT email FROM admin_whitelist WHERE email = $1 AND is_active = true`,
      [email],
    );
    return !!data;
  } catch {
    return false;
  }
}

/**
 * 判定這次送出訊息的身分（developer|coach）。
 * 1) 優先採用前端「以 __ 身分」選擇器帶來的 authorRole。
 * 2) 未帶或非法時，用 env DEVELOPER_EMAIL 對照登入 email：命中 → developer，否則 coach。
 * 兩人都是 admin，這只是決定氣泡左右與通知對象，語意上安全。
 */
function resolveAuthorRole(req: Request): AuthorRole {
  const raw = String(req.body.authorRole || req.body.author_role || "")
    .trim()
    .toLowerCase();
  if (raw === "developer" || raw === "coach") return raw;
  const email = (req.user?.email || "").toLowerCase();
  const devEmail = (process.env.DEVELOPER_EMAIL || "").toLowerCase();
  if (devEmail && email === devEmail) return "developer";
  return "coach";
}

/** 發言後的下一個狀態：等待「對方」回應 */
function nextStatusAfter(role: AuthorRole): ThreadStatus {
  return role === "developer" ? "waiting_coach" : "waiting_developer";
}

type MessageImage = {
  id: string;
  original_name: string | null;
  mime_type: string | null;
  size: number | null;
};

type MessageRow = {
  id: string;
  thread_id: string;
  author_role: AuthorRole;
  author_user_id: number;
  content: string;
  created_at: string;
  updated_at: string;
};

/** 取一批 user_id 的顯示名稱（admin 優先 admin_whitelist.display_name）*/
async function resolveAuthorNames(
  userIds: number[],
): Promise<Map<number, string>> {
  const map = new Map<number, string>();
  const ids = Array.from(new Set(userIds)).filter((n) => Number.isFinite(n));
  if (ids.length === 0) return map;

  // 原程式不看 error(查不到就退回 `用戶#id`)→ 錯誤當空陣列(規範 §4.2 ①)
  let users: { user_id: number; username: string; display_name: string | null; email: string }[] = [];
  try {
    users = await db.many(
      `SELECT user_id, username, display_name, email FROM users WHERE user_id = ANY($1::int[])`,
      [ids],
    );
  } catch {
    users = [];
  }

  const emails = users
    .map((u) => u.email)
    .filter(Boolean) as string[];
  const adminNameByEmail = new Map<string, string>();
  if (emails.length) {
    let admins: { email: string | null; display_name: string | null }[] = [];
    try {
      admins = await db.many(
        `SELECT email, display_name FROM admin_whitelist WHERE email = ANY($1::text[]) AND is_active = true`,
        [emails],
      );
    } catch {
      admins = [];
    }
    admins.forEach((a) => {
      if (a.email && a.display_name)
        adminNameByEmail.set(a.email, a.display_name);
    });
  }

  users.forEach((u) => {
    const adminName = u.email ? adminNameByEmail.get(u.email) : null;
    map.set(
      u.user_id,
      adminName || u.display_name || u.username || `用戶#${u.user_id}`,
    );
  });
  return map;
}

/** 取 thread 的訊息（含圖片、作者名），時間正序 */
async function loadThreadMessages(
  threadId: string,
): Promise<
  (MessageRow & { author_name: string; images: MessageImage[] })[]
> {
  const rows = await db.many<MessageRow>(
    `SELECT id, thread_id, author_role, author_user_id, content, created_at, updated_at
       FROM feedback_messages
      WHERE thread_id = $1
      ORDER BY created_at ASC`,
    [threadId],
  );
  if (rows.length === 0) return [];

  const messageIds = rows.map((m) => m.id);
  // 原程式不看 error(圖片查不到就當沒圖)→ 錯誤當空陣列
  let images: { id: string; message_id: string; original_name: string | null; mime_type: string | null; size: number | null }[] = [];
  try {
    images = await db.many(
      `SELECT id, message_id, original_name, mime_type, size, created_at
         FROM feedback_images
        WHERE message_id = ANY($1::uuid[])
        ORDER BY created_at ASC`,
      [messageIds],
    );
  } catch {
    images = [];
  }

  const imagesByMsg = new Map<string, MessageImage[]>();
  images.forEach((img) => {
    const list = imagesByMsg.get(img.message_id) || [];
    list.push({
      id: img.id,
      original_name: img.original_name,
      mime_type: img.mime_type,
      size: img.size,
    });
    imagesByMsg.set(img.message_id, list);
  });

  const nameMap = await resolveAuthorNames(rows.map((m) => m.author_user_id));

  return rows.map((m) => ({
    ...m,
    author_name: nameMap.get(m.author_user_id) || `用戶#${m.author_user_id}`,
    images: imagesByMsg.get(m.id) || [],
  }));
}

/** 上傳一組圖片並寫入 feedback_images（best-effort，回傳成功筆數）*/
async function attachImages(
  threadId: string,
  messageId: string,
  files: Express.Multer.File[],
): Promise<number> {
  let ok = 0;
  for (const file of files) {
    try {
      const ext = file.mimetype.split("/")[1] || "bin";
      const stamp = Date.now();
      const random = Math.random().toString(36).slice(2, 8);
      const filePath = `${threadId}/${stamp}-${random}.${ext}`;

      let upErr: unknown = null;
      try {
        await mediaStore.upload(FEEDBACK_BUCKET, filePath, file.buffer, { contentType: file.mimetype, upsert: false });
      } catch (e) {
        upErr = e;
      }
      if (upErr) {
        logger.error("反饋圖片上傳失敗", upErr as Error, { threadId, messageId });
        continue;
      }

      let insErr: unknown = null;
      try {
        await db.query(
          `INSERT INTO feedback_images (message_id, file_path, original_name, mime_type, size)
           VALUES ($1, $2, $3, $4, $5)`,
          [messageId, filePath, file.originalname || null, file.mimetype, file.size],
        );
      } catch (e) {
        insErr = e;
      }
      if (insErr) {
        logger.error("反饋圖片寫入失敗", insErr as Error, { threadId, messageId });
        // 回收剛上傳的孤兒檔
        await mediaStore.remove(FEEDBACK_BUCKET, [filePath]).catch(() => undefined);
        continue;
      }
      ok += 1;
    } catch (err) {
      logger.error("反饋圖片處理例外", err as Error, { threadId, messageId });
    }
  }
  return ok;
}

/** 統一取得 multipart 圖片陣列（限 MAX_IMAGES 張）*/
function getUploadedFiles(req: Request): Express.Multer.File[] {
  const files = (req.files as Express.Multer.File[] | undefined) || [];
  return files.slice(0, MAX_IMAGES);
}

type ThreadRow = {
  id: string;
  user_id: number;
  title: string;
  status: ThreadStatus;
  created_at: string;
  updated_at: string;
};

/** 為列表卡片補上：訊息數、最後訊息摘要、是否有圖、發起者名 */
async function buildThreadSummaries(
  threads: ThreadRow[],
): Promise<unknown[]> {
  if (threads.length === 0) return [];
  const threadIds = threads.map((t) => t.id);

  // 每串的訊息（用於算數量 + 取最後一則預覽 + 首則內容）
  // 原程式不看 error(查不到就 0 則)→ 錯誤當空陣列
  let msgs: { id: string; thread_id: string; content: string; author_role: string; created_at: string }[] = [];
  try {
    msgs = await db.many(
      `SELECT id, thread_id, content, author_role, created_at
         FROM feedback_messages
        WHERE thread_id = ANY($1::uuid[])
        ORDER BY created_at ASC`,
      [threadIds],
    );
  } catch {
    msgs = [];
  }

  const countByThread = new Map<string, number>();
  const firstByThread = new Map<string, { content: string }>();
  const lastByThread = new Map<string, { id: string; content: string }>();
  msgs.forEach((m) => {
    countByThread.set(m.thread_id, (countByThread.get(m.thread_id) || 0) + 1);
    if (!firstByThread.has(m.thread_id))
      firstByThread.set(m.thread_id, { content: m.content });
    lastByThread.set(m.thread_id, { id: m.id, content: m.content });
  });

  // 哪些訊息有圖（用於卡片縮圖標記）
  const msgIds = msgs.map((m) => m.id);
  const imageByMsg = new Map<string, string>(); // message_id → 第一張 image id
  if (msgIds.length) {
    let imgs: { id: string; message_id: string }[] = [];
    try {
      imgs = await db.many(
        `SELECT id, message_id, created_at
           FROM feedback_images
          WHERE message_id = ANY($1::uuid[])
          ORDER BY created_at ASC`,
        [msgIds],
      );
    } catch {
      imgs = [];
    }
    imgs.forEach((img) => {
      if (!imageByMsg.has(img.message_id))
        imageByMsg.set(img.message_id, img.id);
    });
  }

  // 每串第一張圖（依訊息時間序找第一個有圖的訊息）
  const firstImageByThread = new Map<string, string>();
  msgs.forEach((m) => {
    if (firstImageByThread.has(m.thread_id)) return;
    const imgId = imageByMsg.get(m.id);
    if (imgId) firstImageByThread.set(m.thread_id, imgId);
  });

  const nameMap = await resolveAuthorNames(threads.map((t) => t.user_id));

  return threads.map((t) => ({
    id: t.id,
    user_id: t.user_id,
    owner_name: nameMap.get(t.user_id) || `用戶#${t.user_id}`,
    title: t.title,
    status: t.status,
    created_at: t.created_at,
    updated_at: t.updated_at,
    message_count: countByThread.get(t.id) || 0,
    preview: firstByThread.get(t.id)?.content || "",
    last_message: lastByThread.get(t.id)?.content || "",
    first_image_id: firstImageByThread.get(t.id) || null,
  }));
}

/**
 * 推通知給對方（發言方是 developer → 通知教練們；是 coach → 通知開發者）。
 * 教練 = 所有 active admin；開發者 = env DEVELOPER_EMAIL 對應的 user。
 * 一律排除發言者本人；連結指向 /admin/feedback。
 */
async function notifyCounterpart(params: {
  threadId: string;
  title: string;
  content: string;
  authorRole: AuthorRole;
  authorUserId: number;
}): Promise<void> {
  const { threadId, title, content, authorRole, authorUserId } = params;
  // 原程式不看 error(查不到就不通知)→ 錯誤當空陣列
  let whitelist: { email: string | null }[] = [];
  try {
    whitelist = await db.many(`SELECT email FROM admin_whitelist WHERE is_active = true`);
  } catch {
    whitelist = [];
  }
  const emails = whitelist.map((w) => w.email).filter(Boolean);
  if (!emails.length) return;

  let users: { user_id: number; email: string }[] = [];
  try {
    users = await db.many(`SELECT user_id, email FROM users WHERE email = ANY($1::text[])`, [emails]);
  } catch {
    users = [];
  }

  const devEmail = (process.env.DEVELOPER_EMAIL || "").toLowerCase();
  // 收件者：開發者發言 → 通知非開發者（教練）；教練發言 → 通知開發者。
  const recipients = users.filter((u) => {
    if (Number(u.user_id) === authorUserId) return false; // 不通知自己
    const isDev = devEmail && String(u.email || "").toLowerCase() === devEmail;
    return authorRole === "developer" ? !isDev : isDev;
  });
  // 若無法辨識開發者（未設 DEVELOPER_EMAIL），退回通知所有其他 admin，避免漏訊。
  const targets = recipients.length
    ? recipients
    : users.filter((u) => Number(u.user_id) !== authorUserId);

  const roleLabel = authorRole === "developer" ? "開發者" : "教練";
  const preview = (content || "").slice(0, 80);
  await Promise.all(
    targets.map((u) =>
      createNotification({
        userId: u.user_id,
        type: "feedback_reply",
        title: `${roleLabel}在意見反饋留言：${title}`,
        body: preview || "（附圖）",
        link: `/admin/feedback`,
        metadata: { thread_id: threadId },
      }).catch(() => {}),
    ),
  );
}

// ===========================================================
// 管理端 — 列表 / 統計 / 建立（literal 前綴，須在 /:id 之前）
// ===========================================================

/** GET /api/feedback/admin — 全部反饋列表（分頁 + 搜尋 + status 篩選）*/
router.get(
  "/admin",
  authenticateToken,
  requireAdmin,
  async (req: Request, res: Response): Promise<void> => {
    try {
      const page = Math.max(1, Number(req.query.page) || 1);
      const limit = Math.min(50, Math.max(1, Number(req.query.limit) || 20));
      const offset = (page - 1) * limit;
      const statusFilter = String(req.query.status || "").trim();

      const status =
        statusFilter && (THREAD_STATUSES as readonly string[]).includes(statusFilter)
          ? statusFilter
          : null;

      const safeSearch = sanitizeSearchQuery(req.query.search);
      const pattern = safeSearch ? likePattern(safeSearch) : null;

      const { limit: take, offset: skip } = rangeToLimit(offset, offset + limit - 1);
      // 超過最後一頁:原本 PostgREST 416 → 500;現在回空清單 + 正確 total(KD-03)
      const [threads, count] = await Promise.all([
        db.many<ThreadRow>(
          `SELECT id, user_id, title, status, created_at, updated_at
             FROM feedback_threads
            WHERE ${THREADS_LIST_WHERE}
            ORDER BY updated_at DESC, id DESC
            LIMIT $3 OFFSET $4`,
          [status, pattern, take, skip],
        ),
        db.count(`SELECT count(*) FROM feedback_threads WHERE ${THREADS_LIST_WHERE}`, [status, pattern]),
      ]);

      const summaries = await buildThreadSummaries(threads);

      res.json({
        threads: summaries,
        total: count || 0,
        page,
        totalPages: Math.ceil((count || 0) / limit),
      });
    } catch (err) {
      logger.error("取得反饋管理列表失敗", err as Error);
      res.status(dbErrorStatus(err)).json({ error: "取得反饋管理列表失敗" });
    }
  },
);

/** GET /api/feedback/admin/stats — 各狀態計數 */
router.get(
  "/admin/stats",
  authenticateToken,
  requireAdmin,
  async (_req: Request, res: Response): Promise<void> => {
    try {
      const results = await Promise.all(
        THREAD_STATUSES.map(async (status) => {
          const count = await db.count(`SELECT count(*) FROM feedback_threads WHERE status = $1`, [status]);
          return [status, count || 0] as const;
        }),
      );
      const total = await db.count(`SELECT count(*) FROM feedback_threads`);

      const byStatus = Object.fromEntries(results) as Record<
        ThreadStatus,
        number
      >;
      res.json({ total: total || 0, ...byStatus });
    } catch (err) {
      logger.error("取得反饋統計失敗", err as Error);
      res.status(dbErrorStatus(err)).json({ error: "取得反饋統計失敗" });
    }
  },
);

/**
 * POST /api/feedback/admin — 建立反饋串（開發者或教練皆可發起，multipart 附圖）
 * body: title, content, authorRole(developer|coach), images[]
 * 狀態：發言後轉為等待對方 → developer 建串=waiting_coach、coach 建串=waiting_developer
 */
router.post(
  "/admin",
  authenticateToken,
  requireAdmin,
  feedbackWriteLimiter,
  upload.array("images", MAX_IMAGES),
  async (req: Request, res: Response): Promise<void> => {
    try {
      const userId = Number(req.user?.userId);
      const authorRole = resolveAuthorRole(req);
      const title = String(req.body.title || "").trim();
      const content = String(req.body.content || "").trim();
      const files = getUploadedFiles(req);

      if (!title) {
        res.status(400).json({ error: "請填寫標題" });
        return;
      }
      if (title.length > TITLE_MAX) {
        res.status(400).json({ error: `標題需在 ${TITLE_MAX} 字以內` });
        return;
      }
      if (!content && files.length === 0) {
        res.status(400).json({ error: "請填寫內容或附上圖片" });
        return;
      }
      if (content.length > CONTENT_MAX) {
        res.status(400).json({ error: `內容需在 ${CONTENT_MAX} 字以內` });
        return;
      }

      const status = nextStatusAfter(authorRole);

      // 建立 thread（user_id = 發起者本人）+ 首則訊息:包成交易(規範 §6.5)——
      // 原本兩步非交易,首則訊息失敗會留下空串;正常路徑結果相同。圖片在交易提交後才上傳(需要訊息已存在)
      const { thread, message } = await db.tx(async (t) => {
        const thread = await t.one<ThreadRow>(
          `INSERT INTO feedback_threads (user_id, title, status) VALUES ($1, $2, $3)
           RETURNING id, user_id, title, status, created_at, updated_at`,
          [userId, title, status],
        );
        const message = await t.one<{ id: string }>(
          `INSERT INTO feedback_messages (thread_id, author_role, author_user_id, content)
           VALUES ($1, $2, $3, $4) RETURNING id`,
          [thread.id, authorRole, userId, content],
        );
        return { thread, message };
      });

      if (files.length) {
        await attachImages(thread.id, message.id, files);
      }

      void notifyCounterpart({
        threadId: thread.id,
        title: thread.title,
        content,
        authorRole,
        authorUserId: userId,
      }).catch((e) =>
        logger.warn("通知反饋對方失敗", { error: (e as Error)?.message }),
      );

      res.status(201).json({ id: thread.id });
    } catch (err) {
      logger.error("建立反饋失敗", err as Error);
      res.status(dbErrorStatus(err)).json({ error: "建立反饋失敗" });
    }
  },
);

/** GET /api/feedback/admin/:id — 反饋詳情（任何串）*/
router.get(
  "/admin/:id",
  authenticateToken,
  requireAdmin,
  async (req: Request, res: Response): Promise<void> => {
    try {
      const id = String(req.params.id || "");
      // 原程式不看 error:id 不是 uuid(22P02)等錯誤 → 404,保留
      let thread: ThreadRow | null = null;
      try {
        thread = await db.maybeOne<ThreadRow>(
          `SELECT id, user_id, title, status, created_at, updated_at FROM feedback_threads WHERE id = $1`,
          [id],
        );
      } catch {
        thread = null;
      }
      if (!thread) {
        res.status(404).json({ error: "反饋不存在" });
        return;
      }
      const nameMap = await resolveAuthorNames([thread.user_id]);
      const messages = await loadThreadMessages(id);
      res.json({
        ...thread,
        owner_name: nameMap.get(thread.user_id) || `用戶#${thread.user_id}`,
        messages,
      });
    } catch (err) {
      logger.error("取得反饋詳情失敗（admin）", err as Error);
      res.status(dbErrorStatus(err)).json({ error: "取得反饋詳情失敗" });
    }
  },
);

/**
 * POST /api/feedback/admin/:id/messages — 回覆（帶 authorRole）
 * developer 回覆 → waiting_coach；coach 回覆 → waiting_developer
 */
router.post(
  "/admin/:id/messages",
  authenticateToken,
  requireAdmin,
  feedbackWriteLimiter,
  upload.array("images", MAX_IMAGES),
  async (req: Request, res: Response): Promise<void> => {
    try {
      const userId = Number(req.user?.userId);
      const authorRole = resolveAuthorRole(req);
      const id = String(req.params.id || "");
      const content = String(req.body.content || "").trim();
      const files = getUploadedFiles(req);

      if (!content && files.length === 0) {
        res.status(400).json({ error: "請填寫內容或附上圖片" });
        return;
      }
      if (content.length > CONTENT_MAX) {
        res.status(400).json({ error: `內容需在 ${CONTENT_MAX} 字以內` });
        return;
      }

      // 原程式不看 error:id 不是 uuid 等錯誤 → 404,保留
      let thread: { id: string; user_id: number; title: string } | null = null;
      try {
        thread = await db.maybeOne(`SELECT id, user_id, title FROM feedback_threads WHERE id = $1`, [id]);
      } catch {
        thread = null;
      }
      if (!thread) {
        res.status(404).json({ error: "反饋不存在" });
        return;
      }

      const message = await db.one<{ id: string }>(
        `INSERT INTO feedback_messages (thread_id, author_role, author_user_id, content)
         VALUES ($1, $2, $3, $4) RETURNING id`,
        [id, authorRole, userId, content],
      );

      if (files.length) await attachImages(id, message.id, files);

      // 回覆後 → 等待對方回應(原程式不看 error:狀態沒改成也照樣回 201)→ 錯誤只記 log
      try {
        await db.query(`UPDATE feedback_threads SET status = $2, updated_at = $3 WHERE id = $1`, [
          id,
          nextStatusAfter(authorRole),
          new Date().toISOString(),
        ]);
      } catch (e) {
        logger.error("反饋回覆後更新狀態失敗", e as Error, { threadId: id });
      }

      void notifyCounterpart({
        threadId: id,
        title: thread.title,
        content,
        authorRole,
        authorUserId: userId,
      }).catch(() => {});

      res.status(201).json({ id: message.id });
    } catch (err) {
      logger.error("反饋回覆失敗", err as Error);
      res.status(dbErrorStatus(err)).json({ error: "回覆失敗" });
    }
  },
);

/** PUT /api/feedback/admin/:id/status — 切換狀態 */
router.put(
  "/admin/:id/status",
  authenticateToken,
  requireAdmin,
  async (req: Request, res: Response): Promise<void> => {
    try {
      const id = String(req.params.id || "");
      const status = String(req.body.status || "");
      if (!(THREAD_STATUSES as readonly string[]).includes(status)) {
        res.status(400).json({ error: "狀態值無效" });
        return;
      }
      // 原 `if (error) throw error`:id 不是 uuid → 500(不是 404),保留
      const data = await db.maybeOne(
        `UPDATE feedback_threads SET status = $2, updated_at = $3 WHERE id = $1 RETURNING id, status, updated_at`,
        [id, status, new Date().toISOString()],
      );
      if (!data) {
        res.status(404).json({ error: "反饋不存在" });
        return;
      }
      res.json(data);
    } catch (err) {
      logger.error("切換反饋狀態失敗", err as Error);
      res.status(dbErrorStatus(err)).json({ error: "切換狀態失敗" });
    }
  },
);

/** PUT /api/feedback/admin/:id/title — 編輯標題 */
router.put(
  "/admin/:id/title",
  authenticateToken,
  requireAdmin,
  async (req: Request, res: Response): Promise<void> => {
    try {
      const id = String(req.params.id || "");
      const title = String(req.body.title || "").trim();
      if (!title) {
        res.status(400).json({ error: "標題不可為空" });
        return;
      }
      if (title.length > TITLE_MAX) {
        res.status(400).json({ error: `標題需在 ${TITLE_MAX} 字以內` });
        return;
      }
      const data = await db.maybeOne(
        `UPDATE feedback_threads SET title = $2, updated_at = $3 WHERE id = $1 RETURNING id, title, updated_at`,
        [id, title, new Date().toISOString()],
      );
      if (!data) {
        res.status(404).json({ error: "反饋不存在" });
        return;
      }
      res.json(data);
    } catch (err) {
      logger.error("編輯反饋標題失敗", err as Error);
      res.status(dbErrorStatus(err)).json({ error: "編輯標題失敗" });
    }
  },
);

/** DELETE /api/feedback/admin/:id — 刪整串（連帶清 bucket `{thread_id}/`）*/
router.delete(
  "/admin/:id",
  authenticateToken,
  requireAdmin,
  async (req: Request, res: Response): Promise<void> => {
    try {
      const id = String(req.params.id || "");
      // 原程式不看 error:id 不是 uuid 等錯誤 → 404,保留
      let thread: { id: string } | null = null;
      try {
        thread = await db.maybeOne(`SELECT id FROM feedback_threads WHERE id = $1`, [id]);
      } catch {
        thread = null;
      }
      if (!thread) {
        res.status(404).json({ error: "反饋不存在" });
        return;
      }

      // 先清 bucket 內 `{thread_id}/` 前綴所有檔（best-effort）
      await deleteThreadImages(id);

      // 刪 DB：先刪 messages（feedback_images 若無 FK cascade 則一併處理）
      // 多步刪除包成交易(規範 §6.5);雲端三張表都有 ON DELETE CASCADE,正常路徑結果相同
      await db.tx(async (t) => {
        const msgs = await t.many<{ id: string }>(`SELECT id FROM feedback_messages WHERE thread_id = $1`, [id]);
        const msgIds = msgs.map((m) => m.id);
        if (msgIds.length) {
          await t.query(`DELETE FROM feedback_images WHERE message_id = ANY($1::uuid[])`, [msgIds]);
        }
        await t.query(`DELETE FROM feedback_messages WHERE thread_id = $1`, [id]);
        await t.query(`DELETE FROM feedback_threads WHERE id = $1`, [id]);
      });

      res.json({ success: true });
    } catch (err) {
      logger.error("刪除反饋失敗", err as Error);
      res.status(dbErrorStatus(err)).json({ error: "刪除失敗" });
    }
  },
);

/** 清空某 thread 在 bucket 的所有圖片（best-effort）*/
async function deleteThreadImages(threadId: string): Promise<void> {
  try {
    // 原程式:list(threadId, {limit:1000}) 不看 error(資料夾 + 檔案都列,資料夾名稱也拿去 remove → 刪不到,無害)
    const list = await mediaStore.list(FEEDBACK_BUCKET, threadId, { limit: 1000 });
    const paths = list.map((f) => `${threadId}/${f.name}`);
    if (paths.length) {
      await mediaStore.remove(FEEDBACK_BUCKET, paths);
    }
  } catch (err) {
    logger.warn("清除反饋圖片失敗（不阻擋刪除）", {
      error: (err as Error)?.message,
      threadId,
    });
  }
}

// ===========================================================
// 圖片串流（literal 前綴，須在 /:id 之前；僅 admin 可讀）
// ===========================================================

/** GET /api/feedback/images/:imageId/file — 串流原檔（僅 admin）*/
router.get(
  "/images/:imageId/file",
  authenticateToken,
  async (req: Request, res: Response): Promise<void> => {
    try {
      const email = req.user?.email || "";
      const imageId = String(req.params.imageId || "");

      // 意見反饋是開發者↔教練的內部平台，一律限 admin 讀取
      const admin = await isAdminEmail(email);
      if (!admin) {
        res.status(403).json({ error: "無權存取此圖片" });
        return;
      }

      // 原程式不看 error:imageId 不是 uuid 等錯誤 → 404,保留
      let img: { id: string; message_id: string; file_path: string; mime_type: string; original_name: string } | null = null;
      try {
        img = await db.maybeOne(
          `SELECT id, message_id, file_path, mime_type, original_name FROM feedback_images WHERE id = $1`,
          [imageId],
        );
      } catch {
        img = null;
      }
      if (!img) {
        res.status(404).json({ error: "圖片不存在" });
        return;
      }

      // 私有檔:只從這條驗過身分的路由讀(mediaStore 不提供私有 bucket 的公開網址,/media 也不供應)。
      // 整個讀進記憶體再 res.send(≤ 10 MB,= 原程式 blob → Buffer):保留原本的 Content-Length / ETag / 條件請求行為
      let buf: Buffer;
      try {
        buf = await mediaStore.read(FEEDBACK_BUCKET, img.file_path);
      } catch (dlErr) {
        logger.error("下載反饋圖片失敗", dlErr as Error, {
          imageId,
        });
        res.status(404).json({ error: "圖片不存在" });
        return;
      }

      res.setHeader("Content-Type", img.mime_type || "application/octet-stream");
      res.setHeader("Cache-Control", "private, max-age=3600");
      res.setHeader(
        "Content-Disposition",
        `inline; filename="${encodeURIComponent(img.original_name || "image")}"`,
      );
      res.send(buf);
    } catch (err) {
      logger.error("串流反饋圖片失敗", err as Error);
      res.status(dbErrorStatus(err)).json({ error: "讀取圖片失敗" });
    }
  },
);

// ===========================================================
// 訊息編輯 / 刪除（literal 前綴，須在 /:id 之前；僅作者本人）
// ===========================================================

/** PUT /api/feedback/messages/:messageId — 編輯自己的訊息 */
router.put(
  "/messages/:messageId",
  authenticateToken,
  requireAdmin,
  async (req: Request, res: Response): Promise<void> => {
    try {
      const userId = Number(req.user?.userId);
      const messageId = String(req.params.messageId || "");
      const content = String(req.body.content || "").trim();
      if (!content) {
        res.status(400).json({ error: "內容不可為空" });
        return;
      }
      if (content.length > CONTENT_MAX) {
        res.status(400).json({ error: `內容需在 ${CONTENT_MAX} 字以內` });
        return;
      }

      // 原程式不看 error:messageId 不是 uuid 等錯誤 → 404,保留
      let msg: { id: string; author_user_id: number | null } | null = null;
      try {
        msg = await db.maybeOne(`SELECT id, author_user_id FROM feedback_messages WHERE id = $1`, [messageId]);
      } catch {
        msg = null;
      }
      if (!msg) {
        res.status(404).json({ error: "訊息不存在" });
        return;
      }
      // 只能改自己送出的訊息
      if (Number(msg.author_user_id) !== userId) {
        res.status(403).json({ error: "無權編輯此訊息" });
        return;
      }

      const data = await db.one(
        `UPDATE feedback_messages SET content = $2, updated_at = $3 WHERE id = $1 RETURNING id, content, updated_at`,
        [messageId, content, new Date().toISOString()],
      );
      res.json(data);
    } catch (err) {
      logger.error("編輯反饋訊息失敗", err as Error);
      res.status(dbErrorStatus(err)).json({ error: "編輯訊息失敗" });
    }
  },
);

/** DELETE /api/feedback/messages/:messageId — 刪除自己的訊息（連帶刪圖）*/
router.delete(
  "/messages/:messageId",
  authenticateToken,
  requireAdmin,
  async (req: Request, res: Response): Promise<void> => {
    try {
      const userId = Number(req.user?.userId);
      const messageId = String(req.params.messageId || "");

      // 原程式不看 error:messageId 不是 uuid 等錯誤 → 404,保留
      let msg: { id: string; thread_id: string; author_user_id: number | null } | null = null;
      try {
        msg = await db.maybeOne(`SELECT id, thread_id, author_user_id FROM feedback_messages WHERE id = $1`, [
          messageId,
        ]);
      } catch {
        msg = null;
      }
      if (!msg) {
        res.status(404).json({ error: "訊息不存在" });
        return;
      }
      if (Number(msg.author_user_id) !== userId) {
        res.status(403).json({ error: "無權刪除此訊息" });
        return;
      }

      // 清該訊息的圖（DB + storage best-effort）
      // 原程式不看這兩步的 error(圖片清不掉也繼續刪訊息;FK 有 CASCADE)→ 錯誤當空 / 只記 log
      let imgs: { id: string; file_path: string }[] = [];
      try {
        imgs = await db.many(`SELECT id, file_path FROM feedback_images WHERE message_id = $1`, [messageId]);
      } catch {
        imgs = [];
      }
      const paths = imgs.map((i) => i.file_path).filter(Boolean);
      if (paths.length) {
        // 原 storage-js remove 不會丟錯(回 error 物件、沒人看)→ 這裡也不讓刪檔失敗擋住刪訊息
        await mediaStore.remove(FEEDBACK_BUCKET, paths).catch((e) =>
          logger.warn("刪除反饋訊息圖片檔失敗", { error: (e as Error)?.message, messageId }),
        );
        try {
          await db.query(`DELETE FROM feedback_images WHERE message_id = $1`, [messageId]);
        } catch (e) {
          logger.error("刪除反饋訊息圖片列失敗", e as Error, { messageId });
        }
      }

      await db.query(`DELETE FROM feedback_messages WHERE id = $1`, [messageId]);

      res.json({ success: true });
    } catch (err) {
      logger.error("刪除反饋訊息失敗", err as Error);
      res.status(dbErrorStatus(err)).json({ error: "刪除訊息失敗" });
    }
  },
);

export default router;
