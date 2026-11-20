/** routes/lessons.ts(G3 改寫:12 條查詢;7 個端點) */
import { defineCases } from "../lib/define.js";
import { PNG_A, PNG_B, PNG_C, PNG_D, png, dataUrl, SEED } from "../lib/mediaFixtures.js";

const LOOM_A = "https://www.loom.com/share/0123456789abcdef0123456789abcdef";
const LOOM_B = "https://www.loom.com/share/fedcba9876543210fedcba9876543210";
const KD_VIEW = {
  id: "KD-08",
  reason: "舊程式 `void supabaseAdmin.update()` 沒有 await / then,postgrest-js 的查詢是 lazy 的 → view_count 從未累加;新程式真的 +1",
};

export default defineCases("lessons", [
  // ---- 公開 ----
  { name: "課程影片列表", method: "GET", path: "/api/lessons" },
  { name: "課程影片列表(會員)", as: "member", method: "GET", path: "/api/lessons" },
  { name: "詳情 含 transcript(view_count +1)", method: "GET", path: "/api/lessons/1", write: true, knownDiff: KD_VIEW },
  { name: "詳情 無 transcript(view_count +1)", method: "GET", path: "/api/lessons/4", write: true, knownDiff: KD_VIEW },
  { name: "詳情 未發佈 → 404", method: "GET", path: "/api/lessons/7", expectStatus: 404 },
  { name: "詳情 已刪除 → 404", method: "GET", path: "/api/lessons/12", expectStatus: 404 },
  { name: "詳情 不存在 → 404", method: "GET", path: "/api/lessons/9999", expectStatus: 404 },
  { name: "詳情 id 非數字 → 400", method: "GET", path: "/api/lessons/abc", expectStatus: 400 },
  { name: "詳情 id 0 → 400", method: "GET", path: "/api/lessons/0", expectStatus: 400 },

  // ---- admin 列表 ----
  { name: "admin 全部 未登入 → 401", method: "GET", path: "/api/lessons/admin/all", expectStatus: 401 },
  { name: "admin 全部 會員 → 403", as: "member", method: "GET", path: "/api/lessons/admin/all", expectStatus: 403 },
  { name: "admin 全部(含未發佈)", as: "admin", method: "GET", path: "/api/lessons/admin/all" },

  // ---- 新增 ----
  {
    name: "新增 全欄位 + transcript_raw", as: "admin", method: "POST", path: "/api/lessons", write: true,
    body: {
      title: "  新影片  ", title_en: "New", description: "說明", description_en: " ", loom_url: LOOM_A,
      thumbnail_url: "https://cdn.loom.com/sessions/thumbnails/abc.jpg", category: "深蹲", category_en: "Squat",
      keywords: "腿", duration_seconds: 125, sort_order: 3, is_published: false,
      transcript_raw: "WEBVTT\n\n00:00:00.000 --> 00:00:01.500\n大家好\n\n00:00:01.500 --> 00:00:03.000\n開始\n",
      transcript_lang: "en",
    },
  },
  {
    name: "新增 最少欄位(transcript null、預設值)", as: "coach", method: "POST", path: "/api/lessons", write: true,
    body: { title: "只有標題", loom_url: LOOM_B, duration_seconds: 10, thumbnail_url: "https://res.cloudinary.com/demo/x.jpg" },
  },
  {
    name: "新增 transcript 直接給 JSON", as: "admin", method: "POST", path: "/api/lessons", write: true,
    body: { title: "JSON 字幕", loom_url: LOOM_A, duration_seconds: 1, thumbnail_url: "https://res.cloudinary.com/demo/y.jpg",
      transcript: [{ start: 0, end: 1.25, text: "嗨" }] },
  },
  { name: "新增 缺 title → 400", as: "admin", method: "POST", path: "/api/lessons", body: { loom_url: LOOM_A }, write: true, expectStatus: 400 },
  { name: "新增 loom_url 解析失敗 → 400", as: "admin", method: "POST", path: "/api/lessons", body: { title: "x", loom_url: "https://example.test/v" }, write: true, expectStatus: 400 },
  { name: "新增 縮圖網址不合法 → 400", as: "admin", method: "POST", path: "/api/lessons", body: { title: "x", loom_url: LOOM_A, thumbnail_url: "https://evil.example.test/a.jpg" }, write: true, expectStatus: 400 },
  {
    name: "新增 loom_id 重複(唯一索引,fixture 3001)→ 500", knownDiff: { id: "KD-20", reason: "P-22:唯一值重複 → 409(舊:一律 500;utils/httpStatus.ts dbErrorStatus)" }, as: "admin", method: "POST", path: "/api/lessons", write: true, expectStatus: 500,
    body: { title: "重複", loom_url: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", duration_seconds: 5, thumbnail_url: "https://res.cloudinary.com/a.jpg" },
  },
  { name: "新增 會員 → 403", as: "member", method: "POST", path: "/api/lessons", body: { title: "x", loom_url: LOOM_A }, write: true, expectStatus: 403 },

  // ---- 更新 ----
  { name: "更新 標題 + 排序 + 發佈", as: "admin", method: "PUT", path: "/api/lessons/2", body: { title: " 改名 ", sort_order: 99, is_published: false, keywords: "" }, write: true },
  { name: "更新 文字欄設 null", as: "admin", method: "PUT", path: "/api/lessons/3", body: { title_en: null, description: null, category: null, duration_seconds: null }, write: true },
  { name: "更新 transcript_raw", as: "admin", method: "PUT", path: "/api/lessons/5",
    body: { transcript_raw: "1\n00:00:00,000 --> 00:00:02,000\n第一句\n", transcript_lang: "zh-TW" }, write: true },
  { name: "更新 transcript 清成 null(raw 空字串)", as: "admin", method: "PUT", path: "/api/lessons/1", body: { transcript_raw: "" }, write: true },
  { name: "更新 換 loom_url(縮圖清空、抓 metadata 失敗)", as: "admin", method: "PUT", path: "/api/lessons/6", body: { loom_url: LOOM_B }, write: true },
  { name: "更新 縮圖改成 Cloudinary", as: "admin", method: "PUT", path: "/api/lessons/3", body: { thumbnail_url: "https://res.cloudinary.com/demo/z.jpg" }, write: true },
  { name: "更新 縮圖清空(查 loom_url 補縮圖)", as: "admin", method: "PUT", path: "/api/lessons/2", body: { thumbnail_url: "" }, write: true },
  { name: "更新 舊的外站縮圖沒改動 → 放行", as: "admin", method: "PUT", path: "/api/lessons/2",
    body: { thumbnail_url: "https://cdn.example.test/lesson-thumbnails/2.webp", title: "保留舊縮圖" }, write: true },
  { name: "更新 外站縮圖有改動 → 400", as: "admin", method: "PUT", path: "/api/lessons/2", body: { thumbnail_url: "https://cdn.example.test/other.webp" }, write: true, expectStatus: 400 },
  { name: "更新 不存在 + 外站縮圖 → 400", as: "admin", method: "PUT", path: "/api/lessons/9999", body: { thumbnail_url: "https://cdn.example.test/other.webp" }, write: true, expectStatus: 400 },
  { name: "更新 不存在 → 500", knownDiff: { id: "KD-20", reason: "P-22:要更新 / 刪除的列不存在 → 404(舊:一律 500;utils/httpStatus.ts dbErrorStatus)" }, as: "admin", method: "PUT", path: "/api/lessons/9999", body: { title: "x" }, write: true, expectStatus: 500 },
  { name: "更新 空本體 → 500", knownDiff: { id: "KD-20", reason: "P-22:壞輸入 → 400(舊:一律 500;utils/httpStatus.ts dbErrorStatus)" }, as: "admin", method: "PUT", path: "/api/lessons/2", body: {}, write: true, expectStatus: 500 },
  { name: "更新 loom_url 解析失敗 → 400", as: "admin", method: "PUT", path: "/api/lessons/2", body: { loom_url: "nope" }, write: true, expectStatus: 400 },
  { name: "更新 換成別支影片的 loom_url(唯一索引)→ 500", knownDiff: { id: "KD-20", reason: "P-22:唯一值重複 → 409(舊:一律 500;utils/httpStatus.ts dbErrorStatus)" }, as: "admin", method: "PUT", path: "/api/lessons/2",
    body: { loom_url: "https://www.loom.com/share/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", thumbnail_url: "https://res.cloudinary.com/q.jpg" }, write: true, expectStatus: 500 },
  { name: "詳情 fixture 3001(view_count 0 → 1)", method: "GET", path: "/api/lessons/3001", write: true,
    knownDiff: { id: "KD-08", reason: "同上:舊程式的 view_count 累加從未送出" } },
  { name: "更新 id 0 → 400", as: "admin", method: "PUT", path: "/api/lessons/0", body: { title: "x" }, write: true, expectStatus: 400 },

  // ---- 刪除 ----
  { name: "軟刪除", as: "admin", method: "DELETE", path: "/api/lessons/3", write: true },
  { name: "軟刪除 不存在(0 列仍成功)", as: "admin", method: "DELETE", path: "/api/lessons/9999", write: true },
  { name: "軟刪除 id 非數字 → 400", as: "admin", method: "DELETE", path: "/api/lessons/x", write: true, expectStatus: 400 },
  { name: "軟刪除 未登入 → 401", method: "DELETE", path: "/api/lessons/3", write: true, expectStatus: 401 },

  // ---- 上傳截圖(不碰 DB)。成功路徑的檔名含時間戳 + 亂數、公開網址含各自閘道埠 → 兩邊必然不同,只測錯誤分支 ----
  { name: "上傳截圖 無效 data URL → 400", as: "admin", method: "POST", path: "/api/lessons/upload-thumbnail", body: { image: "nope" }, write: true, expectStatus: 400 },

  // ── W6:縮圖 temp → {id}/thumb_{ts}{rand}.webp(copy;temp 副本留給 cron)──
  { name: "W6 上傳截圖(base64 → lesson-thumbnails/temp/)", as: "admin", method: "POST", path: "/api/lessons/upload-thumbnail", write: true, body: { image: dataUrl(PNG_B) } },
  { name: "W6 新增 本站暫存縮圖 → finalize", as: "admin", method: "POST", path: "/api/lessons", write: true,
    body: { title: "暫存縮圖", loom_url: LOOM_A, duration_seconds: 5, thumbnail_url: `@@MEDIA@@${SEED.lessonTemp}` } },
  { name: "W6 更新 本站暫存縮圖 → finalize", as: "admin", method: "PUT", path: "/api/lessons/3", write: true,
    body: { thumbnail_url: `@@MEDIA@@${SEED.lessonTemp}` } },
  { name: "W6 更新 暫存檔不存在 → finalize 失敗沿用暫存網址", as: "admin", method: "PUT", path: "/api/lessons/3", write: true,
    body: { thumbnail_url: "@@MEDIA@@lesson-thumbnails/temp/thumb_1700000000009_none00.webp" } },
]);
