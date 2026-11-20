/** routes/articles.ts —— 公開列表 / 單篇 / 評分 / 留言 + 管理 CRUD。含 articles.ts:151 的外鍵欄位提示嵌入 users:author_id(…) */
import { defineCases } from "../lib/define.js";
import { SEED } from "../lib/mediaFixtures.js";

const CLD = "https://res.cloudinary.com/daejq0zo9/image/upload/v1/test/a.jpg";

/** 4 篇 published_at 相同的文章:原查詢 ORDER BY published_at DESC 平手 → 平手群組內順序未定義 */
const TIED_UNORDERED = [{ path: "$.articles", reason: "4 篇 published_at 相同(seed now()),ORDER BY published_at DESC 平手時順序未定義(P-20)" }];

export default defineCases("articles", [
  // GET /
  // 假資料裡 5 篇公開文章有 4 篇 published_at 相同(seed.sql 用 now();id 1–4),第 5 篇(id 7)較舊。
  // ORDER BY published_at DESC 平手時順序 / 「取哪幾篇」都未定義(既有問題清單 P-20)——整合時實測 limit=3 會隨機失敗
  // (兩邊查詢計畫 / 實體列序不同時)。所以分頁切在平手群組的邊界(limit=4:第 1 頁 = 平手的 4 篇、第 2 頁 = id 7),
  // 平手群組內標無序;仍嚴格比對每篇內容、count、頁與頁的分界。NEW 刻意不補 tie-breaker(§12.4)。
  { name: "公開列表 分頁", method: "GET", path: "/api/articles?page=1&limit=4", unordered: TIED_UNORDERED },
  { name: "公開列表 第 2 頁", method: "GET", path: "/api/articles?page=2&limit=4" },
  { name: "公開列表 預設", method: "GET", path: "/api/articles", unordered: TIED_UNORDERED },
  { name: "公開列表 featured", method: "GET", path: "/api/articles?featured=true", unordered: TIED_UNORDERED },
  { name: "公開列表 分類(不存在)", method: "GET", path: "/api/articles?category=%E4%B8%8D%E5%AD%98%E5%9C%A8" },
  { name: "公開列表 分類注入字元被消毒", method: "GET", path: "/api/articles?category=x%22,status.eq.draft" },
  { name: "公開列表 limit 非數字", method: "GET", path: "/api/articles?limit=abc" },
  {
    name: "公開列表 超過最後一頁", method: "GET", path: "/api/articles?page=50&limit=10",
    knownDiff: { id: "KD-03", reason: "offset 超過總數:舊 PostgREST 416 → 500;新回空清單" },
  },
  // GET /:identifier
  { name: "依 slug 取文章(嵌入作者)", method: "GET", path: "/api/articles/test-beginner-10-mistakes", write: true /* 會 view_count + 1 */ },
  { name: "依 id 取文章", method: "GET", path: "/api/articles/2", write: true },
  { name: "沒有作者的文章(多對一嵌入 = null)", method: "GET", path: "/api/articles/no-author-article", write: true },
  { name: "不存在的 slug", method: "GET", path: "/api/articles/no-such-article" },
  { name: "草稿不公開 → 404", method: "GET", path: "/api/articles/draft-unpublished" },
  { name: "已軟刪除 → 404", method: "GET", path: "/api/articles/6" },
  { name: "id 超過 int 範圍 → 404", method: "GET", path: "/api/articles/99999999999" },
  { name: "check-slug 被 /:identifier 先吃掉(既有路由順序)→ 修正後回 {exists}", knownDiff: { id: "KD-15", reason: "P-10 / P-11:check-slug 移到 /:identifier、/:id 之前,舊被當成 slug / id 查 → 404;新回 {exists}" }, as: "admin", method: "GET", path: "/api/articles/check-slug?slug=test-fat-loss-guide" },
  { name: "check-slug 排除自己", knownDiff: { id: "KD-15", reason: "P-10:check-slug 移到 /:identifier 之前" }, as: "admin", method: "GET", path: "/api/articles/check-slug?slug=test-fat-loss-guide&excludeId=1" },
  { name: "check-slug 可用的 slug", knownDiff: { id: "KD-15", reason: "P-10:check-slug 移到 /:identifier 之前" }, as: "admin", method: "GET", path: "/api/articles/check-slug?slug=no-such-article-slug" },
  { name: "check-slug 非管理員 → 403", knownDiff: { id: "KD-15", reason: "P-10:check-slug 移到 /:identifier 之前(requireAdmin 生效)" }, as: "member", method: "GET", path: "/api/articles/check-slug?slug=test-fat-loss-guide" },
  { name: "check-slug excludeId 非數字 → 400", knownDiff: { id: "KD-15", reason: "P-10:check-slug 移到 /:identifier 之前;excludeId 格式錯 → 400(KD-20)" }, as: "admin", method: "GET", path: "/api/articles/check-slug?slug=x&excludeId=abc" },
  // GET /:id/ratings
  { name: "評分列表(嵌入使用者)", method: "GET", path: "/api/articles/1/ratings" },
  { name: "評分列表 沒有評分", method: "GET", path: "/api/articles/7/ratings" },
  { name: "評分列表 id 格式錯 → 500", knownDiff: { id: "KD-20", reason: "P-22:壞輸入 → 400(舊:一律 500;utils/httpStatus.ts dbErrorStatus)" }, method: "GET", path: "/api/articles/abc/ratings", expectStatus: 500 },
  // GET /:id/comments
  { name: "留言(巢狀回覆)", method: "GET", path: "/api/articles/1/comments" },
  { name: "留言 沒有留言", method: "GET", path: "/api/articles/3/comments" },
  { name: "留言 id 格式錯 → 400", method: "GET", path: "/api/articles/0/comments", expectStatus: 400 },
  // POST /:id/ratings
  { name: "評分 新增", as: "member2", method: "POST", path: "/api/articles/2/ratings", body: { rating: 4 }, write: true },
  { name: "評分 覆蓋既有(upsert)", as: "member", method: "POST", path: "/api/articles/1/ratings", body: { rating: 2 }, write: true },
  { name: "評分 超出範圍 → 400", as: "member", method: "POST", path: "/api/articles/1/ratings", body: { rating: 9 }, write: true, expectStatus: 400 },
  { name: "評分 文章不存在 → 500", knownDiff: { id: "KD-20", reason: "P-22:壞輸入 → 400(舊:一律 500;utils/httpStatus.ts dbErrorStatus)" }, as: "member", method: "POST", path: "/api/articles/999/ratings", body: { rating: 3 }, write: true, expectStatus: 500 },
  { name: "評分 未登入 → 401", method: "POST", path: "/api/articles/1/ratings", body: { rating: 3 }, write: true, expectStatus: 401 },
  // POST /:id/comments
  { name: "留言 新增(嵌入使用者)", as: "member", method: "POST", path: "/api/articles/2/comments", body: { content: "寫得很清楚,謝謝!" }, write: true },
  { name: "留言 回覆", as: "empty", method: "POST", path: "/api/articles/1/comments", body: { content: "同意", parentCommentId: 1 }, write: true },
  { name: "留言 父留言不存在 → 500", knownDiff: { id: "KD-20", reason: "P-22:壞輸入 → 400(舊:一律 500;utils/httpStatus.ts dbErrorStatus)" }, as: "member", method: "POST", path: "/api/articles/1/comments", body: { content: "x", parentCommentId: 999 }, write: true, expectStatus: 500 },
  { name: "留言 空內容 → 400", as: "member", method: "POST", path: "/api/articles/1/comments", body: { content: "" }, write: true, expectStatus: 400 },
  { name: "留言 父留言 id 錯 → 400", as: "member", method: "POST", path: "/api/articles/1/comments", body: { content: "x", parentCommentId: "abc" }, write: true, expectStatus: 400 },
  // GET /admin/all
  { name: "後台全部 搜尋", knownDiff: { id: "KD-23", reason: "P-20:後台列表 ORDER BY created_at DESC 補 article_id DESC;假資料 seed 文章 created_at 相同(now()),平手群組內 NEW 固定 id 大者在前,OLD 依實體列序" }, as: "admin", method: "GET", path: "/api/articles/admin/all?search=%E8%A8%93%E7%B7%B4" },
  { name: "後台全部 預設", knownDiff: { id: "KD-23", reason: "P-20:後台列表 ORDER BY created_at DESC 補 article_id DESC;假資料 seed 文章 created_at 相同(now()),平手群組內 NEW 固定 id 大者在前,OLD 依實體列序" }, as: "admin", method: "GET", path: "/api/articles/admin/all" },
  { name: "後台全部 status=draft", as: "coach", method: "GET", path: "/api/articles/admin/all?status=draft" },
  { name: "後台全部 status=all + 分頁", knownDiff: { id: "KD-23", reason: "P-20:後台列表 ORDER BY created_at DESC 補 article_id DESC;假資料 seed 文章 created_at 相同(now()),平手群組內 NEW 固定 id 大者在前,OLD 依實體列序" }, as: "admin", method: "GET", path: "/api/articles/admin/all?status=all&page=2&limit=2" },
  {
    name: "後台全部 超過最後一頁", as: "admin", method: "GET", path: "/api/articles/admin/all?page=9&limit=5",
    knownDiff: { id: "KD-03", reason: "offset 超過總數:舊 PostgREST 416 → 500;新回空清單" },
  },
  { name: "後台全部 會員 → 403", as: "member", method: "GET", path: "/api/articles/admin/all", expectStatus: 403 },
  // POST /
  { name: "建立文章 草稿(自動 slug)", as: "admin", method: "POST", path: "/api/articles",
    body: { title: "New Post 測試 文章" }, write: true },
  { name: "建立文章 發布 + 圖 + AEO", as: "admin", method: "POST", path: "/api/articles",
    body: {
      title: "發布文章", slug: "published-one", description: "描述", content: "<p>內文</p>", thumbnailUrl: CLD, bannerUrl: CLD,
      keywords: "a,b", category: "訓練", status: "published", isFeatured: true,
      answerSummary: "一句話結論", keyPoints: ["重點一", "重點二"], faq: [{ question: "Q?", answer: "A." }], relatedArticleIds: [1, 2], relatedCourseId: 1,
    }, write: true },
  { name: "建立文章 AEO 清空值", as: "admin", method: "POST", path: "/api/articles",
    body: { title: "AEO 空", keyPoints: [], faq: [], answerSummary: "" }, write: true },
  { name: "建立文章 缺標題 → 400", as: "admin", method: "POST", path: "/api/articles", body: { content: "x" }, write: true, expectStatus: 400 },
  { name: "建立文章 封面不合法 → 400", as: "admin", method: "POST", path: "/api/articles", body: { title: "x", thumbnailUrl: "https://evil.example.test/a.png" }, write: true, expectStatus: 400 },
  { name: "建立文章 slug 重複 → 500", knownDiff: { id: "KD-20", reason: "P-22:唯一值重複 → 409(舊:一律 500;utils/httpStatus.ts dbErrorStatus)" }, as: "admin", method: "POST", path: "/api/articles", body: { title: "x", slug: "test-fat-loss-guide" }, write: true, expectStatus: 500 },
  { name: "建立文章 會員 → 403", as: "member", method: "POST", path: "/api/articles", body: { title: "x" }, write: true, expectStatus: 403 },
  // PUT /:id
  { name: "更新文章 發布草稿(補 published_at)", as: "admin", method: "PUT", path: "/api/articles/5",
    body: { status: "published", title: "草稿改發布" }, write: true },
  { name: "更新文章 AEO + 圖", as: "admin", method: "PUT", path: "/api/articles/1",
    body: { keyPoints: ["新重點"], faq_en: [{ question: "Q", answer: "A" }], relatedArticleIds: null, thumbnailUrl: CLD, content: "<p>新內文</p>" }, write: true },
  { name: "更新文章 下架", as: "coach", method: "PUT", path: "/api/articles/2", body: { status: "draft", isFeatured: false }, write: true },
  { name: "更新文章 空本體 → 500", knownDiff: { id: "KD-20", reason: "P-22:壞輸入 → 400(舊:一律 500;utils/httpStatus.ts dbErrorStatus)" }, as: "admin", method: "PUT", path: "/api/articles/1", body: {}, write: true, expectStatus: 500 },
  { name: "更新文章 不存在 → 500", knownDiff: { id: "KD-20", reason: "P-22:要更新 / 刪除的列不存在 → 404(舊:一律 500;utils/httpStatus.ts dbErrorStatus)" }, as: "admin", method: "PUT", path: "/api/articles/999", body: { title: "x" }, write: true, expectStatus: 500 },
  { name: "更新文章 橫幅不合法 → 400", as: "admin", method: "PUT", path: "/api/articles/1", body: { bannerUrl: "ftp://x" }, write: true, expectStatus: 400 },
  // DELETE /:id
  { name: "刪除文章(軟刪除)", as: "admin", method: "DELETE", path: "/api/articles/3", write: true },
  { name: "刪除文章 不存在(仍成功)", as: "admin", method: "DELETE", path: "/api/articles/999", write: true },
  { name: "刪除文章 id 格式錯 → 500", knownDiff: { id: "KD-20", reason: "P-22:壞輸入 → 400(舊:一律 500;utils/httpStatus.ts dbErrorStatus)" }, as: "admin", method: "DELETE", path: "/api/articles/abc", write: true, expectStatus: 500 },
  // PUT /comments/:commentId/visibility
  { name: "留言隱藏(更新留言數)", as: "admin", method: "PUT", path: "/api/articles/comments/1/visibility", body: { isVisible: false }, write: true },
  { name: "留言恢復顯示", as: "admin", method: "PUT", path: "/api/articles/comments/3/visibility", body: { isVisible: true }, write: true },
  { name: "留言可見性 沒給值 → 500", knownDiff: { id: "KD-20", reason: "P-22:壞輸入 → 400(舊:一律 500;utils/httpStatus.ts dbErrorStatus)" }, as: "admin", method: "PUT", path: "/api/articles/comments/1/visibility", body: {}, write: true, expectStatus: 500 },
  { name: "留言可見性 不存在 → 500", knownDiff: { id: "KD-20", reason: "P-22:要更新 / 刪除的列不存在 → 404(舊:一律 500;utils/httpStatus.ts dbErrorStatus)" }, as: "admin", method: "PUT", path: "/api/articles/comments/999/visibility", body: { isVisible: true }, write: true, expectStatus: 500 },
  { name: "留言可見性 會員 → 403", as: "member", method: "PUT", path: "/api/articles/comments/1/visibility", body: { isVisible: false }, write: true, expectStatus: 403 },

  // ── W6:文章封面 / 橫幅 / 內文插圖 temp → {article_id}/ ──
  { name: "W6 建立文章 暫存封面 + 內文暫存插圖 → finalize", as: "admin", method: "POST", path: "/api/articles", write: true,
    body: { title: "有圖的文章", slug: "w6-article", thumbnailUrl: `@@MEDIA@@${SEED.articleTempCover}`,
      content: `<p>x</p><img src="@@MEDIA@@${SEED.articleTempContent}" alt="y">` } },
]);
