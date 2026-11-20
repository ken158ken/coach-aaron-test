/** routes/courses.ts(G3 改寫:21 條查詢;11 個端點) */
import { defineCases } from "../lib/define.js";
import { SEED } from "../lib/mediaFixtures.js";

export default defineCases("courses", [
  // ---- 列表(含售價可見性)----
  { name: "課程列表", method: "GET", path: "/api/courses" },
  { name: "課程列表 會員(附 show_price)", as: "member", method: "GET", path: "/api/courses" },
  { name: "課程列表 沒有可見性資料的使用者(全 false)", as: "coach", method: "GET", path: "/api/courses" },

  // ---- 單筆 ----
  { name: "課程詳情 依 id", method: "GET", path: "/api/courses/1" },
  { name: "課程詳情 會員 show_price=true", as: "member", method: "GET", path: "/api/courses/3" },
  { name: "課程詳情 會員 show_price=false", as: "member", method: "GET", path: "/api/courses/2" },
  { name: "課程詳情 會員 無可見性列", as: "admin", method: "GET", path: "/api/courses/5" },
  { name: "課程詳情 草稿 → 404", method: "GET", path: "/api/courses/4", expectStatus: 404 },
  { name: "課程詳情 已刪除 → 404", method: "GET", path: "/api/courses/9", expectStatus: 404 },
  { name: "課程詳情 不存在 → 404", method: "GET", path: "/api/courses/99999", expectStatus: 404 },
  { name: "課程詳情 依 slug(id 格式錯 → 404)", method: "GET", path: "/api/courses/fitness-beginner", expectStatus: 404 },

  // ---- 評論 ----
  { name: "課程評論", method: "GET", path: "/api/courses/1/reviews" },
  { name: "課程評論 隱藏的不出現", method: "GET", path: "/api/courses/6/reviews" },
  { name: "課程評論 沒有評論", method: "GET", path: "/api/courses/2/reviews" },
  { name: "課程評論 id 不合法 → 400", method: "GET", path: "/api/courses/abc/reviews", expectStatus: 400 },
  { name: "新增評論 已評論過 → 更新", as: "member", method: "POST", path: "/api/courses/1/reviews", body: { rating: 4, comment: "改評語\n第二行" }, write: true },
  { name: "新增評論 已評論過 → 更新(清空評語)", as: "member2", method: "POST", path: "/api/courses/3/reviews", body: { rating: 5, comment: "" }, write: true },
  {
    name: "新增評論 新評論(user_course_id NOT NULL → 既有 bug 500)", knownDiff: { id: "KD-22", reason: "P-18:帶入有效購買紀錄的 user_course_id → 200(舊:user_course_id NOT NULL 沒給 → 23502 → 500)" }, as: "member", method: "POST", path: "/api/courses/2/reviews",
    body: { rating: 5, comment: "好課" }, write: true, expectStatus: 500,
  },
  { name: "新增評論 沒有購買紀錄 → 403", knownDiff: { id: "KD-22", reason: "P-18:沒有有效購買紀錄 → 403(舊:新評論一律 23502 → 500)" }, as: "member2", method: "POST", path: "/api/courses/1/reviews",
    body: { rating: 4, comment: "沒買" }, write: true, expectStatus: 500 },
  { name: "新增評論 評分不合法 → 400", as: "member", method: "POST", path: "/api/courses/1/reviews", body: { rating: 9 }, write: true, expectStatus: 400 },
  { name: "新增評論 id 不合法 → 400", as: "member", method: "POST", path: "/api/courses/0/reviews", body: { rating: 3 }, write: true, expectStatus: 400 },
  { name: "新增評論 評語含 script(消毒後更新)", as: "member", method: "POST", path: "/api/courses/1/reviews", body: { rating: 3, comment: "<script>alert(1)</script>" }, write: true },
  { name: "新增評論 未登入 → 401", method: "POST", path: "/api/courses/1/reviews", body: { rating: 3 }, write: true, expectStatus: 401 },

  // ---- admin 列表 ----
  { name: "admin 全部課程", as: "admin", method: "GET", path: "/api/courses/admin/all" },
  { name: "admin 全部課程 會員 → 403", as: "member", method: "GET", path: "/api/courses/admin/all", expectStatus: 403 },

  // ---- 新增 ----
  {
    name: "新增課程 草稿(預設值)", as: "admin", method: "POST", path: "/api/courses", write: true,
    body: { course_title: "新課", course_slug: "new-course" },
  },
  {
    name: "新增課程 已發佈 全欄位 + AEO", as: "coach", method: "POST", path: "/api/courses", write: true,
    body: {
      course_title: "完整課", course_slug: "full", course_description: "描述", course_content: "<p>內文</p>",
      course_video_url: "https://video.example.test/1", course_thumbnail_url: "https://res.cloudinary.com/demo/c.jpg",
      course_banner_url: null, course_level: "advanced", category: "重訓", keywords: "腿,臀", price: 1590.5,
      currency: "USD", access_duration_days: 30, status: "published",
      answer_summary: "摘要", key_points: ["一", "二"], faq: [{ question: "Q?", answer: "A" }], related_article_ids: [2, 1, 2],
      faq_en: [],
    },
  },
  { name: "新增課程 缺 course_title → 500(NOT NULL)", knownDiff: { id: "KD-20", reason: "P-22:壞輸入 → 400(舊:一律 500;utils/httpStatus.ts dbErrorStatus)" }, as: "admin", method: "POST", path: "/api/courses", body: { course_slug: "x" }, write: true, expectStatus: 500 },
  { name: "新增課程 status 不合法 → 500(CHECK)", knownDiff: { id: "KD-20", reason: "P-22:壞輸入 → 400(舊:一律 500;utils/httpStatus.ts dbErrorStatus)" }, as: "admin", method: "POST", path: "/api/courses", body: { course_title: "x", status: "weird" }, write: true, expectStatus: 500 },
  { name: "新增課程 封面網址不合法 → 400", as: "admin", method: "POST", path: "/api/courses", body: { course_title: "x", course_thumbnail_url: "https://evil.example.test/a.png" }, write: true, expectStatus: 400 },
  { name: "新增課程 AEO 型別錯 → 400", as: "admin", method: "POST", path: "/api/courses", body: { course_title: "x", key_points: "not-array" }, write: true, expectStatus: 400 },

  // ---- 更新 ----
  { name: "更新課程 一般欄位 + 別名", as: "admin", method: "PUT", path: "/api/courses/2", body: { course_title: "改名", category: "新分類", keywords: "k", price: 100, seo_title: "SEO" }, write: true },
  { name: "更新課程 下架(published → draft)", as: "admin", method: "PUT", path: "/api/courses/3", body: { status: "draft" }, write: true },
  { name: "更新課程 AEO jsonb + 清成 null", as: "admin", method: "PUT", path: "/api/courses/1", body: { key_points: [], faq: [{ question: "q", answer: "a" }], answer_summary: "  " }, write: true },
  { name: "更新課程 換封面(Cloudinary)+ 清 banner", as: "admin", method: "PUT", path: "/api/courses/1", body: { course_thumbnail_url: "https://res.cloudinary.com/demo/n.jpg", course_banner_url: null }, write: true },
  { name: "更新課程 內文 HTML", as: "admin", method: "PUT", path: "/api/courses/4", body: { course_content: "<p>新內文</p>" }, write: true },
  { name: "更新課程 封面網址不合法 → 400", as: "admin", method: "PUT", path: "/api/courses/1", body: { course_banner_url: "https://evil.example.test/a.png" }, write: true, expectStatus: 400 },
  { name: "更新課程 空本體 → 500", knownDiff: { id: "KD-20", reason: "P-22:壞輸入 → 400(舊:一律 500;utils/httpStatus.ts dbErrorStatus)" }, as: "admin", method: "PUT", path: "/api/courses/1", body: {}, write: true, expectStatus: 500 },
  { name: "更新課程 只給不認得的欄位 → 500", knownDiff: { id: "KD-20", reason: "P-22:壞輸入 → 400(舊:一律 500;utils/httpStatus.ts dbErrorStatus)" }, as: "admin", method: "PUT", path: "/api/courses/1", body: { total_enrolled: 9 }, write: true, expectStatus: 500 },
  { name: "更新課程 不存在 → 500", knownDiff: { id: "KD-20", reason: "P-22:要更新 / 刪除的列不存在 → 404(舊:一律 500;utils/httpStatus.ts dbErrorStatus)" }, as: "admin", method: "PUT", path: "/api/courses/99999", body: { course_title: "x" }, write: true, expectStatus: 500 },
  { name: "更新課程 id 格式錯 → 500", knownDiff: { id: "KD-20", reason: "P-22:壞輸入 → 400(舊:一律 500;utils/httpStatus.ts dbErrorStatus)" }, as: "admin", method: "PUT", path: "/api/courses/abc", body: { course_title: "x" }, write: true, expectStatus: 500 },
  { name: "更新課程 會員 → 403", as: "member", method: "PUT", path: "/api/courses/1", body: { course_title: "x" }, write: true, expectStatus: 403 },

  // ---- check-slug:KD-15(P-11)路由移到 /:id 之前;舊程式被 GET /:id 接走 → 404 ----
  { name: "check-slug(被 /:id 接走 → 404)", knownDiff: { id: "KD-15", reason: "P-10 / P-11:check-slug 移到 /:identifier、/:id 之前,舊被當成 slug / id 查 → 404;新回 {exists}" }, as: "admin", method: "GET", path: "/api/courses/check-slug?slug=fitness-beginner", expectStatus: 404 },
  { name: "check-slug 排除自己(被 /:id 接走 → 404)", knownDiff: { id: "KD-15", reason: "P-10 / P-11:check-slug 移到 /:identifier、/:id 之前,舊被當成 slug / id 查 → 404;新回 {exists}" }, as: "admin", method: "GET", path: "/api/courses/check-slug?slug=fitness-beginner&excludeId=1", expectStatus: 404 },
  { name: "check-slug 可用的 slug", knownDiff: { id: "KD-15", reason: "P-11:check-slug 移到 /:id 之前" }, as: "admin", method: "GET", path: "/api/courses/check-slug?slug=no-such-course-slug", expectStatus: 404 },
  { name: "check-slug 非管理員 → 403", knownDiff: { id: "KD-15", reason: "P-11:check-slug 移到 /:id 之前(requireAdmin 生效)" }, as: "member", method: "GET", path: "/api/courses/check-slug?slug=fitness-beginner", expectStatus: 404 },
  { name: "check-slug 缺 slug → 400", knownDiff: { id: "KD-15", reason: "P-11:check-slug 移到 /:id 之前" }, as: "admin", method: "GET", path: "/api/courses/check-slug", expectStatus: 404 },

  // ---- 刪除 ----
  { name: "刪除課程 已發佈", as: "admin", method: "DELETE", path: "/api/courses/5", write: true },
  { name: "刪除課程 草稿", as: "admin", method: "DELETE", path: "/api/courses/4", write: true },
  { name: "刪除課程 不存在(0 列仍成功)", as: "admin", method: "DELETE", path: "/api/courses/99999", write: true },
  { name: "刪除課程 id 格式錯 → 500", knownDiff: { id: "KD-20", reason: "P-22:壞輸入 → 400(舊:一律 500;utils/httpStatus.ts dbErrorStatus)" }, as: "admin", method: "DELETE", path: "/api/courses/abc", write: true, expectStatus: 500 },

  // ---- 不碰 DB 的兩個端點(上傳成功路徑檔名含亂數、網址含各自閘道埠 → 只測錯誤分支;check-image-url 對外連線被擋)----
  { name: "上傳課程圖 無效 data URL → 400", as: "admin", method: "POST", path: "/api/courses/upload-image", body: { image: "x" }, write: true, expectStatus: 400 },
  { name: "檢查圖片網址 缺 url → 400", as: "admin", method: "POST", path: "/api/courses/check-image-url", body: {}, expectStatus: 400 },
  { name: "檢查圖片網址 非 Cloudinary → 400", as: "admin", method: "POST", path: "/api/courses/check-image-url", body: { url: "https://x.example.test/a.png" }, expectStatus: 400 },
  { name: "檢查圖片網址 Cloudinary(對外被擋)", as: "admin", method: "POST", path: "/api/courses/check-image-url", body: { url: "https://res.cloudinary.com/demo/a.png" } },

  // ── W6:封面 temp → {id}/cover_…、內文 HTML 裡的 temp 圖 → {id}/content_…(finalizeImageUrl / finalizeHtmlImages;copy)──
  { name: "W6 新增課程 暫存封面 + 內文暫存插圖 → finalize", as: "admin", method: "POST", path: "/api/courses", write: true,
    body: { course_title: "有圖的課", course_slug: "w6-course", course_thumbnail_url: `@@MEDIA@@${SEED.courseTempCover}`,
      course_content: `<p>前言</p><img src="@@MEDIA@@${SEED.courseTempContent}"><p>外站 <img src="https://res.cloudinary.com/demo/q.jpg"></p>` } },
  { name: "W6 更新課程 1 封面換成暫存檔 → finalize", as: "admin", method: "PUT", path: "/api/courses/1", write: true,
    body: { course_thumbnail_url: `@@MEDIA@@${SEED.courseTempCover}` } },
]);
