/** routes/chatCron.ts —— 起始案例(改寫者負責補齊該檔全部端點) */
import { defineCases } from "../lib/define.js";

export default defineCases("chatCron", [
  { name: "清聊天 cron(Storage remove + 刪過期訊息)", method: "GET", path: "/api/cron/cleanup-chat", headers: { authorization: "Bearer contract-cron-secret-0123456789abcdef" }, write: true },
  { name: "cron 沒帶密鑰 → 401", method: "GET", path: "/api/cron/cleanup-chat" },
]);
