/** routes/content.ts —— site_content / site_popups(公開讀取 + 管理 CRUD) */
import { defineCases } from "../lib/define.js";
import { SEED } from "../lib/mediaFixtures.js";

const CLD = "https://res.cloudinary.com/daejq0zo9/image/upload/v1/test/hero.jpg";

export default defineCases("content", [
  // 公開
  { name: "網站內容", method: "GET", path: "/api/content" },
  { name: "有效彈窗(時間區間)", method: "GET", path: "/api/content/popup/active" },
  // 管理:site_content
  { name: "全部內容(管理員)", as: "admin", method: "GET", path: "/api/content/admin/all" },
  { name: "全部內容 會員 → 403", as: "member", method: "GET", path: "/api/content/admin/all", expectStatus: 403 },
  { name: "全部內容 未登入 → 401", method: "GET", path: "/api/content/admin/all", expectStatus: 401 },
  { name: "更新內容 文字 + 停用", as: "admin", method: "PUT", path: "/api/content/admin/1",
    body: { contentValue: "新標題", contentValueEn: "New title", isActive: false }, write: true },
  { name: "更新內容 改成 image + Cloudinary 網址", as: "coach", method: "PUT", path: "/api/content/admin/1",
    body: { contentType: "image", contentValue: CLD }, write: true },
  { name: "更新內容 image 網址不合法 → 400", as: "admin", method: "PUT", path: "/api/content/admin/1",
    body: { contentType: "image", contentValue: "https://evil.example.test/x.png" }, write: true, expectStatus: 400 },
  { name: "更新內容 空本體 → 500", knownDiff: { id: "KD-20", reason: "P-22:壞輸入 → 400(舊:一律 500;utils/httpStatus.ts dbErrorStatus)" }, as: "admin", method: "PUT", path: "/api/content/admin/2", body: {}, write: true, expectStatus: 500 },
  { name: "更新內容 不存在 → 500", knownDiff: { id: "KD-20", reason: "P-22:要更新 / 刪除的列不存在 → 404(舊:一律 500;utils/httpStatus.ts dbErrorStatus)" }, as: "admin", method: "PUT", path: "/api/content/admin/999",
    body: { contentName: "x" }, write: true, expectStatus: 500 },
  { name: "更新內容 id 格式錯 → 500", knownDiff: { id: "KD-20", reason: "P-22:壞輸入 → 400(舊:一律 500;utils/httpStatus.ts dbErrorStatus)" }, as: "admin", method: "PUT", path: "/api/content/admin/abc",
    body: { contentName: "x" }, write: true, expectStatus: 500 },
  { name: "新增內容 文字(預設 type / sort)", as: "admin", method: "POST", path: "/api/content/admin",
    body: { contentKey: "footer_note", contentName: "頁尾說明", contentValue: "hello" }, write: true },
  { name: "新增內容 image", as: "admin", method: "POST", path: "/api/content/admin",
    body: { contentKey: "hero_bg", contentName: "首頁背景", contentValue: CLD, contentType: "image", sortOrder: 7, contentValueEn: "" }, write: true },
  { name: "新增內容 image 網址不合法 → 400", as: "admin", method: "POST", path: "/api/content/admin",
    body: { contentKey: "bad", contentName: "bad", contentValue: "javascript:alert(1)", contentType: "image" }, write: true, expectStatus: 400 },
  { name: "新增內容 缺 contentKey → 500", knownDiff: { id: "KD-20", reason: "P-22:壞輸入 → 400(舊:一律 500;utils/httpStatus.ts dbErrorStatus)" }, as: "admin", method: "POST", path: "/api/content/admin",
    body: { contentName: "沒有 key" }, write: true, expectStatus: 500 },
  { name: "新增內容 key 重複 → 500", knownDiff: { id: "KD-20", reason: "P-22:唯一值重複 → 409(舊:一律 500;utils/httpStatus.ts dbErrorStatus)" }, as: "admin", method: "POST", path: "/api/content/admin",
    body: { contentKey: "hero_title", contentName: "重複" }, write: true, expectStatus: 500 },
  { name: "刪除內容", as: "admin", method: "DELETE", path: "/api/content/admin/3", write: true },
  { name: "刪除內容 不存在(仍 success)", as: "admin", method: "DELETE", path: "/api/content/admin/999", write: true },
  { name: "刪除內容 id 格式錯 → 500", knownDiff: { id: "KD-20", reason: "P-22:壞輸入 → 400(舊:一律 500;utils/httpStatus.ts dbErrorStatus)" }, as: "admin", method: "DELETE", path: "/api/content/admin/abc", write: true, expectStatus: 500 },
  { name: "刪除內容 會員 → 403", as: "member", method: "DELETE", path: "/api/content/admin/3", write: true, expectStatus: 403 },
  // 管理:site_popups
  { name: "全部彈窗", as: "admin", method: "GET", path: "/api/content/admin/popups" },
  { name: "全部彈窗 會員 → 403", as: "member2", method: "GET", path: "/api/content/admin/popups", expectStatus: 403 },
  { name: "新增彈窗 預設值", as: "admin", method: "POST", path: "/api/content/admin/popups", body: {}, write: true },
  { name: "新增彈窗 有期間 + show_once false", as: "admin", method: "POST", path: "/api/content/admin/popups",
    body: { popupTitle: "春節", popupContent: "<p>新年快樂</p>", showOnce: false, startDate: "2027-01-20T00:00:00+08:00", endDate: "2027-02-10" }, write: true },
  { name: "新增彈窗 日期格式錯 → 500", knownDiff: { id: "KD-20", reason: "P-22:壞輸入 → 400(舊:一律 500;utils/httpStatus.ts dbErrorStatus)" }, as: "admin", method: "POST", path: "/api/content/admin/popups",
    body: { popupTitle: "x", startDate: "not-a-date" }, write: true, expectStatus: 500 },
  { name: "更新彈窗 啟用(其他全部停用)", as: "admin", method: "PUT", path: "/api/content/admin/popups/2",
    body: { isActive: true, popupTitle: "重新上架" }, write: true },
  { name: "更新彈窗 停用 + 清期間", as: "admin", method: "PUT", path: "/api/content/admin/popups/1",
    body: { isActive: false, startDate: null, endDate: null, showOnce: false, popupContent: "<b>改</b>" }, write: true },
  { name: "更新彈窗 空本體 → 500", knownDiff: { id: "KD-20", reason: "P-22:壞輸入 → 400(舊:一律 500;utils/httpStatus.ts dbErrorStatus)" }, as: "admin", method: "PUT", path: "/api/content/admin/popups/1", body: {}, write: true, expectStatus: 500 },
  { name: "更新彈窗 不存在 → 500", knownDiff: { id: "KD-20", reason: "P-22:要更新 / 刪除的列不存在 → 404(舊:一律 500;utils/httpStatus.ts dbErrorStatus)" }, as: "admin", method: "PUT", path: "/api/content/admin/popups/999",
    body: { popupTitle: "x" }, write: true, expectStatus: 500 },
  { name: "刪除彈窗", as: "admin", method: "DELETE", path: "/api/content/admin/popups/2", write: true },
  { name: "刪除彈窗 未登入 → 401", method: "DELETE", path: "/api/content/admin/popups/2", write: true, expectStatus: 401 },

  // ── W6:image 型內容的暫存圖 → content-images/site_{content_key}/image_… ──
  { name: "W6 更新內容 改成 image + 本站暫存圖 → finalize", as: "admin", method: "PUT", path: "/api/content/admin/1", write: true,
    body: { contentType: "image", contentValue: `@@MEDIA@@${SEED.contentTemp}` } },
]);
