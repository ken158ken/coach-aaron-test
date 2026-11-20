/**
 * @fileoverview 即時事件的送出端(取代 supabaseAdmin.channel(...).send({ type: "broadcast", ... }))
 *
 *   await publishToConversation(conversationId, "new_message", msg);              // 該對話目前的成員
 *   await publishToConversation(id, "members_changed", { type: "removed", userIds }, { alsoUserIds: userIds });
 *   await publishToUser(userId, "new_notification", row);                          // 單一使用者
 *
 * **交易關係**:資料寫入成功(已 COMMIT)之後才呼叫;若寫入在 `db.tx` 裡,把交易物件傳進 `{ q: t }`——
 * NOTIFY 只在 COMMIT 時送出,ROLLBACK 就不會送(PG 的 NOTIFY 是交易性的)。沒傳 q 時走連線池、單獨一句
 * (autocommit),所以呼叫端必須在寫入已確定之後才呼叫(目前兩處都是 INSERT … RETURNING 成功之後)。
 *
 * **順序**:同一行程內的 publish 依呼叫順序排隊送出(一次一句),所以「新訊息 → 成員變動」這類先後在
 * 收件端保持不變。佇列有上限(MAX_PENDING),超過就丟棄並記 warn——瀏覽器重連 / 定期輪詢會從資料庫補回。
 *
 * 失敗會 reject(呼叫端照舊 try/catch 記 warn、不阻擋主流程,與原本廣播失敗的處理相同)。
 *
 * @module realtime/publish
 */
import { db, type Queryable } from "../db/index.js";
import { encodeEnvelope, NOTIFY_CHANNEL, type RtEnvelope, type RtEventName } from "./protocol.js";

const NOTIFY_SQL = `SELECT pg_notify($1, $2)`;
const MAX_PENDING = 1000;

let chain: Promise<unknown> = Promise.resolve();
let pending = 0;

async function send(env: RtEnvelope, q?: Queryable): Promise<void> {
  const text = encodeEnvelope(env);
  if (q) {
    await q.query(NOTIFY_SQL, [NOTIFY_CHANNEL, text]);
    return;
  }
  if (pending >= MAX_PENDING) throw new Error(`realtime: 送出佇列已滿(${MAX_PENDING}),事件丟棄`);
  pending++;
  const run = chain.then(() => db.query(NOTIFY_SQL, [NOTIFY_CHANNEL, text]));
  chain = run.catch(() => undefined).finally(() => {
    pending--;
  });
  await run;
}

export interface PublishOptions {
  /** 在交易內送出(COMMIT 才生效) */
  q?: Queryable;
}

/** 推給「該對話目前的成員」(收件端分派當下查 chat_participants.left_at IS NULL) */
export function publishToConversation(
  conversationId: string,
  event: Extract<RtEventName, "new_message" | "members_changed">,
  payload: Record<string, unknown>,
  opts: PublishOptions & { alsoUserIds?: number[] } = {},
): Promise<void> {
  const x = (opts.alsoUserIds ?? []).map(Number).filter((n) => Number.isInteger(n) && n > 0);
  return send({ v: 1, s: "conv", k: conversationId, e: event, p: payload, ...(x.length ? { x } : {}) }, opts.q);
}

/** 推給單一使用者 */
export function publishToUser(
  userId: number,
  event: Extract<RtEventName, "new_notification">,
  payload: Record<string, unknown>,
  opts: PublishOptions = {},
): Promise<void> {
  return send({ v: 1, s: "user", k: Number(userId), e: event, p: payload }, opts.q);
}
