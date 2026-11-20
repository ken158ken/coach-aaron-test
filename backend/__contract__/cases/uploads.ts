/**
 * routes/uploads.ts(0 條查詢;2 個端點,只補案例)
 * runner 只送 JSON 本體(沒有 multipart)→ 成功上傳路徑測不到(且檔名含時間戳 + 亂數、公開網址含各自閘道埠);
 * 這裡涵蓋權限、類別 / 識別碼驗證、沒附檔案三種分支。
 */
import { defineCases } from "../lib/define.js";

export default defineCases("uploads", [
  { name: "暫存上傳 未登入 → 401", method: "POST", path: "/api/uploads/course/temp", expectStatus: 401 },
  { name: "暫存上傳 會員 → 403", as: "member", method: "POST", path: "/api/uploads/course/temp", expectStatus: 403 },
  { name: "暫存上傳 不支援的類別 → 404", as: "admin", method: "POST", path: "/api/uploads/nope/temp", expectStatus: 404 },
  { name: "暫存上傳 沒附檔案 → 400", as: "admin", method: "POST", path: "/api/uploads/lesson/temp", body: { kind: "thumb" }, write: true, expectStatus: 400 },
  { name: "正式上傳 未登入 → 401", method: "POST", path: "/api/uploads/course/1", expectStatus: 401 },
  { name: "正式上傳 不支援的類別 → 404", as: "admin", method: "POST", path: "/api/uploads/nope/1", expectStatus: 404 },
  { name: "正式上傳 識別碼不合法 → 400", as: "admin", method: "POST", path: "/api/uploads/course/abc", expectStatus: 400 },
  { name: "正式上傳 gallery 識別碼不合法 → 400", as: "admin", method: "POST", path: "/api/uploads/gallery/gallery_x", expectStatus: 400 },
  { name: "正式上傳 沒附檔案 → 400", as: "coach", method: "POST", path: "/api/uploads/article/3", body: {}, write: true, expectStatus: 400 },
]);
