/** routes/coach.ts —— 起始案例(改寫者負責補齊該檔全部端點) */
import { defineCases } from "../lib/define.js";

export default defineCases("coach", [
  { name: "教練可預約時段規則", method: "GET", path: "/api/coach/availability" },
]);
