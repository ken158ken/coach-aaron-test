/** routes/user.ts —— 6 端點全覆蓋(G4) */
import { defineCases } from "../lib/define.js";

/** 6×4 紅色 PNG(sharp 產生);兩邊同一個 sharp → 處理結果逐位元相同 */
const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAYAAAAECAIAAAAiZtkUAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAEUlEQVQImWM4IWeDhhjIFQIAFsgbMdigrlwAAAAASUVORK5CYII=";

export default defineCases("user", [
  // GET /courses
  { name: "我的課程", as: "member", method: "GET", path: "/api/user/courses" },
  { name: "我的課程 另一會員", as: "member2", method: "GET", path: "/api/user/courses" },
  { name: "我的課程 沒資料 → []", as: "empty", method: "GET", path: "/api/user/courses" },
  { name: "我的課程 未登入 → 401", method: "GET", path: "/api/user/courses", expectStatus: 401 },

  // GET /courses/:courseId/access
  { name: "課程權限 已買(無期限)", as: "member", method: "GET", path: "/api/user/courses/1/access" },
  { name: "課程權限 已買(未過期)", as: "member", method: "GET", path: "/api/user/courses/2/access" },
  { name: "課程權限 沒買", as: "member", method: "GET", path: "/api/user/courses/3/access" },
  { name: "課程權限 別人買的課 → false", as: "member2", method: "GET", path: "/api/user/courses/1/access" },
  { name: "課程權限 courseId 非數字 → false", as: "member", method: "GET", path: "/api/user/courses/abc/access" },
  {
    name: "課程權限 管理員(舊查詢 admin_whitelist.user_id 不存在 → 不走管理員捷徑)",
    as: "admin", method: "GET", path: "/api/user/courses/1/access",
  },
  { name: "課程權限 教練(同上)", as: "coach", method: "GET", path: "/api/user/courses/1/access" },
  { name: "課程權限 未登入 → 401", method: "GET", path: "/api/user/courses/1/access", expectStatus: 401 },

  // GET /profile
  { name: "我的個資", as: "member", method: "GET", path: "/api/user/profile" },
  { name: "我的個資 教練", as: "coach", method: "GET", path: "/api/user/profile" },
  { name: "我的個資 未登入 → 401", method: "GET", path: "/api/user/profile", expectStatus: 401 },

  // PUT /profile
  { name: "改個資 顯示名稱 + 電話", as: "member", method: "PUT", path: "/api/user/profile",
    body: { displayName: "  Amy   新名字 ", phoneNumber: "0912-345-678" }, write: true },
  { name: "改個資 清空電話", as: "member", method: "PUT", path: "/api/user/profile", body: { phoneNumber: " " }, write: true },
  { name: "改個資 只有未知欄位 → 400", as: "member", method: "PUT", path: "/api/user/profile",
    body: { email: "x@example.test", is_admin: true }, write: true, expectStatus: 400 },
  { name: "改個資 未知欄位被忽略", as: "member", method: "PUT", path: "/api/user/profile",
    body: { displayName: "Amy", email: "evil@example.test" }, write: true },
  { name: "改個資 電話格式錯 → 400", as: "member", method: "PUT", path: "/api/user/profile",
    body: { phoneNumber: "12345" }, write: true, expectStatus: 400 },
  { name: "改個資 名稱含 script → 400", as: "member", method: "PUT", path: "/api/user/profile",
    body: { displayName: "javascript:alert(1)" }, write: true, expectStatus: 400 },
  { name: "改個資 空本體 → 400", as: "member", method: "PUT", path: "/api/user/profile", body: {}, write: true, expectStatus: 400 },
  { name: "改個資 電話撞別人(UNIQUE)→ 500", as: "member2", method: "PUT", path: "/api/user/profile",
    body: { phoneNumber: "0911000003" }, write: true, expectStatus: 500 },
  { name: "改個資 未登入 → 401", method: "PUT", path: "/api/user/profile", body: { displayName: "x" }, write: true, expectStatus: 401 },

  // POST /avatar
  { name: "上傳頭像 upload", as: "member", method: "POST", path: "/api/user/avatar",
    body: { image: `data:image/png;base64,${PNG}` }, write: true },
  { name: "上傳頭像 generated", as: "member2", method: "POST", path: "/api/user/avatar",
    body: { image: PNG, type: "generated" }, write: true },
  { name: "上傳頭像 沒圖 → 400", as: "member", method: "POST", path: "/api/user/avatar", body: {}, write: true, expectStatus: 400 },
  { name: "上傳頭像 壞圖 → 500", as: "member", method: "POST", path: "/api/user/avatar",
    body: { image: "bm90IGFuIGltYWdl" }, write: true, expectStatus: 500 },
  { name: "上傳頭像 未登入 → 401", method: "POST", path: "/api/user/avatar", body: { image: PNG }, write: true, expectStatus: 401 },

  // DELETE /avatar
  { name: "刪頭像", as: "member", method: "DELETE", path: "/api/user/avatar", write: true },
  { name: "刪頭像 沒頭像的人(仍 success)", as: "empty", method: "DELETE", path: "/api/user/avatar", write: true },
  { name: "刪頭像 未登入 → 401", method: "DELETE", path: "/api/user/avatar", write: true, expectStatus: 401 },
]);
