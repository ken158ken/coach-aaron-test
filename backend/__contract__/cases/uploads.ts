/**
 * routes/uploads.ts(0 條查詢;2 個端點,只補案例)
 * 涵蓋權限、類別 / 識別碼驗證、沒附檔案;整合時 runner 加了 multipart 能力(case.multipart),補了 multer 的
 * 格式 / 張數拒絕分支(不碰 Storage)。W6 補了成功路徑:檔名含時間戳 + 亂數 → 依內容配對正規化(compare.ts 規則 7),檔案系統最終狀態逐檔比。
 */
import { defineCases } from "../lib/define.js";
import { PNG_A, PNG_B, PNG_C, PNG_D, png, dataUrl, SEED } from "../lib/mediaFixtures.js";

export default defineCases("uploads", [
  { name: "暫存上傳 未登入 → 401", method: "POST", path: "/api/uploads/course/temp", expectStatus: 401 },
  { name: "暫存上傳 會員 → 403", as: "member", method: "POST", path: "/api/uploads/course/temp", expectStatus: 403 },
  { name: "暫存上傳 不支援的類別 → 404", as: "admin", method: "POST", path: "/api/uploads/nope/temp", expectStatus: 404 },
  { name: "暫存上傳 沒附檔案 → 400", as: "admin", method: "POST", path: "/api/uploads/lesson/temp", body: { kind: "thumb" }, write: true, expectStatus: 400 },
  { name: "暫存上傳 multipart 非圖片格式 → 400(fileFilter)", as: "admin", method: "POST", path: "/api/uploads/course/temp", write: true, expectStatus: 400,
    multipart: { fields: { kind: "thumb" }, files: [{ field: "file", filename: "a.txt", contentType: "text/plain", data: "not an image" }] } },
  { name: "暫存上傳 multipart 兩張 → 400(LIMIT_FILE_COUNT)", as: "admin", method: "POST", path: "/api/uploads/course/temp", write: true, expectStatus: 400,
    multipart: { files: [
      { field: "file", filename: "a.png", contentType: "image/png", data: { base64: "iVBORw0KGgo=" } },
      { field: "file", filename: "b.png", contentType: "image/png", data: { base64: "iVBORw0KGgo=" } },
    ] } },
  { name: "正式上傳 未登入 → 401", method: "POST", path: "/api/uploads/course/1", expectStatus: 401 },
  { name: "正式上傳 不支援的類別 → 404", as: "admin", method: "POST", path: "/api/uploads/nope/1", expectStatus: 404 },
  { name: "正式上傳 識別碼不合法 → 400", as: "admin", method: "POST", path: "/api/uploads/course/abc", expectStatus: 400 },
  { name: "正式上傳 gallery 識別碼不合法 → 400", as: "admin", method: "POST", path: "/api/uploads/gallery/gallery_x", expectStatus: 400 },
  { name: "正式上傳 沒附檔案 → 400", as: "coach", method: "POST", path: "/api/uploads/article/3", body: {}, write: true, expectStatus: 400 },

  // ── W6:成功路徑(本機檔案;OLD 經真的存檔的假 Storage)。檔案系統最終狀態逐檔比(lib/media.ts)──
  { name: "W6 暫存上傳 course cover 成功(sharp → webp → temp/)", as: "admin", method: "POST", path: "/api/uploads/course/temp?kind=cover", write: true,
    multipart: { files: [png("file", PNG_A)] } },
  { name: "W6 暫存上傳 kind 放 body、lesson thumb", as: "coach", method: "POST", path: "/api/uploads/lesson/temp", write: true,
    multipart: { fields: { kind: "thumb" }, files: [png("file", PNG_B)] } },
  { name: "W6 正式上傳 article/3 content", as: "coach", method: "POST", path: "/api/uploads/article/3?kind=content", write: true,
    multipart: { files: [png("file", PNG_C)] } },
  { name: "W6 正式上傳 gallery_5(kind 不合法 → 預設 photo)", as: "admin", method: "POST", path: "/api/uploads/gallery/gallery_5?kind=weird", write: true,
    multipart: { files: [png("file", PNG_D)] } },
  { name: "W6 正式上傳 site-content site_hero image", as: "admin", method: "POST", path: "/api/uploads/site-content/hero?kind=image", write: true,
    multipart: { files: [png("file", PNG_A)] } },
  { name: "W6 暫存上傳 超過 5 MB → 400(multer LIMIT_FILE_SIZE),不落檔", as: "admin", method: "POST", path: "/api/uploads/course/temp", write: true, expectStatus: 400,
    multipart: { files: [{ field: "file", filename: "big.png", contentType: "image/png", data: "x".repeat(5 * 1024 * 1024 + 1) }] } },
  { name: "W6 正式上傳 壞圖(宣稱 image/png、內容是 HTML)→ sharp 失敗 → 500,不落檔", as: "admin", method: "POST", path: "/api/uploads/course/12", write: true, expectStatus: 500,
    multipart: { files: [{ field: "file", filename: "x.png", contentType: "image/png", data: "<html><script>alert(1)</script></html>" }] } },
]);
