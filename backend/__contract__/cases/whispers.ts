/** routes/whispers.ts —— 起始案例(改寫者負責補齊該檔全部端點) */
import { defineCases } from "../lib/define.js";

export default defineCases("whispers", [
  { name: "悄悄話列表", as: "coach", method: "GET", path: "/api/whispers" },
]);
