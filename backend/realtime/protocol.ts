/**
 * @fileoverview 即時通訊的跨行程訊息格式(PostgreSQL NOTIFY 酬載)
 *
 * 寫入端(任何一個 aaron-web 行程)`SELECT pg_notify('aaron_rt', <信封 JSON>)`;每個行程的專用 LISTEN 連線
 * 收到後交給 hub 分派給**本行程**的 SSE 連線。藍綠換版時兩個容器同時在線,寫入可能發生在任一個,
 * 所以一律經資料庫,不在行程內直接分派。設計見 docs/即時通訊.md。
 *
 * 信封只描述「範圍」(某對話的成員 / 某位使用者),**不帶收件人清單**:收件人由收到的行程在分派當下
 * 查資料庫決定(成員資格變動立即生效)。
 *
 * NOTIFY 酬載上限 8000 bytes(PG 編譯期常數)。超過 NOTIFY_MAX_BYTES 時,有 id 的事件改送參照
 * `ref`(收到的行程依 id 從資料庫讀回同樣欄位,前端拿到的內容不變);其他事件丟掉大欄位並標 `trunc`。
 *
 * @module realtime/protocol
 */

/** LISTEN / NOTIFY 頻道名 */
export const NOTIFY_CHANNEL = "aaron_rt";

/** 信封 JSON 的位元組上限(PG 上限 8000,留餘裕給頻道名等) */
export const NOTIFY_MAX_BYTES = 7800;

/** 會送到瀏覽器的業務事件(名稱與舊 Supabase broadcast 的 event 相同) */
export type RtEventName = "new_message" | "members_changed" | "new_notification";
export const RT_EVENTS: readonly RtEventName[] = ["new_message", "members_changed", "new_notification"];

/** 內容過大時可依 id 從資料庫讀回的表 */
export type RefTable = "chat_messages" | "notifications";

export interface RtEnvelope {
  v: 1;
  /** 範圍:conv = 該對話目前的成員(chat_participants.left_at IS NULL);user = 單一使用者 */
  s: "conv" | "user";
  /** conv → 對話 uuid;user → user_id */
  k: string | number;
  e: RtEventName;
  /** 事件內容(與舊 broadcast 的 payload 相同) */
  p?: Record<string, unknown>;
  /** 內容過大 → 改送參照,收到的行程依 id 讀回 */
  ref?: { t: RefTable; id: number };
  /** 內容過大且無法參照 → 只送剩下的欄位 */
  trunc?: true;
  /** 額外收件人(members_changed removed:被移出的人要知道自己被移出,但他已不是成員) */
  x?: number[];
}

/**
 * 從資料庫讀回事件內容的 SQL(欄位與順序必須與寫入端 RETURNING 相同,前端拿到的 JSON 才一致):
 *   chat_messages → routes/chat.ts 的 MESSAGE_COLS
 *   notifications → utils/notifications.ts createNotification 的 RETURNING
 * realtime/__tests__/protocol.test.ts 會讀原始碼確認兩邊欄位一致。
 */
export const HYDRATE_CHAT_MESSAGE_SQL = `SELECT id, conversation_id, sender_id, content, image_url, message_type, expires_at, created_at FROM chat_messages WHERE id = $1`;
export const HYDRATE_NOTIFICATION_SQL = `SELECT id, user_id, type, title, body, link, icon_url, metadata, is_read, created_at FROM notifications WHERE id = $1`;

const REF_FOR_EVENT: Partial<Record<RtEventName, RefTable>> = {
  new_message: "chat_messages",
  new_notification: "notifications",
};

function byteLen(s: string): number {
  return Buffer.byteLength(s, "utf8");
}

/** 信封 → NOTIFY 酬載文字(保證 ≤ NOTIFY_MAX_BYTES) */
export function encodeEnvelope(env: RtEnvelope): string {
  const full = JSON.stringify(env);
  if (byteLen(full) <= NOTIFY_MAX_BYTES) return full;

  const table = REF_FOR_EVENT[env.e];
  const id = env.p?.id;
  if (table && typeof id === "number" && Number.isInteger(id)) {
    const slim: RtEnvelope = { v: 1, s: env.s, k: env.k, e: env.e, ref: { t: table, id }, ...(env.x ? { x: env.x } : {}) };
    const text = JSON.stringify(slim);
    if (byteLen(text) <= NOTIFY_MAX_BYTES) return text;
  }
  // 沒有 id 可參照(members_changed 的 userIds 極長之類):只留 type,前端收到後本來就會重新載入對話
  const p: Record<string, unknown> = {};
  if (env.p && typeof env.p.type === "string") p.type = env.p.type;
  const minimal: RtEnvelope = { v: 1, s: env.s, k: env.k, e: env.e, p, trunc: true };
  const text = JSON.stringify(minimal);
  if (byteLen(text) > NOTIFY_MAX_BYTES) throw new Error("realtime: 信封過大(範圍鍵異常)");
  return text;
}

/** NOTIFY 酬載文字 → 信封;格式不對回 null(不信任:任何能連資料庫的人都能 NOTIFY) */
export function decodeEnvelope(text: string): RtEnvelope | null {
  let o: unknown;
  try {
    o = JSON.parse(text);
  } catch {
    return null;
  }
  if (!o || typeof o !== "object") return null;
  const env = o as Record<string, unknown>;
  if (env.v !== 1) return null;
  if (!RT_EVENTS.includes(env.e as RtEventName)) return null;
  if (env.s === "conv") {
    if (typeof env.k !== "string" || !/^[0-9a-f-]{36}$/i.test(env.k)) return null;
  } else if (env.s === "user") {
    if (typeof env.k !== "number" || !Number.isInteger(env.k) || env.k <= 0) return null;
  } else return null;
  if (env.p !== undefined && (env.p === null || typeof env.p !== "object" || Array.isArray(env.p))) return null;
  if (env.ref !== undefined) {
    const r = env.ref as Record<string, unknown> | null;
    if (!r || (r.t !== "chat_messages" && r.t !== "notifications") || typeof r.id !== "number" || !Number.isInteger(r.id)) return null;
  }
  if (env.p === undefined && env.ref === undefined) return null;
  if (env.x !== undefined && (!Array.isArray(env.x) || !env.x.every((n) => typeof n === "number" && Number.isInteger(n) && n > 0))) return null;
  return env as unknown as RtEnvelope;
}

/**
 * 給對照測試用:信封對應到舊 Supabase broadcast 的頻道名(conv-{uuid} / user-{id})。
 * 正式程式不靠頻道名分派(瀏覽器端沒有「頻道」可訂閱)。
 */
export function legacyTopicOf(env: Pick<RtEnvelope, "s" | "k">): string {
  return env.s === "conv" ? `conv-${env.k}` : `user-${env.k}`;
}
