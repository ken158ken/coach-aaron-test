/** routes/notes.ts —— 起始案例(bigint[] ancestors、double sort_order、jsonb content) */
import { defineCases } from "../lib/define.js";

export default defineCases("notes", [
  { name: "我的筆記本", as: "member", method: "GET", path: "/api/notes/notebooks" },
  { name: "筆記本樹", as: "member", method: "GET", path: "/api/notes/notebooks/1/tree" },
  { name: "單頁(jsonb content、bigint[] ancestors)", as: "member", method: "GET", path: "/api/notes/pages/3" },
  { name: "別人的頁 → 403/404", as: "member2", method: "GET", path: "/api/notes/pages/3" },
]);
