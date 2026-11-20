/** routes/landing.ts —— 起始案例。含規劃書點名的 landing.ts:181 / :397(對 view 的嵌入 lp_templates(…)) */
import { defineCases } from "../lib/define.js";

export default defineCases("landing", [
  { name: "模板列表(text[] contains 篩選)", method: "GET", path: "/api/landing/templates?tag=fitness" },
  { name: "模板詳情 含選項", method: "GET", path: "/api/landing/templates/1?include_options=1" },
  { name: "依 slug 取銷售頁(嵌入 lp_templates)", method: "GET", path: "/api/landing/projects/slug/fitness-start" },
  { name: "銷售頁詳情(嵌入 lp_templates(*))", as: "admin", method: "GET", path: "/api/landing/projects/1" },
  { name: "名單列表 分頁 + count", as: "admin", method: "GET", path: "/api/landing/leads?page=2&limit=10" },
  { name: "名單統計", as: "admin", method: "GET", path: "/api/landing/leads/stats" },
]);
