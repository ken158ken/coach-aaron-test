/**
 * @fileoverview GET /api/realtime/stream — SSE(Server-Sent Events)長連線
 *
 * 驗證:沿用 middleware/auth.ts 的 authenticateToken(`Authorization: Bearer` 或 httpOnly cookie `token`)。
 *   前端用 fetch 串流讀取(可帶 Bearer,與其他 API 一致),同源時 cookie 也會帶;**長效 JWT 不放在網址**。
 *   未登入 / token 無效 → 401(與其他 API 相同)。
 *
 * 一條連線多工:伺服器依身分決定推什麼(本人的通知 + 他目前是成員的對話的訊息 / 成員變動)。
 * **沒有任何查詢參數**會影響收件範圍——頻道名不存在,無從猜測或指定。
 *
 * 事件(見 docs/即時通訊.md §3):
 *   retry: 3000                    給原生 EventSource 用戶端的重連間隔提示(我們的前端自己退避)
 *   event: hello                   連上、LISTEN 已就緒 → 前端從 REST 重抓(補漏)
 *   event: new_message             data = chat_messages 列(與舊 broadcast payload 相同)
 *   event: members_changed         data = { type, userIds, conversation_id }
 *   event: new_notification        data = notifications 列(與舊 broadcast payload 相同)
 *   event: resync                  伺服器可能漏了事件(LISTEN 重連等)→ 前端重抓
 *   event: reconnect               伺服器要關閉這條連線(換版 / token 到期)→ 前端重連
 *   `: ping`                       每 RT_HEARTBEAT_MS(預設 20 秒)一次的註解行,避免 Cloudflare 約 100 秒閒置斷線
 *
 * @module realtime/stream
 */
import express, { type Request, type Response, type Router, type Express } from "express";
import { authenticateToken } from "../middleware/auth.js";
import { logger } from "../utils/logger.js";
import { getRealtime, sseFrame } from "./hub.js";

const LISTEN_READY_TIMEOUT_MS = 5_000;

const router: Router = express.Router();

router.get("/stream", authenticateToken, async (req: Request, res: Response): Promise<void> => {
  const userId = Number(req.user?.userId);
  if (!Number.isInteger(userId) || userId <= 0) {
    res.status(401).json({ error: "未登入" });
    return;
  }
  const { hub, listener } = getRealtime();

  // LISTEN 必須先就緒:hello 之後前端會重抓,之後的事件一定要收得到,中間不能有縫
  try {
    await listener.ready(LISTEN_READY_TIMEOUT_MS);
  } catch {
    res.setHeader("Retry-After", "5");
    res.setHeader("Cache-Control", "no-store");
    res.status(503).json({ error: "即時通訊暫時無法使用" });
    return;
  }
  if (req.socket.destroyed) return; // 等待期間用戶端已離開

  const admit = hub.admit(userId);
  if (!admit.ok) {
    res.setHeader("Retry-After", admit.status === 429 ? "30" : "10");
    res.setHeader("Cache-Control", "no-store");
    res.status(admit.status).json({ error: admit.status === 429 ? "連線數過多(請關閉部分分頁)" : "伺服器忙碌,稍後重試" });
    return;
  }

  res.status(200);
  res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
  res.setHeader("Cache-Control", "no-store, no-transform");
  res.setHeader("X-Accel-Buffering", "no"); // nginx(relay / router)不要緩衝
  res.setHeader("Connection", "keep-alive");
  res.flushHeaders();
  req.socket.setTimeout(0);
  req.socket.setNoDelay(true);
  req.socket.setKeepAlive(true, 30_000);

  const exp = (req.user as { exp?: number } | undefined)?.exp;
  const conn = hub.add(userId, res, typeof exp === "number" ? exp * 1000 : undefined);
  const release = () => hub.remove(conn);
  // 只聽 res 的 close(socket 關閉);req 的 close 在某些 Node 版本於讀完請求時就觸發,不能用
  res.on("close", release);
  res.on("error", release);

  res.write(`retry: 3000\n\n`);
  res.write(sseFrame("hello", { instance: hub.instanceId, heartbeatMs: hub.limits.heartbeatMs }));
  logger.debug("SSE 連線建立", { userId, connections: hub.connectionCount });
});

/** 掛載 /api/realtime/*(由 routes/index.ts 呼叫) */
export function registerRealtime(app: Express): void {
  app.use("/api/realtime", router);
}

export default router;
