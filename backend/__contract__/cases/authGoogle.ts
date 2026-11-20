/**
 * routes/authGoogle.ts(本身沒有查詢;資料存取全在 utils/oauth.ts → G3)
 * 對照環境沒有 GOOGLE_CLIENT_ID 且擋掉對外連線 → 這裡只測得到「未設定 / 參數錯 / 對外失敗」的分支(兩邊應一樣)。
 * 資料存取層(社群登入的查找 / 建立 / 綁定)的對照在 __contract__/tools/oauth-compare.ts(直接呼叫 utils/oauth.ts)。
 */
import { defineCases } from "../lib/define.js";

const STATE = "g3-fake-state";
export default defineCases("authGoogle", [
  { name: "發起登入 未設定 → 503", method: "GET", path: "/api/auth/google", expectStatus: 503 },
  { name: "callback 使用者拒絕 → access_denied", method: "GET", path: "/api/auth/google/callback?error=access_denied", expectStatus: 302 },
  { name: "callback 缺 code → no_code", method: "GET", path: "/api/auth/google/callback", expectStatus: 302 },
  { name: "callback state 沒有 cookie → invalid_state", method: "GET", path: `/api/auth/google/callback?code=abc&state=${STATE}`, expectStatus: 302 },
  { name: "callback state 不符 → invalid_state", method: "GET", path: `/api/auth/google/callback?code=abc&state=${STATE}`, headers: { cookie: "oauth_state=other" }, expectStatus: 302 },
  { name: "callback state 相符 → 換 token(對外被擋)→ server_error", method: "GET", path: `/api/auth/google/callback?code=abc&state=${STATE}`, headers: { cookie: `oauth_state=${STATE}` }, expectStatus: 302 },
  { name: "綁定 未登入 → 401", method: "POST", path: "/api/auth/google/bind", body: { accessToken: "fake" }, expectStatus: 401 },
  { name: "綁定 缺 token → 400", as: "member", method: "POST", path: "/api/auth/google/bind", body: {}, expectStatus: 400 },
  { name: "綁定 取 profile(對外被擋)→ 500", as: "member", method: "POST", path: "/api/auth/google/bind", body: { accessToken: "fake" }, write: true, expectStatus: 500 },
]);
