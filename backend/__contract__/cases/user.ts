/** routes/user.ts —— 起始案例(改寫者負責補齊該檔全部端點) */
import { defineCases } from "../lib/define.js";

export default defineCases("user", [
  { name: "我的課程", as: "member", method: "GET", path: "/api/user/courses" },
  { name: "我的個資", as: "member", method: "GET", path: "/api/user/profile" },
]);
