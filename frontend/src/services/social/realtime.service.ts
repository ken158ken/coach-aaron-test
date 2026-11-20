/**
 * Realtime 訂閱封裝
 * @module services/realtime.service
 *
 * 底層是一條 SSE 連線(realtime.client.ts,`GET /api/realtime/stream`,必須登入)。伺服器只推
 * 「本人的通知」與「他目前是成員的對話」的事件;這裡在本機依 conversation_id 分派給各個訂閱者。
 * 對外介面與原本(Supabase Realtime 版)相同:subscribeConversation / subscribeMany 同步回傳 cleanup。
 *
 * 新增:
 *   - onResync:連上 / 重連 / 伺服器要求時呼叫 → 訂閱者從 REST 重抓(補斷線期間漏掉的事件)
 *   - subscribeNotifications:本人的 new_notification(取代 useNotifications 直接訂閱 `user-{id}` 頻道)
 *   - setRealtimeIdentity:登入 / 登出 / 換人時由 useNotifications 呼叫(登出立即關閉連線)
 */

import { getAuthToken, getBaseURL } from "../api";
import type { ChatMessage } from "./chat.service";
import { RealtimeClient, type RealtimeEventName } from "./realtime.client";

type NewMessageHandler = (msg: ChatMessage) => void;
type MembersChangedHandler = (data: {
  type: "added" | "removed";
  userIds: number[];
}) => void;

interface SubscribeOptions {
  onNewMessage?: NewMessageHandler;
  onMembersChanged?: MembersChangedHandler;
  /** 重連後請重抓(可能漏了事件) */
  onResync?: () => void;
}

let _client: RealtimeClient | null = null;

/** 本分頁唯一的連線(SSR 時不建立) */
function client(): RealtimeClient | null {
  if (typeof window === "undefined") return null;
  if (_client) return _client;
  _client = new RealtimeClient({
    fetch: (url, init) => window.fetch(url, init),
    url: () => `${getBaseURL()}/api/realtime/stream`,
    getToken: getAuthToken,
    doc: document,
    win: window,
    log: (msg, detail) => console.warn(msg, detail ?? ""),
  });
  return _client;
}

/** 登入身分(user_id)或 null(登出)。換人會用新身分重連;登出立即關閉。 */
export function setRealtimeIdentity(userId: string | number | null): void {
  client()?.setIdentity(userId);
}

/** 訂閱單一對話;回傳 unsubscribe function。 */
export function subscribeConversation(
  conversationId: string,
  opts: SubscribeOptions,
): () => void {
  const c = client();
  if (!c) return () => {};
  return c.subscribe((event: RealtimeEventName, data: unknown) => {
    if (event === "resync") {
      opts.onResync?.();
      return;
    }
    const d = data as { conversation_id?: string } | null;
    if (!d || d.conversation_id !== conversationId) return;
    if (event === "new_message") opts.onNewMessage?.(data as ChatMessage);
    else if (event === "members_changed") {
      const { type, userIds } = data as { type: "added" | "removed"; userIds: number[] };
      opts.onMembersChanged?.({ type, userIds });
    }
  });
}

/**
 * 一次訂閱多個對話（給全域通知用）
 * onUnknown:收到**不在清單裡**的對話事件(別人剛開給你的 DM、你剛被加進的群組)→ 呼叫端重抓對話清單
 * (伺服器只推你是成員的對話,所以「不認得」= 清單過期;既有問題清單「新 DM 要等 60 秒輪詢」)。
 */
export function subscribeMany(
  conversationIds: string[],
  onMessage: NewMessageHandler,
  onResync?: () => void,
  onUnknown?: (conversationId: string) => void,
): () => void {
  const c = client();
  if (!c) return () => {};
  const ids = new Set(conversationIds);
  return c.subscribe((event, data) => {
    if (event === "resync") {
      onResync?.();
      return;
    }
    if (event !== "new_message" && event !== "members_changed") return;
    const cid = (data as { conversation_id?: string } | null)?.conversation_id;
    if (!cid) return;
    if (!ids.has(cid)) {
      onUnknown?.(cid);
      return;
    }
    if (event === "new_message") onMessage(data as ChatMessage);
  });
}

/** 本人的站內通知(new_notification);onResync = 重連後請重抓清單 */
export function subscribeNotifications<T = unknown>(
  onNotification: (n: T) => void,
  onResync?: () => void,
): () => void {
  const c = client();
  if (!c) return () => {};
  return c.subscribe((event, data) => {
    if (event === "resync") onResync?.();
    else if (event === "new_notification") onNotification(data as T);
  });
}
