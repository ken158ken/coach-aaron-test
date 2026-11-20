/** routes/search.ts —— 既有 bug:查了不存在的欄位(courses.id/title…、articles.id/title…),錯誤被吞、永遠回空 */
import { defineCases } from "../lib/define.js";

export default defineCases("search", [
  {
    name: "站內搜尋(改寫時順手修欄位 → 會有結果)", method: "GET", path: "/api/search?q=%E8%A8%93%E7%B7%B4",
    knownDiff: { id: "KD-01", reason: "search.ts 原本查不存在的欄位 → 永遠空結果;改寫依規劃書修正欄位名" },
  },
  { name: "站內搜尋 太短", method: "GET", path: "/api/search?q=a" },
]);
