/** routes/search.ts —— 既有 bug:查了不存在的欄位(courses.id/title…、articles.id/title…),錯誤被吞、永遠回空 */
import { defineCases } from "../lib/define.js";

const KD01 = { id: "KD-01", reason: "search.ts 原本查不存在的欄位 → 永遠空結果;改寫修正欄位名(只搜公開可見的資料)" };

export default defineCases("search", [
  { name: "站內搜尋(改寫時順手修欄位 → 會有結果)", method: "GET", path: "/api/search?q=%E8%A8%93%E7%B7%B4", knownDiff: KD01 },
  { name: "站內搜尋 課程 + 評價(入門)", method: "GET", path: "/api/search?q=%E5%85%A5%E9%96%80", knownDiff: KD01 },
  { name: "站內搜尋 文章留言(好文)", method: "GET", path: "/api/search?q=%E5%A5%BD%E6%96%87", knownDiff: KD01 },
  { name: "站內搜尋 只命中隱藏/已刪除的留言與評價 → 仍空", method: "GET", path: "/api/search?q=%E5%B7%B2%E5%88%AA%E9%99%A4" },
  { name: "站內搜尋 只命中草稿 → 仍空", method: "GET", path: "/api/search?q=%E8%8D%89%E7%A8%BF" },
  { name: "站內搜尋 太短", method: "GET", path: "/api/search?q=a" },
  { name: "站內搜尋 空字串", method: "GET", path: "/api/search?q=" },
  { name: "站內搜尋 只有萬用字元(消毒後太短)", method: "GET", path: "/api/search?q=%25%25_" },
]);
