/** routes/courses.ts —— 起始案例(改寫者負責補齊該檔全部端點) */
import { defineCases } from "../lib/define.js";

export default defineCases("courses", [
  { name: "課程列表", method: "GET", path: "/api/courses" },
  { name: "課程詳情 依 slug", method: "GET", path: "/api/courses/fitness-beginner" },
  { name: "課程評論", method: "GET", path: "/api/courses/1/reviews" },
]);
