/** routes/auth.ts —— 起始案例(改寫者負責補齊該檔全部端點) */
import { defineCases } from "../lib/define.js";

export default defineCases("auth", [
  { name: "auth/me", as: "member", method: "GET", path: "/api/auth/me" },
]);
