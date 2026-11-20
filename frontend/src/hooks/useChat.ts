/**
 * useChat — 載入對話清單、訊息、訂閱新訊息
 * @module hooks/useChat
 */

import { useCallback, useEffect, useRef, useState } from "react";
import {
  chatService,
  type ChatConversation,
  type ChatMessage,
} from "@/services/social/chat.service";
import { subscribeConversation } from "@/services/social/realtime.service";

/** 載自己的對話清單 + 提供 refresh */
export function useConversations(): {
  conversations: ChatConversation[];
  loading: boolean;
  refresh: () => Promise<void>;
} {
  const [conversations, setConversations] = useState<ChatConversation[]>([]);
  const [loading, setLoading] = useState(true);

  const refresh = useCallback(async () => {
    try {
      setLoading(true);
      const data = await chatService.listConversations();
      setConversations(data);
    } catch (err) {
      console.error("載入對話失敗", err);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    refresh();
  }, [refresh]);

  return { conversations, loading, refresh };
}

/** 載某對話的訊息 + 訂閱新訊息 + 樂觀更新工具 */
export function useConversationMessages(conversationId: string | null): {
  messages: ChatMessage[];
  loading: boolean;
  appendLocal: (m: ChatMessage) => void;
  /** 用真實訊息替換樂觀更新的暫時訊息（依 tempId） */
  replaceLocal: (tempId: number, real: ChatMessage) => void;
  /** 移除暫時訊息（送出失敗時呼叫） */
  removeLocal: (id: number) => void;
  refresh: () => Promise<void>;
} {
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [loading, setLoading] = useState(false);
  const seenIds = useRef<Set<number>>(new Set());

  const refresh = useCallback(async () => {
    if (!conversationId) {
      setMessages([]);
      seenIds.current.clear();
      return;
    }
    try {
      setLoading(true);
      const data = await chatService.getMessages(conversationId, { limit: 50 });
      seenIds.current = new Set(data.map((m) => m.id));
      setMessages(data);
    } catch (err) {
      console.error("載入訊息失敗", err);
    } finally {
      setLoading(false);
    }
  }, [conversationId]);

  const appendLocal = useCallback((m: ChatMessage) => {
    if (!m || typeof m.id !== "number") return;
    if (seenIds.current.has(m.id)) return;
    seenIds.current.add(m.id);
    setMessages((prev) => [...prev, m]);
  }, []);

  const replaceLocal = useCallback(
    (tempId: number, real: ChatMessage) => {
      seenIds.current.delete(tempId);
      seenIds.current.add(real.id);
      setMessages((prev) =>
        prev.map((m) => (m.id === tempId ? real : m)),
      );
    },
    [],
  );

  const removeLocal = useCallback((id: number) => {
    seenIds.current.delete(id);
    setMessages((prev) => prev.filter((m) => m.id !== id));
  }, []);

  useEffect(() => {
    refresh();
  }, [refresh]);

  /**
   * 補漏:即時連線連上 / 重連後重抓最新一頁,只補進還沒有的訊息(不覆蓋畫面上的樂觀更新)。
   * 若最新一頁跟手上的完全沒有交集(斷線期間超過一頁的新訊息)→ 整個換成最新一頁。
   */
  const resync = useCallback(async () => {
    if (!conversationId) return;
    try {
      const data = await chatService.getMessages(conversationId, { limit: 50 });
      const known = seenIds.current;
      if (known.size > 0 && data.length >= 50 && !data.some((m) => known.has(m.id))) {
        seenIds.current = new Set(data.map((m) => m.id));
        setMessages(data);
        return;
      }
      const fresh = data.filter((m) => !known.has(m.id));
      if (!fresh.length) return;
      fresh.forEach((m) => known.add(m.id));
      setMessages((prev) =>
        [...prev, ...fresh].sort(
          (a, b) => Date.parse(a.created_at) - Date.parse(b.created_at),
        ),
      );
    } catch {
      /* 下次重連 / 重新整理再補 */
    }
  }, [conversationId]);

  // 即時訂閱(SSE;伺服器只推「目前是成員」的對話)
  useEffect(() => {
    if (!conversationId) return;
    const unsub = subscribeConversation(conversationId, {
      onNewMessage: (m) => appendLocal(m),
      onResync: () => void resync(),
    });
    return unsub;
  }, [conversationId, appendLocal, resync]);

  return { messages, loading, appendLocal, replaceLocal, removeLocal, refresh };
}
