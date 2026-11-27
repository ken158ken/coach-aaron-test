/**
 * routes/videos.ts(G3 改寫:13 條查詢;8 個端點)
 * W6:縮圖改成本機檔案(storage/mediaStore.ts)。案例本體用 @@MEDIA@@ 寫「本站暫存網址」(runner 換成各邊的前綴),
 * upload-thumbnail 成功、temp → {id}.webp(move;目的已存在先刪)、只換 ?v= 都有案例;檔案系統最終狀態逐檔比。
 */
import { defineCases } from "../lib/define.js";
import { PNG_A, PNG_B, PNG_C, PNG_D, png, dataUrl, SEED } from "../lib/mediaFixtures.js";

const EXT = "https://img.example.test/thumb.jpg";

export default defineCases("videos", [
  // ---- 公開列表:count + range ----
  { name: "影片列表 預設", method: "GET", path: "/api/videos" },
  { name: "影片列表 分頁 offset=2 limit=3", method: "GET", path: "/api/videos?offset=2&limit=3" },
  { name: "影片列表 limit 超過 50 → 50", method: "GET", path: "/api/videos?limit=500" },
  { name: "影片列表 參數非數字 → 預設", method: "GET", path: "/api/videos?offset=abc&limit=xyz" },
  { name: "影片列表 offset 負數 → 0", method: "GET", path: "/api/videos?offset=-5&limit=2" },
  { name: "影片列表 offset 剛好到尾", method: "GET", path: "/api/videos?offset=5&limit=5" },
  { name: "影片列表 offset 超過總數(count 是另一條查詢 → 不會 416)", method: "GET", path: "/api/videos?offset=50" },

  // ---- admin 列表 ----
  { name: "admin 全部影片", as: "admin", method: "GET", path: "/api/videos/admin/all" },
  { name: "admin 全部影片 未登入 → 401", method: "GET", path: "/api/videos/admin/all", expectStatus: 401 },
  { name: "admin 全部影片 會員 → 403", as: "member", method: "GET", path: "/api/videos/admin/all", expectStatus: 403 },

  // ---- 批量新增 ----
  { name: "批量新增 三筆(部分有 description、外部縮圖)", as: "admin", method: "POST", path: "/api/videos/batch", write: true,
    body: { videos: [
      { title: "批次一", url: "https://instagram.example.test/p/1", description: "說明一", thumbnail: EXT },
      { title: "批次二", url: "https://youtube.example.test/2", type: "youtube" },
      { title: "批次三", url: "https://instagram.example.test/p/3", description: "", thumbnail: "" },
    ] } },
  { name: "批量新增 都沒有 description", as: "coach", method: "POST", path: "/api/videos/batch", write: true,
    body: { videos: [{ title: "只有一筆", url: "https://instagram.example.test/p/9" }] } },
  { name: "批量新增 某筆缺 title → 500(NOT NULL)", knownDiff: { id: "KD-20", reason: "P-22:壞輸入 → 400(舊:一律 500;utils/httpStatus.ts dbErrorStatus)" }, as: "admin", method: "POST", path: "/api/videos/batch", write: true, expectStatus: 500,
    body: { videos: [{ title: "有", url: "u1" }, { url: "u2" }] } },
  { name: "批量新增 空陣列 → 400", as: "admin", method: "POST", path: "/api/videos/batch", body: { videos: [] }, write: true, expectStatus: 400 },
  { name: "批量新增 不是陣列 → 400", as: "admin", method: "POST", path: "/api/videos/batch", body: { videos: "x" }, write: true, expectStatus: 400 },

  // ---- 單筆新增 ----
  { name: "新增影片 全欄位 + 外部縮圖", as: "admin", method: "POST", path: "/api/videos", write: true,
    body: { title: "單筆", url: "https://youtube.example.test/s", type: "youtube", sortOrder: 7, description: "描述", thumbnail: EXT } },
  { name: "新增影片 最少欄位(預設值)", as: "admin", method: "POST", path: "/api/videos", write: true, body: { title: "最少", url: "https://instagram.example.test/m" } },
  { name: "新增影片 description null", as: "admin", method: "POST", path: "/api/videos", write: true, body: { title: "n", url: "u", description: null } },
  { name: "新增影片 缺 url → 500", knownDiff: { id: "KD-20", reason: "P-22:壞輸入 → 400(舊:一律 500;utils/httpStatus.ts dbErrorStatus)" }, as: "admin", method: "POST", path: "/api/videos", write: true, body: { title: "x" }, expectStatus: 500 },
  { name: "新增影片 會員 → 403", as: "member", method: "POST", path: "/api/videos", write: true, body: { title: "x", url: "u" }, expectStatus: 403 },

  // ---- 上傳縮圖(只測錯誤分支)----
  { name: "上傳縮圖 不是 data URL → 400", as: "admin", method: "POST", path: "/api/videos/upload-thumbnail", body: { image: "http://x" }, write: true, expectStatus: 400 },
  { name: "上傳縮圖 壞圖 → 500", as: "admin", method: "POST", path: "/api/videos/upload-thumbnail", body: { image: "data:image/png;base64,AAAA" }, write: true, expectStatus: 500 },

  // ---- 排序 ----
  { name: "排序 三筆", as: "admin", method: "PUT", path: "/api/videos/admin/reorder", write: true,
    body: { orders: [{ id: 1, sortOrder: 30 }, { id: 2, sortOrder: 10 }, { id: 3, sortOrder: null }] } },
  { name: "排序 含不存在 / 格式錯 / 沒給 sortOrder 的項目(略過)", as: "admin", method: "PUT", path: "/api/videos/admin/reorder", write: true,
    body: { orders: [{ id: 99999, sortOrder: 1 }, { id: "abc", sortOrder: 2 }, { id: 4 }, { sortOrder: 3 }, { id: 5, sortOrder: -1 }] } },
  { name: "排序 orders 沒給 → 500", as: "admin", method: "PUT", path: "/api/videos/admin/reorder", body: {}, write: true, expectStatus: 500 },

  // ---- 更新 ----
  { name: "更新影片 多欄位 + 外部縮圖", as: "admin", method: "PUT", path: "/api/videos/2", write: true,
    body: { title: "改名", url: "https://u.example.test", type: "youtube", sortOrder: 0, isVisible: false, description: "d", thumbnail: EXT } },
  { name: "更新影片 清空縮圖(Storage remove)", as: "admin", method: "PUT", path: "/api/videos/3", body: { thumbnail: "" }, write: true },
  { name: "更新影片 description 設 null", as: "admin", method: "PUT", path: "/api/videos/1", body: { description: null }, write: true },
  { name: "更新影片 空本體 → 500", knownDiff: { id: "KD-20", reason: "P-22:壞輸入 → 400(舊:一律 500;utils/httpStatus.ts dbErrorStatus)" }, as: "admin", method: "PUT", path: "/api/videos/1", body: {}, write: true, expectStatus: 500 },
  { name: "更新影片 不存在 → 500", knownDiff: { id: "KD-20", reason: "P-22:要更新 / 刪除的列不存在 → 404(舊:一律 500;utils/httpStatus.ts dbErrorStatus)" }, as: "admin", method: "PUT", path: "/api/videos/99999", body: { title: "x" }, write: true, expectStatus: 500 },
  { name: "更新影片 id 格式錯 → 500", knownDiff: { id: "KD-20", reason: "P-22:壞輸入 → 400(舊:一律 500;utils/httpStatus.ts dbErrorStatus)" }, as: "admin", method: "PUT", path: "/api/videos/abc", body: { title: "x" }, write: true, expectStatus: 500 },

  // ---- 刪除 ----
  { name: "刪除影片(連縮圖)", as: "admin", method: "DELETE", path: "/api/videos/6", write: true },
  { name: "刪除影片 不存在(0 列仍成功)", as: "admin", method: "DELETE", path: "/api/videos/99999", write: true },
  { name: "刪除影片 id 格式錯 → 500", knownDiff: { id: "KD-20", reason: "P-22:壞輸入 → 400(舊:一律 500;utils/httpStatus.ts dbErrorStatus)" }, as: "admin", method: "DELETE", path: "/api/videos/abc", write: true, expectStatus: 500 },

  // ── W6:縮圖上傳(temp_{ts}_{rand}.webp)與 temp → {video_id}.webp(move;目的已存在先刪)──
  { name: "W6 上傳縮圖 成功", as: "admin", method: "POST", path: "/api/videos/upload-thumbnail", write: true, body: { image: dataUrl(PNG_A) } },
  { name: "W6 批量新增 一筆帶本站暫存縮圖(move 成 {id}.webp + ?v=)", as: "admin", method: "POST", path: "/api/videos/batch", write: true,
    body: { videos: [{ title: "有縮圖", url: "https://instagram.example.test/p/w6", thumbnail: `@@MEDIA@@${SEED.videoTemp1}` },
                     { title: "外部縮圖", url: "https://instagram.example.test/p/w6b", thumbnail: EXT }] } },
  { name: "W6 批量新增 暫存縮圖不存在(move 失敗 → 縮圖留空)", as: "admin", method: "POST", path: "/api/videos/batch", write: true,
    body: { videos: [{ title: "壞縮圖", url: "https://instagram.example.test/p/w6c", thumbnail: "@@MEDIA@@thumbnails/temp_1700000000009_nope00.webp" }] } },
  { name: "W6 新增影片 本站暫存縮圖", as: "admin", method: "POST", path: "/api/videos", write: true,
    body: { title: "單筆縮圖", url: "https://youtube.example.test/w6", thumbnail: `@@MEDIA@@${SEED.videoTemp2}` } },
  { name: "W6 更新影片 換成本站暫存縮圖(既有 2.webp 先刪再 move)", as: "admin", method: "PUT", path: "/api/videos/2", write: true,
    body: { thumbnail: `@@MEDIA@@${SEED.videoTemp1}` } },
  { name: "W6 更新影片 已是最終檔名 → 只換 ?v=", as: "admin", method: "PUT", path: "/api/videos/1", write: true,
    body: { thumbnail: "@@MEDIA@@thumbnails/1.webp?v=1700000000000" } },
]);
