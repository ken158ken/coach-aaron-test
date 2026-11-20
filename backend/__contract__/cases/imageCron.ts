/**
 * routes/imageCron.ts(G3 改寫:7 條查詢;2 個端點)
 * - cleanup-images:引用集合(16 張來源表,動態表名 / 欄位 → sqlIdent 白名單)、軟刪除清理(fixture 33:courses 3001 / lessons 3002 /
 *   articles 3001 刪除超過 30 天 → 圖片欄設 NULL + Storage 整個資料夾刪除;courses 3002 無圖、3003 剛刪 → 不動)。
 *   W6:fixture 36 在 content_templates / homepage_banners 放了自家網址(OLD 舊網址、cand 已改寫成新網址)→ 引用集合不為空 →
 *   temp TTL(10 個過期 temp 檔,被引用的 cover_old_ref 與 recent_* 不刪)、軟刪除整個資料夾、孤兒掃描(8 個)都真的跑,
 *   兩邊的檔案系統最終狀態逐檔比(dev/fixtures/media/ 種子)。引用集合超過一頁的情況(KD-12)在 storage/__tests__/cron.test.ts。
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
