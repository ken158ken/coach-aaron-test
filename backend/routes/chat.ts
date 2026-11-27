/**
 * @fileoverview 聊天系統路由
 *
 * 涵蓋：1v1 DM + 群組 + 圖片上傳 + 已讀標記 + Realtime 廣播
 *
 * 權限：
 *   - 所有 endpoint 需登入（authenticateToken）
 *   - 1v1 DM：任何兩個用戶都能開（無角色限制）
 *   - 群組：只有 admin_whitelist 成員能建立 / 加成員 / 移成員
 *   - 訊息：只有對話的 participant 能讀寫
 *
 * Realtime：寫入訊息後，後端經 realtime/publish(PG NOTIFY)推 'new_message' 給該對話目前的成員(SSE,見 docs/即時通訊.md)
 */

import express, { Request, Response, Router } from "express";
import multer from "multer";
import { badInputAsNull, db, likePattern } from "../db/index.js";
import { authenticateToken } from "../middleware/auth.js";
import { isAdminEmail } from "../middleware/coachAuth.js";
import { logger } from "../utils/logger.js";
import { createNotification } from "../utils/notifications.js";
import { IMAGE_BUCKETS } from "../utils/imageStorage.js";
import { publishToConversation } from "../realtime/publish.js";
import * as mediaStore from "../storage/mediaStore.js";
import { dbErrorStatus } from "../utils/httpStatus.js";

/** 正整數(使用者 id):數字或純數字字串、在 int4 範圍內;其他 → null(KD-17 / KD-20 壞輸入回 400) */
function parsePositiveInt(v: unknown): number | null {
  const s = typeof v === "number" ? String(v) : typeof v === "string" ? v.trim() : "";
  if (!/^[1-9][0-9]{0,9}$/.test(s)) return null;
  const n = Number(s);
  return n <= 2147483647 ? n : null;
}

/** 聊天圖片 bucket（常數集中在 utils/imageStorage.ts） */
const CHAT_IMAGE_BUCKET = IMAGE_BUCKETS.CHAT;

const router: Router = express.Router();

// ===== 圖片上傳設定 =====
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024 }, // 5 MB
  fileFilter: (_req, file, cb) => {
    const ok = ["image/jpeg", "image/png", "image/webp", "image/gif"].includes(
      file.mimetype,
    );
    cb(null, ok);
  },
});

// ===== SQL(具名常數;值一律 $n 參數)=====

/** 訊息回傳欄位(送訊息 / 系統訊息 / 列表共用;Realtime payload 的鍵順序 = 這個順序) */
const MESSAGE_COLS = `id, conversation_id, sender_id, content, image_url, message_type, expires_at, created_at`;

/** 對話 metadata 欄位 */
const CONV_COLS = `id, type, title, created_by, last_message_at, created_at`;

/**
 * 成員 + user:users!inner(user_id, name:username, display_name, email, avatar_url)(原 chat.ts:212 / :466)
 * 多對一 !inner → EXISTS 過濾父列(§5.3);欄位改名 name:username → username AS name(§5.1)。
 * 原本沒有 order(PostgREST 回實體順序;cand 這邊的計畫會走 (conversation_id, user_id) 唯一索引 → 依 user_id)
 * → 加 ORDER BY cp.id 讓順序穩定(§3.5),對照案例把 participants 列為無序。
 */
const PARTICIPANT_USER_EMBED = `(SELECT to_jsonb(u) FROM (
            SELECT users.user_id, users.username AS name, users.display_name, users.email, users.avatar_url
              FROM users WHERE users.user_id = cp.user_id
          ) u) AS "user"`;
const PARTICIPANT_USER_EXISTS = `EXISTS (SELECT 1 FROM users WHERE users.user_id = cp.user_id)`;

// ===== Helpers =====

/** 確認 user 是該對話的 participant；leftAt 不為 null 代表已軟離開 */
async function ensureParticipant(
  conversationId: string,
  userId: number,
): Promise<{ ok: boolean; role?: "member" | "admin"; leftAt?: string | null }> {
  // 原程式不看 error:壞 uuid(22P02)→ null → 未參與(badInputAsNull 保留這條;連線錯誤 → 500)
  const data = await badInputAsNull(
    db.maybeOne<{ role: string; left_at: string | null }>(
      `SELECT role, left_at FROM chat_participants WHERE conversation_id = $1 AND user_id = $2`,
      [conversationId, userId],
    ),
  );
  if (!data) return { ok: false };
  return {
    ok: true,
    role: data.role as "member" | "admin",
    leftAt: data.left_at,
  };
}

/** 插入系統訊息（XXX 加入 / 離開 / 被移除）*/
async function insertSystemMessage(
  conversationId: string,
  actorUserId: number,
  content: string,
): Promise<void> {
  try {
    // 原程式不看 error(失敗 = 不廣播);新程式 throw → 下面 catch 記 warn,同樣不阻擋主流程
    const msg = await db.one<Record<string, unknown>>(
      `INSERT INTO chat_messages (conversation_id, sender_id, content, message_type)
       VALUES ($1, $2, $3, 'system')
       RETURNING ${MESSAGE_COLS}`,
      [conversationId, actorUserId, content],
    );
    void broadcast(conversationId, "new_message", msg);
  } catch (err) {
    logger.warn("插入系統訊息失敗（不阻擋主流程）", {
      error: (err as Error)?.message,
      conversationId,
    });
  }
}

/** 取一個 user 的顯示名稱（給系統訊息用） */
async function getUserDisplayName(userId: number): Promise<string> {
  // 原程式兩條查詢都不看 error(失敗 = 查不到 → 退回預設名稱);保留同樣的降級(規範 §4.2 ①)
  let data: { user_id: number; username: string | null; display_name: string | null; email: string | null } | null = null;
  try {
    data = await db.maybeOne(
      `SELECT user_id, username, display_name, email FROM users WHERE user_id = $1`,
      [userId],
    );
  } catch {
    data = null;
  }
  if (!data) return `用戶#${userId}`;
  // 若是 admin，優先用 admin_whitelist.display_name
  if (data.email) {
    let wl: { display_name: string | null } | null = null;
    try {
      wl = await db.maybeOne(
        `SELECT display_name FROM admin_whitelist WHERE email = $1 AND is_active = true`,
        [data.email],
      );
    } catch {
      wl = null;
    }
    if (wl?.display_name) return wl.display_name;
  }
  return (
    data.display_name || data.username || data.email || `用戶#${userId}`
  );
}

// 取目前 user 是否為 admin（會員 vs 白名單）:原本檔內有一份同 SQL 的 isAdminEmail(不看 error → false),
// 改用 middleware/coachAuth.ts 已改寫的同名函式(同一條 SQL、任何錯誤 → false,語意相同)

/**
 * 即時事件(原 Supabase Realtime broadcast 到 `conv-{uuid}`;改成 realtime/publish → PG NOTIFY → SSE)。
 * 收件人 = 分派當下該對話的 active 成員(left_at IS NULL);members_changed removed 另加被移出的人。
 * 呼叫時資料已寫入(INSERT … RETURNING 成功之後),失敗只記 warn、不阻擋主流程(與原本相同)。
 */
async function broadcast(
  conversationId: string,
  event: "new_message" | "members_changed",
  payload: Record<string, unknown>,
): Promise<void> {
  try {
    const alsoUserIds =
      event === "members_changed" && payload.type === "removed" && Array.isArray(payload.userIds)
        ? (payload.userIds as unknown[]).map(Number)
        : undefined;
    await publishToConversation(conversationId, event, payload, { alsoUserIds });
  } catch (err) {
    logger.warn("Realtime 廣播失敗（不阻擋訊息送出）", {
      error: (err as Error)?.message,
      conversationId,
      event,
    });
  }
}

/** 把 admin display_name 解析進 user 物件，供前端顯示用 */
type RawUser = {
  user_id: number;
  name: string | null;
  display_name: string | null;
  email: string | null;
  avatar_url: string | null;
};
async function enrichUsersWithAdminName(
  users: RawUser[],
): Promise<(RawUser & { admin_display_name: string | null })[]> {
  const emails = users.map((u) => u.email).filter(Boolean) as string[];
  if (!emails.length) return users.map((u) => ({ ...u, admin_display_name: null }));
  // 原程式不看 error(失敗 = 沒有 admin 名稱);保留同樣的降級(規範 §4.2 ①)
  let admins: Array<{ email: string | null; display_name: string | null }> = [];
  try {
    admins = await db.many(
      `SELECT email, display_name FROM admin_whitelist WHERE email = ANY($1::text[]) AND is_active = true`,
      [emails],
    );
  } catch {
    admins = [];
  }
  const map = new Map<string, string>();
  admins.forEach((a) => {
    if (a.email && a.display_name) map.set(a.email, a.display_name);
  });
  // 剝除 email 後才回傳給前端：DM 只需 user_id + 顯示名，不外洩信箱
  return users.map((u) => {
    const adminName = u.email ? map.get(u.email) || null : null;
    const { email: _email, ...safe } = u;
    return { ...safe, admin_display_name: adminName } as RawUser & {
      admin_display_name: string | null;
    };
  });
}

// ===========================================================
// 對話相關
// ===========================================================

/** GET /api/chat/conversations — 我的所有對話清單 */
router.get(
  "/conversations",
  authenticateToken,
  async (req: Request, res: Response): Promise<void> => {
    try {
      const userId = Number(req.user?.userId);

      // 找出我有參與的對話 IDs（包含已 left_at 的，讓前端能看舊訊息 + 顯示「已離開」標籤）
      const parts = await db.many<{ conversation_id: string; last_read_at: string; left_at: string | null }>(
        `SELECT conversation_id, last_read_at, left_at FROM chat_participants WHERE user_id = $1`,
        [userId],
      );

      const convIds = parts.map((p) => p.conversation_id);
      if (convIds.length === 0) {
        res.json([]);
        return;
      }
      const myLeftAtByConv = new Map<string, string | null>();
      parts.forEach((p) =>
        myLeftAtByConv.set(p.conversation_id, p.left_at),
      );

      // 對話 metadata
      const convs = await db.many<{ id: string; [k: string]: unknown }>(
        `SELECT ${CONV_COLS} FROM chat_conversations WHERE id = ANY($1::uuid[]) ORDER BY last_message_at DESC`,
        [convIds],
      );

      // 所有相關 participant + user info（只列「目前還在群組」的成員作為主清單）
      // 原 chat.ts:212。原程式不看 error(失敗 = 沒有成員);改成讓錯誤往外丟 → 500(規範 §4.2 ②)
      const allParts = await db.many(
        `SELECT cp.conversation_id, cp.user_id, cp.role, cp.left_at,
                ${PARTICIPANT_USER_EMBED}
           FROM chat_participants cp
          WHERE cp.conversation_id = ANY($1::uuid[])
            AND cp.left_at IS NULL
            AND ${PARTICIPANT_USER_EXISTS}
          ORDER BY cp.id`,
        [convIds],
      );

      // 各對話最後一則訊息（preview）
      // 原程式不看 error → 改成丟錯 500(§4.2 ②)。
      // 刻意差異 KD-16(P-14):原本是「所有對話合起來」ORDER BY created_at DESC LIMIT 1000 再逐對話取第一筆 →
      // 其他對話較新的訊息超過 1000 則時,較舊對話的 last_message 變成 null。改成每個對話各取自己的最後一則
      // (DISTINCT ON;同一時間平手取 id 較大者)。≤ 1000 則時結果與舊程式相同。
      const lastMsgs = await db.many<{
        id: number;
        conversation_id: string;
        sender_id: number;
        content: string | null;
        image_url: string | null;
        message_type: string | null;
        created_at: string;
      }>(
        `SELECT id, conversation_id, sender_id, content, image_url, message_type, created_at
           FROM (SELECT DISTINCT ON (conversation_id)
                        id, conversation_id, sender_id, content, image_url, message_type, created_at
                   FROM chat_messages
                  WHERE conversation_id = ANY($1::uuid[])
                  ORDER BY conversation_id, created_at DESC, id DESC) last_per_conv`,
        [convIds],
      );

      type LastMsgRow = (typeof lastMsgs)[number];
      const lastByConv = new Map<string, LastMsgRow>();
      lastMsgs.forEach((m) => {
        if (!lastByConv.has(m.conversation_id)) lastByConv.set(m.conversation_id, m);
      });

      // 未讀計算
      const lastReadByConv = new Map<string, string>();
      parts.forEach((p) =>
        lastReadByConv.set(p.conversation_id, p.last_read_at),
      );

      const unreadResults = await Promise.all(
        convIds.map(async (cid) => {
          // 已離開的人未讀永遠是 0
          if (myLeftAtByConv.get(cid)) return [cid, 0] as const;
          const lastRead = lastReadByConv.get(cid);
          if (!lastRead) return [cid, 0] as const;
          // 原程式不看 error(失敗 → count = null → 0);保留同樣的降級(§4.2 ①)
          let count = 0;
          try {
            count = await db.count(
              `SELECT count(*) FROM chat_messages WHERE conversation_id = $1 AND created_at > $2 AND sender_id <> $3`,
              [cid, lastRead, userId],
            );
          } catch {
            count = 0;
          }
          return [cid, count || 0] as const;
        }),
      );
      const unreadByConv = new Map(unreadResults);

      // 整理 participant 並 enrich admin display_name
      const partsByConv = new Map<string, RawUser[]>();
      allParts.forEach((p: unknown) => {
        const row = p as {
          conversation_id: string;
          user: RawUser | RawUser[];
        };
        const u = Array.isArray(row.user) ? row.user[0] : row.user;
        if (!u) return;
        const list = partsByConv.get(row.conversation_id) || [];
        list.push(u);
        partsByConv.set(row.conversation_id, list);
      });

      const allUsers = Array.from(partsByConv.values()).flat();
      const enriched = await enrichUsersWithAdminName(allUsers);
      const enrichedById = new Map(enriched.map((u) => [u.user_id, u]));

      const result = convs.map((c) => {
        const participants = (partsByConv.get(c.id) || []).map(
          (u) => enrichedById.get(u.user_id) || u,
        );
        const last = lastByConv.get(c.id);
        return {
          ...c,
          participants,
          last_message: last
            ? {
                id: last.id,
                content: last.content,
                has_image: !!last.image_url,
                sender_id: last.sender_id,
                created_at: last.created_at,
                message_type: last.message_type || "user",
              }
            : null,
          unread_count: unreadByConv.get(c.id) || 0,
          /** 我自己在此對話的 left_at；非 null 代表已離開 */
          my_left_at: myLeftAtByConv.get(c.id) || null,
        };
      });

      res.json(result);
    } catch (err) {
      const e = err as { message?: string; details?: string; hint?: string; code?: string };
      logger.error("取得對話清單失敗", err as Error, {
        message: e?.message,
        details: e?.details,
        hint: e?.hint,
        code: e?.code,
      });
      res.status(dbErrorStatus(err)).json({ error: "取得對話清單失敗" });
    }
  },
);

/** POST /api/chat/conversations — 建立 / 取得 1v1 DM */
router.post(
  "/conversations",
  authenticateToken,
  async (req: Request, res: Response): Promise<void> => {
    try {
      const userId = Number(req.user?.userId);
      const { partnerId } = req.body;
      if (!partnerId || Number(partnerId) === userId) {
        res.status(400).json({ error: "partnerId 無效" });
        return;
      }
      // 刻意差異 KD-17(P-15):partnerId 不是正整數 / 對象不存在 → 400(舊:之後插成員 22P02 / 23503 → 500,
      // 而且留下一個沒有成員的空對話)。
      const pid = parsePositiveInt(partnerId);
      if (pid === null) {
        res.status(400).json({ error: "partnerId 無效" });
        return;
      }

      // 找看看是否已存在 DM
      // 原程式不看 error → 改成丟錯 500(§4.2 ②;userId 來自 JWT,只有連線類錯誤)
      const mine = await db.many<{ conversation_id: string }>(
        `SELECT conversation_id FROM chat_participants WHERE user_id = $1`,
        [userId],
      );
      const myConvIds = mine.map((p) => p.conversation_id);

      if (myConvIds.length > 0) {
        const shared = await db.many<{ conversation_id: string }>(
          `SELECT conversation_id FROM chat_participants WHERE user_id = $1 AND conversation_id = ANY($2::uuid[])`,
          [pid, myConvIds],
        );

        const sharedIds = shared.map((p) => p.conversation_id);
        if (sharedIds.length > 0) {
          // 刻意差異 KD-18(P-16):同一對人已有多個 DM 時取最早建立的那個(舊:maybeSingle 多列 → 當作沒有 → 再建一個,
          // 重複 DM 越來越多)。只有一個時結果與舊程式相同。
          const dmConv = await db.maybeOne<Record<string, unknown>>(
            `SELECT ${CONV_COLS} FROM chat_conversations WHERE id = ANY($1::uuid[]) AND type = 'dm'
              ORDER BY created_at, id LIMIT 1`,
            [sharedIds],
          );
          if (dmConv) {
            res.json({ ...dmConv, _existing: true });
            return;
          }
        }
      }

      const partner = await db.maybeOne(`SELECT user_id FROM users WHERE user_id = $1`, [pid]);
      if (!partner) {
        res.status(400).json({ error: "對象不存在" });
        return;
      }

      // 建立新 DM:KD-17 對話與成員同一個交易(中途失敗整筆回滾,不留空對話)
      const conv = await db.tx(async (t) => {
        const c = await t.one<{ id: string }>(
          `INSERT INTO chat_conversations (type, created_by) VALUES ('dm', $1) RETURNING *`,
          [userId],
        );
        // 陣列 insert:json_populate_recordset(§6.1)
        await t.query(
          `INSERT INTO chat_participants (conversation_id, user_id, role)
           SELECT conversation_id, user_id, role FROM json_populate_recordset(null::chat_participants, $1::json)`,
          [
            db.json([
              { conversation_id: c.id, user_id: userId, role: "member" },
              { conversation_id: c.id, user_id: pid, role: "member" },
            ]),
          ],
        );
        return c;
      });

      res.json(conv);
    } catch (err) {
      logger.error("建立 DM 失敗", err as Error);
      res.status(dbErrorStatus(err)).json({ error: "建立 DM 失敗" });
    }
  },
);

/** POST /api/chat/conversations/group — admin 建群組 */
router.post(
  "/conversations/group",
  authenticateToken,
  async (req: Request, res: Response): Promise<void> => {
    try {
      const userId = Number(req.user?.userId);
      const email = req.user?.email || "";
      if (!(await isAdminEmail(email))) {
        res.status(403).json({ error: "僅白名單管理員可建立群組" });
        return;
      }
      const { title, memberIds } = req.body;
      if (!title || !Array.isArray(memberIds) || memberIds.length === 0) {
        res.status(400).json({ error: "title 與 memberIds 為必填" });
        return;
      }

      // 刻意差異 KD-17(P-15):成員 id 不是正整數 / 不存在 → 400(舊:插成員 22P02 / 23503 → 500 且留下空群組);
      // 群組與成員同一個交易。
      const memberNums = memberIds.map((x: unknown) => parsePositiveInt(x));
      if (memberNums.some((x: number | null) => x === null)) {
        res.status(400).json({ error: "memberIds 格式錯誤" });
        return;
      }
      const uniqueIds = Array.from(new Set([userId, ...(memberNums as number[])]));
      const found = await db.many<{ user_id: number }>(`SELECT user_id FROM users WHERE user_id = ANY($1::int[])`, [uniqueIds]);
      if (found.length !== uniqueIds.length) {
        res.status(400).json({ error: "部分成員不存在" });
        return;
      }

      const conv = await db.tx(async (t) => {
        const c = await t.one<{ id: string }>(
          `INSERT INTO chat_conversations (type, title, created_by) VALUES ('group', $1, $2) RETURNING *`,
          [title, userId],
        );
        const rows = uniqueIds.map((uid) => ({
          conversation_id: c.id,
          user_id: uid,
          role: uid === userId ? "admin" : "member",
        }));
        await t.query(
          `INSERT INTO chat_participants (conversation_id, user_id, role)
           SELECT conversation_id, user_id, role FROM json_populate_recordset(null::chat_participants, $1::json)`,
          [db.json(rows)],
        );
        return c;
      });

      res.json(conv);
    } catch (err) {
      logger.error("建立群組失敗", err as Error);
      res.status(dbErrorStatus(err)).json({ error: "建立群組失敗" });
    }
  },
);

/** GET /api/chat/conversations/:id — 對話 metadata */
router.get(
  "/conversations/:id",
  authenticateToken,
  async (req: Request, res: Response): Promise<void> => {
    try {
      const userId = Number(req.user?.userId);
      const id = String(req.params.id || "");
      const { ok } = await ensureParticipant(id, userId);
      if (!ok) {
        res.status(403).json({ error: "未參與此對話" });
        return;
      }

      const conv = await badInputAsNull(
        db.maybeOne<Record<string, unknown>>(`SELECT ${CONV_COLS} FROM chat_conversations WHERE id = $1`, [id]),
      );
      if (!conv) {
        res.status(404).json({ error: "對話不存在" });
        return;
      }

      // 我自己的 left_at（用於前端顯示「已離開」橫幅 + 鎖輸入框）
      // 原程式這條與下一條都不看 error → 改成丟錯 500(§4.2 ②;id 已由 ensureParticipant 驗過)
      const meRow = await db.maybeOne<{ left_at: string | null }>(
        `SELECT left_at FROM chat_participants WHERE conversation_id = $1 AND user_id = $2`,
        [id, userId],
      );

      // 只列目前還在群組的成員（left_at IS NULL）(原 chat.ts:466)
      const parts = await db.many(
        `SELECT cp.user_id, cp.role, cp.joined_at, cp.left_at,
                ${PARTICIPANT_USER_EMBED}
           FROM chat_participants cp
          WHERE cp.conversation_id = $1
            AND cp.left_at IS NULL
            AND ${PARTICIPANT_USER_EXISTS}
          ORDER BY cp.id`,
        [id],
      );

      const users: RawUser[] = parts
        .map((p: unknown) => {
          const row = p as { user: RawUser | RawUser[] };
          return Array.isArray(row.user) ? row.user[0] : row.user;
        })
        .filter(Boolean);
      const enriched = await enrichUsersWithAdminName(users);
      const enrichedById = new Map(enriched.map((u) => [u.user_id, u]));

      res.json({
        ...conv,
        my_left_at: meRow?.left_at || null,
        participants: parts.map((p: unknown) => {
          const row = p as {
            user_id: number;
            role: string;
            joined_at: string;
            user: RawUser | RawUser[];
          };
          const u = Array.isArray(row.user) ? row.user[0] : row.user;
          return {
            user_id: row.user_id,
            role: row.role,
            joined_at: row.joined_at,
            user: enrichedById.get(u.user_id) || u,
          };
        }),
      });
    } catch (err) {
      const e = err as { message?: string; details?: string; hint?: string; code?: string };
      logger.error("取得對話失敗", err as Error, {
        message: e?.message,
        details: e?.details,
        hint: e?.hint,
        code: e?.code,
      });
      res.status(dbErrorStatus(err)).json({ error: "取得對話失敗" });
    }
  },
);

// ===========================================================
// 訊息相關
// ===========================================================

/** GET /api/chat/conversations/:id/messages?before=&limit= */
router.get(
  "/conversations/:id/messages",
  authenticateToken,
  async (req: Request, res: Response): Promise<void> => {
    try {
      const userId = Number(req.user?.userId);
      const id = String(req.params.id || "");
      const { ok, leftAt } = await ensureParticipant(id, userId);
      if (!ok) {
        res.status(403).json({ error: "未參與此對話" });
        return;
      }

      const before = String(req.query.before || "");
      const limit = Math.min(Number(req.query.limit) || 50, 100);

      // 條件式 lt / lte → 可為 NULL 的參數(§7.1);已離開的成員只能看離開前的訊息
      const data = await db.many(
        `SELECT ${MESSAGE_COLS}
           FROM chat_messages
          WHERE conversation_id = $1
            AND ($2::timestamptz IS NULL OR created_at < $2)
            AND ($3::timestamptz IS NULL OR created_at <= $3)
          ORDER BY created_at DESC, id DESC
          LIMIT $4`,
        [id, before || null, leftAt || null, limit],
      );
      // 反轉成正向時間順序給前端用
      res.json(data.reverse());
    } catch (err) {
      logger.error("取得訊息失敗", err as Error);
      res.status(dbErrorStatus(err)).json({ error: "取得訊息失敗" });
    }
  },
);

/** POST /api/chat/conversations/:id/messages — 送訊息（含選填圖片）*/
router.post(
  "/conversations/:id/messages",
  authenticateToken,
  upload.single("image"),
  async (req: Request, res: Response): Promise<void> => {
    try {
      const userId = Number(req.user?.userId);
      const id = String(req.params.id || "");
      const { ok, leftAt } = await ensureParticipant(id, userId);
      if (!ok) {
        res.status(403).json({ error: "未參與此對話" });
        return;
      }
      if (leftAt) {
        res.status(403).json({ error: "你已離開此群組，無法發送訊息" });
        return;
      }

      const content = String(req.body.content || "").trim();
      const file = req.file;
      if (!content && !file) {
        res.status(400).json({ error: "訊息內容或圖片至少要有一個" });
        return;
      }

      let imageUrl: string | null = null;
      let imagePath: string | null = null;

      if (file) {
        const ext = file.mimetype.split("/")[1] || "jpg";
        const stamp = Date.now();
        const random = Math.random().toString(36).slice(2, 8);
        imagePath = `${id}/${stamp}-${random}.${ext}`;

        // 本機檔案(storage/mediaStore.ts);upsert 預設 false(= 原 storage-js 預設)。
        // 原本的 cacheControl "604800"(7 天)改由 /media 供應端對 chat-images 給同樣的 max-age
        try {
          await mediaStore.upload(CHAT_IMAGE_BUCKET, imagePath, file.buffer, { contentType: file.mimetype });
        } catch (upErr) {
          logger.error("圖片上傳失敗", upErr as Error);
          res.status(dbErrorStatus(upErr)).json({ error: "圖片上傳失敗" });
          return;
        }
        imageUrl = mediaStore.publicUrl(CHAT_IMAGE_BUCKET, imagePath);
      }

      const msg = await db.one<{ id: number; content: string; image_url: string | null; message_type?: string }>(
        `INSERT INTO chat_messages (conversation_id, sender_id, content, image_url, image_path)
         VALUES ($1, $2, $3, $4, $5)
         RETURNING ${MESSAGE_COLS}`,
        [id, userId, content, imageUrl, imagePath],
      );

      // 廣播
      void broadcast(id, "new_message", msg);

      // 通知所有其他「目前還在群組」的參與者（async 不擋回應）
      void notifyConversationRecipients(id, userId, msg).catch((e) =>
        logger.warn("通知 recipients 失敗", {
          error: (e as Error)?.message,
        }),
      );

      res.json(msg);
    } catch (err) {
      logger.error("送訊息失敗", err as Error);
      res.status(dbErrorStatus(err)).json({ error: "送訊息失敗" });
    }
  },
);

/** 推通知給該對話除寄件人外的所有 active 成員 */
async function notifyConversationRecipients(
  conversationId: string,
  senderId: number,
  msg: {
    id: number;
    content: string;
    image_url: string | null;
    message_type?: string;
  },
): Promise<void> {
  // 系統訊息不通知
  if (msg.message_type === "system") return;

  // 取對話資料
  // 原程式不看 error(失敗 = 不通知);新程式 throw → 呼叫端 .catch 記 warn,同樣不通知
  const conv = await db.maybeOne<{ id: string; type: string; title: string }>(
    `SELECT id, type, title FROM chat_conversations WHERE id = $1`,
    [conversationId],
  );
  if (!conv) return;

  // 寄件人顯示名稱
  const senderName = await getUserDisplayName(senderId);

  // active recipients（排除寄件人）
  const recipients = await db.many<{ user_id: number }>(
    `SELECT user_id FROM chat_participants WHERE conversation_id = $1 AND left_at IS NULL AND user_id <> $2`,
    [conversationId, senderId],
  );

  const preview =
    msg.content?.trim() ||
    (msg.image_url ? "📷 圖片" : "");
  const title =
    conv.type === "group" ? `${senderName}（${conv.title}）` : senderName;
  const body =
    preview.length > 80 ? preview.slice(0, 80) + "..." : preview;

  // 並行發
  await Promise.all(
    recipients.map((r) =>
      createNotification({
        userId: r.user_id,
        type: "chat_message",
        title,
        body,
        link: `/chat/${conversationId}`,
        metadata: {
          conversation_id: conversationId,
          message_id: msg.id,
          sender_id: senderId,
        },
      }),
    ),
  );
}

/** POST /api/chat/conversations/:id/read — 標記已讀 */
router.post(
  "/conversations/:id/read",
  authenticateToken,
  async (req: Request, res: Response): Promise<void> => {
    try {
      const userId = Number(req.user?.userId);
      const id = String(req.params.id || "");
      await db.query(
        `UPDATE chat_participants SET last_read_at = $3 WHERE conversation_id = $1 AND user_id = $2`,
        [id, userId, new Date().toISOString()],
      );
      res.json({ success: true });
    } catch (err) {
      logger.error("標記已讀失敗", err as Error);
      res.status(dbErrorStatus(err)).json({ error: "標記已讀失敗" });
    }
  },
);

// ===========================================================
// 群組成員管理（admin only）
// ===========================================================

/** POST /api/chat/conversations/:id/members — 加成員 */
router.post(
  "/conversations/:id/members",
  authenticateToken,
  async (req: Request, res: Response): Promise<void> => {
    try {
      const userId = Number(req.user?.userId);
      const email = req.user?.email || "";
      const id = String(req.params.id || "");
      const { userIds: rawUserIds } = req.body;
      if (!Array.isArray(rawUserIds) || rawUserIds.length === 0) {
        res.status(400).json({ error: "userIds 為必填" });
        return;
      }
      // KD-20(P-22):同一人重複出現 → 去重(舊:ON CONFLICT 同列兩次 21000 → 500);非正整數 → 400
      const parsedIds = rawUserIds.map((x: unknown) => parsePositiveInt(x));
      if (parsedIds.some((x: number | null) => x === null)) {
        res.status(400).json({ error: "userIds 格式錯誤" });
        return;
      }
      const userIds = Array.from(new Set(parsedIds as number[]));
      if (!(await isAdminEmail(email))) {
        res.status(403).json({ error: "僅白名單管理員可管理成員" });
        return;
      }

      // 確認此對話是 group
      // 原程式不看 error:壞 uuid → null → 400(badInputAsNull 保留)
      const conv = await badInputAsNull(
        db.maybeOne<{ type: string }>(`SELECT type FROM chat_conversations WHERE id = $1`, [id]),
      );
      if (!conv || conv.type !== "group") {
        res.status(400).json({ error: "僅群組可加成員" });
        return;
      }

      // 確認操作者是該對話 participant
      const { ok } = await ensureParticipant(id, userId);
      if (!ok) {
        res.status(403).json({ error: "未參與此對話" });
        return;
      }

      // upsert：新成員會新增；之前被踢的人重新加入會把 left_at 設回 null
      const rows = userIds.map((uid: number) => ({
        conversation_id: id,
        user_id: Number(uid),
        role: "member",
        left_at: null,
        last_read_at: new Date().toISOString(),
      }));
      // 陣列 upsert(§6.3 + §6.1)。刻意差異 KD-19(P-17):已在群裡的人**不動 role / last_read_at**(舊:一律覆寫成
      // role='member' → 加一個已在群裡的管理員〔含群主自己〕會把他降成 member);被移出過的人重新加入 = 清 left_at、
      // last_read_at 設成現在(與舊相同)。
      await db.query(
        `INSERT INTO chat_participants (conversation_id, user_id, role, left_at, last_read_at)
         SELECT conversation_id, user_id, role, left_at, last_read_at
           FROM json_populate_recordset(null::chat_participants, $1::json)
         ON CONFLICT (conversation_id, user_id) DO UPDATE
           SET left_at = EXCLUDED.left_at,
               last_read_at = CASE WHEN chat_participants.left_at IS NULL THEN chat_participants.last_read_at
                                   ELSE EXCLUDED.last_read_at END`,
        [db.json(rows)],
      );

      // 系統訊息（每個被加的人各一則）+ 通知被加進群組的人
      // 原程式不看 error(失敗 → 標題退回「群組」)→ 改成丟錯 500(§4.2 ②;id 已驗過)
      const convForNotif = await db.maybeOne<{ title: string }>(
        `SELECT title FROM chat_conversations WHERE id = $1`,
        [id],
      );
      const groupTitle = convForNotif?.title || "群組";
      const inviterName = await getUserDisplayName(userId);

      for (const uid of userIds) {
        const targetId = Number(uid);
        const name = await getUserDisplayName(targetId);
        await insertSystemMessage(id, userId, `${name} 加入了群組`);
        // 推通知給被加的人
        void createNotification({
          userId: targetId,
          type: "chat_added_to_group",
          title: `你被加入群組「${groupTitle}」`,
          body: `${inviterName} 邀請你加入了群組對話`,
          link: `/chat/${id}`,
          metadata: { conversation_id: id, inviter_id: userId },
        }).catch(() => {});
      }

      void broadcast(id, "members_changed", { type: "added", userIds });
      res.json({ success: true });
    } catch (err) {
      logger.error("加成員失敗", err as Error);
      res.status(dbErrorStatus(err)).json({ error: "加成員失敗" });
    }
  },
);

/** DELETE /api/chat/conversations/:id/members/:userId — 移成員 */
router.delete(
  "/conversations/:id/members/:userId",
  authenticateToken,
  async (req: Request, res: Response): Promise<void> => {
    try {
      const requesterEmail = req.user?.email || "";
      const requesterId = Number(req.user?.userId);
      const id = String(req.params.id || "");
      const userId = String(req.params.userId || "");
      const targetId = Number(userId);

      // 自己離開 OR admin 踢人
      const isAdmin = await isAdminEmail(requesterEmail);
      const isSelf = targetId === requesterId;
      if (!isSelf && !isAdmin) {
        res.status(403).json({ error: "僅 admin 可移除其他成員" });
        return;
      }

      // 軟刪除：set left_at = NOW() 而非真的 DELETE，讓被踢的人仍能讀
      // 離開前的訊息（前端 + GET /messages 會用 left_at 過濾）
      const now = new Date().toISOString();
      await db.query(
        `UPDATE chat_participants SET left_at = $3
          WHERE conversation_id = $1 AND user_id = $2
            AND left_at IS NULL`, // 已離開的不重複處理
        [id, targetId, now],
      );

      // 系統訊息
      const targetName = await getUserDisplayName(targetId);
      const sysContent = isSelf
        ? `${targetName} 離開了群組`
        : `${targetName} 已被移出群組`;
      await insertSystemMessage(id, requesterId, sysContent);

      // 通知被移除的人（自己離開不通知）
      if (!isSelf) {
        const convForNotif = await db.maybeOne<{ title: string }>(
          `SELECT title FROM chat_conversations WHERE id = $1`,
          [id],
        );
        const groupTitle = convForNotif?.title || "群組";
        void createNotification({
          userId: targetId,
          type: "chat_removed_from_group",
          title: `你被移出群組「${groupTitle}」`,
          body: "管理員已將你從此群組中移除",
          link: `/chat/${id}`,
          metadata: { conversation_id: id, removed_by: requesterId },
        }).catch(() => {});
      }

      void broadcast(id, "members_changed", {
        type: "removed",
        userIds: [targetId],
      });
      res.json({ success: true });
    } catch (err) {
      logger.error("移除成員失敗", err as Error);
      res.status(dbErrorStatus(err)).json({ error: "移除成員失敗" });
    }
  },
);

// ===========================================================
// 找用戶（讓前端可以挑開 DM 對象 / 群組成員）
// ===========================================================

/** GET /api/chat/users/search?q=... — 搜尋可聊天用戶（不含自己） */
router.get(
  "/users/search",
  authenticateToken,
  async (req: Request, res: Response): Promise<void> => {
    try {
      const me = Number(req.user?.userId);
      const q = String(req.query.q || "").trim();
      // 只用 username / display_name 比對；刻意不開放 email 部分比對，
      // 避免任何登入者用 email ILIKE 確認/收割全站使用者信箱
      // 原本 .or("username.ilike.%s%,display_name.ilike.%s%"):改成參數化 ILIKE(KD-02:`*` 不再是萬用字元)
      const safe = q.replace(/[%_,()]/g, "");
      const pattern = q ? likePattern(safe) : null;
      // 原本沒有 order(.limit(20) 取實體順序的前 20 筆,順序 / 取哪 20 筆都未定義)→ 加 ORDER BY user_id 讓結果穩定
      // (§3.5;對照案例列為無序)
      const data = await db.many<RawUser>(
        `SELECT user_id, username AS name, display_name, email, avatar_url
           FROM users
          WHERE user_id <> $1
            AND ($2::text IS NULL OR username ILIKE $2 OR display_name ILIKE $2)
          ORDER BY user_id
          LIMIT 20`,
        [me, pattern],
      );
      const enriched = await enrichUsersWithAdminName(data);
      res.json(enriched);
    } catch (err) {
      const e = err as { message?: string; details?: string; hint?: string; code?: string };
      logger.error("搜尋用戶失敗", err as Error, {
        message: e?.message,
        details: e?.details,
        hint: e?.hint,
        code: e?.code,
      });
      res.status(dbErrorStatus(err)).json({ error: "搜尋用戶失敗" });
    }
  },
);

/** GET /api/chat/admins — 取所有 active admin（給客戶當作可聯絡的對象） */
router.get(
  "/admins",
  authenticateToken,
  async (_req: Request, res: Response): Promise<void> => {
    try {
      // 原程式這條與下一條都不看 error → 改成丟錯 500(§4.2 ②)
      const whitelist = await db.many<{ email: string | null; display_name: string | null; note: string | null }>(
        `SELECT email, display_name, note FROM admin_whitelist WHERE is_active = true`,
      );
      const emails = whitelist.map((w) => w.email).filter(Boolean) as string[];
      if (emails.length === 0) {
        res.json([]);
        return;
      }
      const users = await db.many<{ email: string | null; [k: string]: unknown }>(
        // 原本沒有 order(實體順序)→ 加 ORDER BY user_id(§3.5;對照案例列為無序)
        `SELECT user_id, username AS name, display_name, email, avatar_url FROM users WHERE email = ANY($1::text[]) ORDER BY user_id`,
        [emails],
      );

      const wlMap = new Map<string, { display_name: string | null; note: string | null }>();
      whitelist.forEach((w) => {
        if (w.email) wlMap.set(w.email, { display_name: w.display_name, note: w.note });
      });

      const result = users.map((u) => {
        const wl = u.email ? wlMap.get(u.email) : null;
        return {
          ...u,
          admin_display_name: wl?.display_name || null,
          admin_note: wl?.note || null,
        };
      });
      res.json(result);
    } catch (err) {
      logger.error("取得 admin 列表失敗", err as Error);
      res.status(dbErrorStatus(err)).json({ error: "取得 admin 列表失敗" });
    }
  },
);

export default router;
