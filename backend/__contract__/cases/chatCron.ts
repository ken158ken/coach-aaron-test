/** routes/chatCron.ts(G1 改寫:8 條查詢 / 1 端點;fixture 31-g1-chat.sql 補過期資料)
 * W6:過期訊息的圖檔真的在 chat-images(dev/fixtures/media/)→ 刪檔結果逐檔比。超過 1000 則(KD-13)在 storage/__tests__/cron.test.ts。 */
import { defineCases } from "../lib/define.js";

const CRON = { authorization: "Bearer contract-cron-secret-0123456789abcdef" };

export default defineCases("chatCron", [
  {
    name: "清聊天 cron(Storage remove + 刪過期訊息 / 通知 / 悄悄話 + 空對話)",
    method: "GET", path: "/api/cron/cleanup-chat", headers: CRON, write: true,
  },
  { name: "cron 沒帶密鑰 → 401", method: "GET", path: "/api/cron/cleanup-chat", expectStatus: 401 },
  { name: "cron 密鑰錯 → 401", method: "GET", path: "/api/cron/cleanup-chat", headers: { authorization: "Bearer wrong" }, expectStatus: 401 },
  { name: "cron 不能用會員 JWT", as: "admin", method: "GET", path: "/api/cron/cleanup-chat", expectStatus: 401 },
]);
