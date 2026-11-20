/** routes/articles.ts —— 起始案例。含 articles.ts:151 的外鍵欄位提示嵌入 users:author_id(…) */
import { defineCases } from "../lib/define.js";

export default defineCases("articles", [
  { name: "公開列表 分頁", method: "GET", path: "/api/articles?page=1&limit=3" },
  { name: "公開列表 featured", method: "GET", path: "/api/articles?featured=true" },
  { name: "依 slug 取文章(嵌入作者)", method: "GET", path: "/api/articles/test-beginner-10-mistakes", write: true /* 會 view_count + 1 */ },
  { name: "沒有作者的文章(多對一嵌入 = null)", method: "GET", path: "/api/articles/no-author-article", write: true },
  { name: "不存在的 slug", method: "GET", path: "/api/articles/no-such-article" },
  { name: "留言(巢狀回覆)", method: "GET", path: "/api/articles/1/comments" },
  { name: "後台全部 搜尋", as: "admin", method: "GET", path: "/api/articles/admin/all?search=%E8%A8%93%E7%B7%B4" },
]);
