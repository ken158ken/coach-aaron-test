/**
 * routes/uploads.ts(0 條查詢;2 個端點,只補案例)
 * 涵蓋權限、類別 / 識別碼驗證、沒附檔案;整合時 runner 加了 multipart 能力(case.multipart),補了 multer 的
 * 格式 / 張數拒絕分支(不碰 Storage)。成功上傳路徑(Storage + 檔名含時間戳 + 亂數)留給 Storage 改寫工作包。
 */
import { defineCases } from "../lib/define.js";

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
]);
