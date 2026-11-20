/** routes/lessons.ts —— 起始案例(改寫者負責補齊該檔全部端點) */
import { defineCases } from "../lib/define.js";

export default defineCases("lessons", [
  { name: "課程影片列表", method: "GET", path: "/api/lessons" },
]);
