/** routes/feedback.ts —— 起始案例(私有圖下載走 Storage stub) */
import { defineCases } from "../lib/define.js";

export default defineCases("feedback", [
  { name: "回饋單列表(分頁 + 狀態)", as: "coach", method: "GET", path: "/api/feedback/admin?page=1&limit=10" },
  { name: "回饋單統計", as: "coach", method: "GET", path: "/api/feedback/admin/stats" },
  { name: "回饋單詳情(訊息 + 圖片)", as: "coach", method: "GET", path: "/api/feedback/admin/10000000-0000-4000-8000-000000000001" },
  { name: "私有圖下載", as: "coach", method: "GET", path: "/api/feedback/images/12000000-0000-4000-8000-000000000001/file" },
]);
