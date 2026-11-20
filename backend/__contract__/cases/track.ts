/** routes/track.ts —— 起始案例(改寫者負責補齊該檔全部端點) */
import { defineCases } from "../lib/define.js";

export default defineCases("track", [
  { name: "流量摘要(traffic_events 分組)", as: "admin", method: "GET", path: "/api/admin/traffic/summary?days=30" },
]);
