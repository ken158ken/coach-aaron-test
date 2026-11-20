/** routes/track.ts —— pageview(公開寫入)+ 後台流量彙總 */
import { defineCases } from "../lib/define.js";

export default defineCases("track", [
  { name: "流量摘要(traffic_events 分組)", as: "admin", method: "GET", path: "/api/admin/traffic/summary?days=30" },
  { name: "流量摘要 預設天數(days 非數字)", as: "admin", method: "GET", path: "/api/admin/traffic/summary?days=abc" },
  { name: "流量摘要 1 天", as: "coach", method: "GET", path: "/api/admin/traffic/summary?days=1" },
  { name: "流量摘要 上限 90 天", as: "admin", method: "GET", path: "/api/admin/traffic/summary?days=999" },
  { name: "流量摘要 會員 → 403", as: "member", method: "GET", path: "/api/admin/traffic/summary", expectStatus: 403 },
  { name: "流量摘要 未登入 → 401", method: "GET", path: "/api/admin/traffic/summary", expectStatus: 401 },
  { name: "pageview 寫入(AI 來源)", method: "POST", path: "/api/track/pageview",
    body: { path: "/articles/x", referrer: "https://chatgpt.com/c/abc?q=1", lang: " zh-TW " }, write: true, expectStatus: 204 },
  { name: "pageview 寫入(無 referrer、無 lang)", method: "POST", path: "/api/track/pageview",
    body: { path: "/" }, write: true, expectStatus: 204 },
  { name: "pageview path 不是 / 開頭 → 204 不寫", method: "POST", path: "/api/track/pageview",
    body: { path: "http://evil" }, write: true, expectStatus: 204 },
  { name: "pageview 沒有 path → 204 不寫", method: "POST", path: "/api/track/pageview",
    body: {}, write: true, expectStatus: 204 },
]);
