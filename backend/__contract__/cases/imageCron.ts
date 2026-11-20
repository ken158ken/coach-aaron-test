/**
 * routes/imageCron.ts(G3 改寫:7 條查詢;2 個端點)
 * - cleanup-images:引用集合(16 張來源表,動態表名 / 欄位 → sqlIdent 白名單)、軟刪除清理(fixture 33:courses 3001 / lessons 3002 /
 *   articles 3001 刪除超過 30 天 → 圖片欄設 NULL + Storage 整個資料夾刪除;courses 3002 無圖、3003 剛刪 → 不動)。
 *   本站 Storage 網址含 SUPABASE_URL(兩邊假閘道埠不同)→ 假資料裡沒有任何一邊認得的 storage 網址 → 引用集合為空 →
 *   temp / 孤兒兩步兩邊都跳過(回應的 errors 一樣)。若有任何來源表查詢失敗,errors 會少一條「引用集合為空」→ 比對抓得到。
 * - smoke:INSERT + DELETE 測試使用者、三張核心表可讀、文章 AEO 欄位(selectWithFallback)。
 */
import { defineCases } from "../lib/define.js";

const CRON = { authorization: "Bearer contract-cron-secret-0123456789abcdef" };
const DURATION = { path: "$.durationMs", reason: "執行耗時(毫秒),兩邊各自計時" };

export default defineCases("imageCron", [
  { name: "圖片清理 未帶 secret → 401", method: "GET", path: "/api/cron/cleanup-images", expectStatus: 401 },
  { name: "圖片清理 secret 錯 → 401", method: "GET", path: "/api/cron/cleanup-images", headers: { authorization: "Bearer nope" }, expectStatus: 401 },
  { name: "圖片清理 完整執行(軟刪除 3 筆)", method: "GET", path: "/api/cron/cleanup-images", headers: CRON, write: true, ignore: [DURATION] },
  { name: "煙霧測試 未帶 secret → 401", method: "GET", path: "/api/cron/smoke", expectStatus: 401 },
  { name: "煙霧測試 完整執行", method: "GET", path: "/api/cron/smoke", headers: CRON, write: true },
]);
