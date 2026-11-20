/**
 * 會員端匯出路由
 *
 * GET /api/export/my-chats          → 取得自己的所有對話列表（供會員中心顯示）
 * GET /api/export/chat/:id?format=  → 匯出單一對話（md/txt/xlsx/docx）
 *
 * 安全：只能匯出自己參與的對話
 */

import express, { Request, Response, Router } from "express";
import { badInputAsNull, db } from "../db/index.js";
import { authenticateToken } from "../middleware/auth.js";
import { logger } from "../utils/logger.js";
import {
  setDownloadHeaders,
  chatToMd,
  chatToTxt,
  chatToXlsx,
  chatToDocx,
  type ChatExportMessage,
} from "../utils/exportHelpers.js";
import { format as dateFmt } from "date-fns/format";
import { toZonedTime } from "date-fns-tz/toZonedTime";

const router: Router = express.Router();
const TZ = "Asia/Taipei";

// ===== SQL(具名常數;值一律 $n 參數)=====

type EmbeddedUser = { display_name?: string; username?: string; email?: string } | null;

/**
 * 我的對話列表(原 export.ts:42):
 *   id, type, name, created_at, chat_participants!inner(user_id), chat_messages(count)
 *   .eq("chat_participants.user_id", userId)
 * !inner + 對嵌入欄位過濾 → EXISTS 過濾父列、子陣列只含該使用者那一列(規範 §5.3);rel(count) → [{"count": n}](§5.4)。
 * KD-05:原本選 chat_conversations.name,雲端欄位叫 title → 永遠 500;改成 title AS name。
 */
const MY_CHATS_SQL = `
  SELECT c.id, c.type, c.title AS name, c.created_at,
         (SELECT jsonb_agg(p) FROM (
            SELECT user_id FROM chat_participants WHERE conversation_id = c.id AND user_id = $1
          ) p) AS chat_participants,
         coalesce((SELECT jsonb_agg(m) FROM (
            SELECT count(*) AS count FROM chat_messages WHERE conversation_id = c.id
          ) m), '[]'::jsonb) AS chat_messages
    FROM chat_conversations c
   WHERE EXISTS (SELECT 1 FROM chat_participants WHERE conversation_id = c.id AND user_id = $1)
   ORDER BY c.created_at DESC`;

/** 對話成員 + users(display_name, username, email)(多對一嵌入,§5.1) */
const PARTICIPANT_USER_COLS = `chat_participants.user_id,
         (SELECT to_jsonb(u) FROM (
            SELECT users.display_name, users.username, users.email FROM users WHERE users.user_id = chat_participants.user_id
          ) u) AS users`;

/** DM 的對方(.neq(user_id).limit(1).maybeSingle();原本沒有 order) */
const DM_PARTNER_SQL = `
  SELECT ${PARTICIPANT_USER_COLS}
    FROM chat_participants
   WHERE chat_participants.conversation_id = $1 AND chat_participants.user_id <> $2
   LIMIT 1`;

function fmtTime(iso: string): string {
  try {
    return dateFmt(toZonedTime(new Date(iso), TZ), "yyyy-MM-dd HH:mm");
  } catch {
    return iso;
  }
}

// ===== GET /api/export/my-chats =====
// 傳回登入者參與的所有對話，供前端顯示清單

router.get("/my-chats", authenticateToken, async (req: Request, res: Response) => {
  const userId = req.user!.userId;

  let data: Array<{ id: string; type: string; name: string; created_at: string; chat_messages: unknown }>;
  try {
    data = await db.many(MY_CHATS_SQL, [userId]);
  } catch (e) {
    logger.error("取得對話列表失敗", { error: e instanceof Error ? e.message : String(e) });
    return res.status(500).json({ error: "取得對話列表失敗" });
  }

  // 補齊 other_name（DM 的對方名稱）
  const result = await Promise.all(
    (data || []).map(async (conv) => {
      let displayName = conv.name || `對話 ${conv.id.slice(0, 8)}`;
      if (conv.type === "dm") {
        const parts = await db.maybeOne<{ user_id: number; users: EmbeddedUser }>(DM_PARTNER_SQL, [conv.id, userId]);
        if (parts) {
          const u = parts.users;
          displayName = u?.display_name || u?.username || u?.email || displayName;
        }
      }
      const msgCount = (conv.chat_messages as unknown as { count: number }[])?.[0]?.count ?? 0;
      return {
        id: conv.id,
        type: conv.type,
        name: displayName,
        message_count: msgCount,
        created_at: conv.created_at,
      };
    }),
  );

  res.json({ conversations: result });
});

// ===== GET /api/export/chat/:id?format= =====

router.get("/chat/:id", authenticateToken, async (req: Request, res: Response) => {
  const userId = req.user!.userId;
  const { id } = req.params;
  const format = (req.query.format as string || "txt").toLowerCase();

  if (!["md", "txt", "xlsx", "docx"].includes(format)) {
    return res.status(400).json({ error: "format 必須是 md / txt / xlsx / docx" });
  }

  // 確認是自己的對話
  // 原程式不看 error:壞 uuid(22P02)→ null → 403(badInputAsNull 保留這條;連線錯誤 → 500)
  const participation = await badInputAsNull(
    db.maybeOne(`SELECT role FROM chat_participants WHERE conversation_id = $1 AND user_id = $2`, [id, userId]),
  );

  if (!participation) {
    return res.status(403).json({ error: "無權限匯出此對話" });
  }

  // 取對話資訊
  // KD-05:原本選 chat_conversations.name(雲端叫 title)→ 永遠錯誤 → 404;改成 title AS name
  const conv = await badInputAsNull(
    db.maybeOne<{ id: string; type: string; name: string }>(
      `SELECT id, type, title AS name FROM chat_conversations WHERE id = $1`,
      [id],
    ),
  );

  if (!conv) {
    return res.status(404).json({ error: "找不到此對話" });
  }

  // 取所有對話成員的顯示名稱（建 senderMap）
  const participants = await db.many<{ user_id: number; users: EmbeddedUser }>(
    `SELECT ${PARTICIPANT_USER_COLS} FROM chat_participants WHERE chat_participants.conversation_id = $1`,
    [id],
  );

  const senderMap = new Map<number, string>();
  for (const p of participants) {
    const u = p.users;
    const name = u?.display_name || u?.username || u?.email || `用戶${p.user_id}`;
    senderMap.set(p.user_id, name);
  }

  // 取所有訊息（不做 FK join）
  let rawMsgs: Array<{ id: number; sender_id: number; content: string | null; image_url: string | null; message_type: string; created_at: string }>;
  try {
    // LIMIT 1000:保留 PostgREST 預設上限(規範 §3.6,chat_messages 會一直長)
    rawMsgs = await db.many(
      `SELECT id, sender_id, content, image_url, message_type, created_at
         FROM chat_messages
        WHERE conversation_id = $1
        ORDER BY created_at ASC
        LIMIT 1000`,
      [id],
    );
  } catch (e) {
    logger.error("取得訊息失敗", { error: e instanceof Error ? e.message : String(e) });
    return res.status(500).json({ error: "取得訊息失敗" });
  }

  // 組對話名稱
  let convName = conv.name || "";
  if (conv.type === "dm") {
    const partner = await db.maybeOne<{ user_id: number; users: EmbeddedUser }>(DM_PARTNER_SQL, [id, userId]);
    if (partner) {
      const u = partner.users;
      convName = u?.display_name || u?.username || u?.email || convName;
    }
  }
  if (!convName) convName = `對話 ${id.slice(0, 8)}`;

  // 整理訊息
  const msgs: ChatExportMessage[] = rawMsgs.map((m) => ({
    time: fmtTime(m.created_at),
    sender: senderMap.get(m.sender_id) || `用戶${m.sender_id}`,
    content: m.content || "",
    imageUrl: m.image_url,
    isSystem: m.message_type === "system",
  }));

  const safeTitle = convName.replace(/[\\/:*?"<>|]/g, "_");
  const dateStr = dateFmt(new Date(), "yyyyMMdd");
  const filename = `對話_${safeTitle}_${dateStr}.${format}`;

  try {
    setDownloadHeaders(res, filename, format);
    let buf: Buffer;
    switch (format) {
      case "md":   buf = chatToMd(msgs, convName);          break;
      case "txt":  buf = chatToTxt(msgs, convName);         break;
      case "xlsx": buf = await chatToXlsx(msgs, convName);  break;
      case "docx": buf = await chatToDocx(msgs, convName);  break;
      default:     buf = chatToTxt(msgs, convName);
    }
    res.send(buf);
  } catch (err) {
    logger.error("匯出對話失敗", { error: (err as Error).message });
    res.status(500).json({ error: "匯出失敗，請稍後再試" });
  }
});

export default router;
