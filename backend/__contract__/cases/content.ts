/** routes/content.ts —— 起始案例(改寫者負責補齊該檔全部端點) */
import { defineCases } from "../lib/define.js";

export default defineCases("content", [
  { name: "網站內容", method: "GET", path: "/api/content" },
  { name: "有效彈窗(時間區間)", method: "GET", path: "/api/content/popup/active" },
]);
