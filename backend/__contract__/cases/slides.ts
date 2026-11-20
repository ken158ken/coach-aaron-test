/** routes/slides.ts —— 學員見證 / 相片輪播(公開 + 管理 CRUD + 單列設定表) */
import { defineCases } from "../lib/define.js";
import { SEED } from "../lib/mediaFixtures.js";

const CLD = "https://res.cloudinary.com/daejq0zo9/image/upload/v1/test/s.jpg";

export default defineCases("slides", [
  // 公開
  { name: "見證(只含啟用)", method: "GET", path: "/api/slides/testimonials" },
  { name: "見證設定", method: "GET", path: "/api/slides/testimonials/config" },
  { name: "輪播(只含啟用)", method: "GET", path: "/api/slides/gallery" },
  { name: "輪播設定", method: "GET", path: "/api/slides/gallery/config" },
  // 管理:見證
  { name: "見證 全部(含停用)", as: "admin", method: "GET", path: "/api/slides/admin/testimonials" },
  { name: "見證 全部 會員 → 403", as: "member", method: "GET", path: "/api/slides/admin/testimonials", expectStatus: 403 },
  { name: "見證 新增", as: "admin", method: "POST", path: "/api/slides/admin/testimonials",
    body: { imageUrl: CLD, name: "學員 C", achievement: "減脂 10kg", quote: "很有效", sortOrder: 3 }, write: true },
  { name: "見證 新增 預設值", as: "coach", method: "POST", path: "/api/slides/admin/testimonials", body: { imageUrl: CLD }, write: true },
  { name: "見證 新增 沒有圖 → 400", as: "admin", method: "POST", path: "/api/slides/admin/testimonials", body: { name: "x" }, write: true, expectStatus: 400 },
  { name: "見證 新增 名字太長 → 500", as: "admin", method: "POST", path: "/api/slides/admin/testimonials",
    body: { imageUrl: CLD, name: "長".repeat(60) }, write: true, expectStatus: 500 },
  { name: "見證設定(管理)", as: "admin", method: "GET", path: "/api/slides/admin/testimonials/config" },
  { name: "見證設定 更新", as: "admin", method: "PUT", path: "/api/slides/admin/testimonials/config",
    body: { intervalMs: "6000", isPublished: false, cardLayout: "landscape" }, write: true },
  { name: "見證設定 quote-grid(雲端兩條 CHECK 互相矛盾 → 500)", knownDiff: { id: "KD-21", reason: "P-12:migration 0001 移除舊的互斥 CHECK → quote-grid 可設定(舊:23514 → 500)" }, as: "admin", method: "PUT", path: "/api/slides/admin/testimonials/config",
    body: { cardLayout: "quote-grid" }, write: true, expectStatus: 500 },
  { name: "見證設定 間隔超出 → 400", as: "admin", method: "PUT", path: "/api/slides/admin/testimonials/config", body: { intervalMs: 50 }, write: true, expectStatus: 400 },
  { name: "見證設定 版型錯 → 400", as: "admin", method: "PUT", path: "/api/slides/admin/testimonials/config", body: { cardLayout: "x" }, write: true, expectStatus: 400 },
  { name: "見證設定 空本體 → 500", knownDiff: { id: "KD-20", reason: "P-22:壞輸入 → 400(舊:一律 500;utils/httpStatus.ts dbErrorStatus)" }, as: "admin", method: "PUT", path: "/api/slides/admin/testimonials/config", body: {}, write: true, expectStatus: 500 },
  { name: "見證 更新(含換圖)", as: "admin", method: "PUT", path: "/api/slides/admin/testimonials/2",
    body: { imageUrl: CLD, name: "學員 B2", isActive: true, sortOrder: 0 }, write: true },
  { name: "見證 更新 只改文字", as: "admin", method: "PUT", path: "/api/slides/admin/testimonials/1", body: { quote: "", achievement: "增肌" }, write: true },
  { name: "見證 更新 圖不合法 → 400", as: "admin", method: "PUT", path: "/api/slides/admin/testimonials/1", body: { imageUrl: "" }, write: true, expectStatus: 400 },
  { name: "見證 更新 不存在 → 500", knownDiff: { id: "KD-20", reason: "P-22:要更新 / 刪除的列不存在 → 404(舊:一律 500;utils/httpStatus.ts dbErrorStatus)" }, as: "admin", method: "PUT", path: "/api/slides/admin/testimonials/999", body: { name: "x" }, write: true, expectStatus: 500 },
  { name: "見證 更新 換圖 + id 格式錯 → 500", knownDiff: { id: "KD-20", reason: "P-22:壞輸入 → 400(舊:一律 500;utils/httpStatus.ts dbErrorStatus)" }, as: "admin", method: "PUT", path: "/api/slides/admin/testimonials/abc", body: { imageUrl: CLD }, write: true, expectStatus: 500 },
  { name: "見證 刪除", as: "admin", method: "DELETE", path: "/api/slides/admin/testimonials/2", write: true },
  { name: "見證 刪除 不存在(仍 success)", as: "admin", method: "DELETE", path: "/api/slides/admin/testimonials/999", write: true },
  { name: "見證 刪除 未登入 → 401", method: "DELETE", path: "/api/slides/admin/testimonials/1", write: true, expectStatus: 401 },
  // 管理:輪播
  { name: "輪播 全部", as: "admin", method: "GET", path: "/api/slides/admin/gallery" },
  { name: "輪播 新增", as: "admin", method: "POST", path: "/api/slides/admin/gallery", body: { imageUrl: CLD, caption: "比賽", sortOrder: 5 }, write: true },
  { name: "輪播 新增 預設值", as: "admin", method: "POST", path: "/api/slides/admin/gallery", body: { imageUrl: CLD }, write: true },
  { name: "輪播 新增 圖不合法 → 400", as: "admin", method: "POST", path: "/api/slides/admin/gallery", body: { imageUrl: "http://x.test/a.png" }, write: true, expectStatus: 400 },
  { name: "輪播設定(管理)", as: "coach", method: "GET", path: "/api/slides/admin/gallery/config" },
  { name: "輪播設定 更新", as: "admin", method: "PUT", path: "/api/slides/admin/gallery/config", body: { isPublished: false }, write: true },
  { name: "輪播設定 沒給值 → 500", knownDiff: { id: "KD-20", reason: "P-22:壞輸入 → 400(舊:一律 500;utils/httpStatus.ts dbErrorStatus)" }, as: "admin", method: "PUT", path: "/api/slides/admin/gallery/config", body: {}, write: true, expectStatus: 500 },
  { name: "輪播 更新(含換圖)", as: "admin", method: "PUT", path: "/api/slides/admin/gallery/2", body: { imageUrl: CLD, caption: "新說明", isActive: false }, write: true },
  { name: "輪播 更新 空本體 → 500", knownDiff: { id: "KD-20", reason: "P-22:壞輸入 → 400(舊:一律 500;utils/httpStatus.ts dbErrorStatus)" }, as: "admin", method: "PUT", path: "/api/slides/admin/gallery/1", body: {}, write: true, expectStatus: 500 },
  { name: "輪播 更新 不存在 → 500", knownDiff: { id: "KD-20", reason: "P-22:要更新 / 刪除的列不存在 → 404(舊:一律 500;utils/httpStatus.ts dbErrorStatus)" }, as: "admin", method: "PUT", path: "/api/slides/admin/gallery/999", body: { caption: "x" }, write: true, expectStatus: 500 },
  { name: "輪播 刪除", as: "admin", method: "DELETE", path: "/api/slides/admin/gallery/1", write: true },
  { name: "輪播 刪除 id 格式錯 → 500", knownDiff: { id: "KD-20", reason: "P-22:壞輸入 → 400(舊:一律 500;utils/httpStatus.ts dbErrorStatus)" }, as: "admin", method: "DELETE", path: "/api/slides/admin/gallery/abc", write: true, expectStatus: 500 },
  { name: "輪播 刪除 會員 → 403", as: "member", method: "DELETE", path: "/api/slides/admin/gallery/1", write: true, expectStatus: 403 },

  // ── W6:見證照片 temp → {id}/photo_…;刪見證 → 清整個 {id}/ ──
  { name: "W6 見證 新增 本站暫存照片 → finalize", as: "admin", method: "POST", path: "/api/slides/admin/testimonials", write: true,
    body: { imageUrl: `@@MEDIA@@${SEED.contentTemp}`, name: "學員 W6", achievement: "", quote: "", sortOrder: 9 } },
]);
