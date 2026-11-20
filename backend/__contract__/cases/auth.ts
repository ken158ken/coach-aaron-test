/**
 * routes/auth.ts(G3 改寫:18 條查詢;9 個端點)
 *
 * 登入流程的測法:
 *   - 帳密登入 / 註冊:fixture 33-g3-auth.sql 的使用者密碼雜湊 = bcrypt("g3-fake-password-1")(假密碼,只在對照環境)
 *   - OAuth 交換(/oauth-exchange):code 是 JWT {sub, p:"ox"},這裡用對照環境的測試密鑰自己簽
 *     (= utils/oauth.ts generateExchangeCode 的格式;有效期放寬到 10 分鐘,避免案例排隊時過期)
 *   - 過期 / 用途不對 / 簽章不對的 token 各一案;JWT 在比對時一律正規化成 <JWT>,報表不會出現 token 本體
 */
import jwt from "jsonwebtoken";
import { defineCases } from "../lib/define.js";
import { devEnv } from "../lib/devenv.js";

const SECRET = devEnv().APP_JWT_SECRET;
const PW = "g3-fake-password-1";
/** 註冊成功:users.password_hash 是 bcrypt(隨機 salt)→ 只忽略這一欄;users 其他欄與其他表照樣整表比對 */
const REGISTER_IGNORE = [{ column: "users.password_hash", reason: "bcrypt 隨機 salt,兩邊必然不同(登入案例另外驗證雜湊可用)" }];

/** OAuth exchange code(與 generateExchangeCode 同 payload) */
const xcode = (sub: unknown, opts: jwt.SignOptions = { expiresIn: "10m" }, p = "ox", secret = SECRET) =>
  jwt.sign({ sub, p }, secret, opts);
/** 一般登入 token(與 routes/auth.ts 簽的 payload 同形狀) */
const bearer = (userId: number, email: string, opts: jwt.SignOptions = { expiresIn: "7d" }, secret = SECRET) =>
  ({ authorization: `Bearer ${jwt.sign({ userId, username: `u${userId}`, email, displayName: null, isAdmin: false }, secret, opts)}` });

export default defineCases("auth", [
  // ---- /me ----
  { name: "auth/me", as: "member", method: "GET", path: "/api/auth/me" },
  { name: "auth/me 管理員(白名單)", as: "admin", method: "GET", path: "/api/auth/me" },
  { name: "auth/me 頭像 base64 優先", method: "GET", path: "/api/auth/me", headers: bearer(3002, "g3.admin@example.test") },
  { name: "auth/me 白名單停用 → 非管理員", method: "GET", path: "/api/auth/me", headers: bearer(3007, "g3.wl.inactive@example.test") },
  { name: "auth/me 已刪除的使用者(/me 不檢查 is_active,既有行為)", method: "GET", path: "/api/auth/me", headers: bearer(3004, "g3.deleted@example.test") },
  { name: "auth/me 使用者不存在 → 404", method: "GET", path: "/api/auth/me", headers: bearer(99999, "nobody@example.test"), expectStatus: 404 },
  { name: "auth/me 未登入 → 401", method: "GET", path: "/api/auth/me", expectStatus: 401 },
  { name: "auth/me token 過期 → 401/403", method: "GET", path: "/api/auth/me", headers: bearer(3, "amy.member@example.test", { expiresIn: -60 }) },
  { name: "auth/me token 簽章不對", method: "GET", path: "/api/auth/me", headers: bearer(3, "amy.member@example.test", { expiresIn: "7d" }, "wrong-secret-0123456789") },

  // ---- providers / logout(不碰 DB)----
  { name: "providers", method: "GET", path: "/api/auth/providers" },
  { name: "logout", as: "member", method: "POST", path: "/api/auth/logout" },

  // ---- 帳密登入 ----
  { name: "登入 成功(一般會員)", method: "POST", path: "/api/auth/login", body: { email: "g3.login@example.test", password: PW }, write: true },
  { name: "登入 成功(白名單管理員)", method: "POST", path: "/api/auth/login", body: { email: "g3.admin@example.test", password: PW }, write: true },
  { name: "登入 白名單停用 → 非管理員", method: "POST", path: "/api/auth/login", body: { email: "g3.wl.inactive@example.test", password: PW }, write: true },
  { name: "登入 密碼錯 → 401", method: "POST", path: "/api/auth/login", body: { email: "g3.login@example.test", password: "wrong" }, write: true, expectStatus: 401 },
  { name: "登入 不存在 → 401", method: "POST", path: "/api/auth/login", body: { email: "nobody@example.test", password: PW }, write: true, expectStatus: 401 },
  { name: "登入 停用帳號 → 401", method: "POST", path: "/api/auth/login", body: { email: "g3.inactive@example.test", password: PW }, write: true, expectStatus: 401 },
  { name: "登入 已刪除 → 401", method: "POST", path: "/api/auth/login", body: { email: "g3.deleted@example.test", password: PW }, write: true, expectStatus: 401 },
  { name: "登入 社群帳號(空密碼)→ 401", method: "POST", path: "/api/auth/login", body: { email: "g3.social@example.test", password: PW }, write: true, expectStatus: 401 },
  { name: "登入 email 大小寫不同 → 401(精確比對)", method: "POST", path: "/api/auth/login", body: { email: "G3.Login@example.test", password: PW }, write: true },
  { name: "登入 缺密碼 → 400", method: "POST", path: "/api/auth/login", body: { email: "g3.login@example.test" }, write: true, expectStatus: 400 },
  { name: "登入 email 格式錯 → 400", method: "POST", path: "/api/auth/login", body: { email: "not-an-email", password: PW }, write: true, expectStatus: 400 },

  // ---- 註冊 ----
  // 成功註冊的 users 列只忽略 password_hash(bcrypt 隨機 salt),其餘欄位、售價可見性整表比對。
  { name: "註冊 成功(建立售價可見性)", method: "POST", path: "/api/auth/register", write: true,
    body: { username: "g3_new_user", email: "g3.new@example.test", password: "another-fake-pw", displayName: "新朋友", phoneNumber: "0911300999" }, ignoreColumns: REGISTER_IGNORE },
  { name: "註冊 成功 沒給 displayName / 手機", method: "POST", path: "/api/auth/register", write: true,
    body: { username: "g3_new_user2", email: "g3.new2@example.test", password: "another-fake-pw" }, ignoreColumns: REGISTER_IGNORE },
  { name: "註冊 停用中的白名單 email → 非管理員", method: "POST", path: "/api/auth/register", write: true,
    body: { username: "g3_wl", email: "former.admin@example.test", password: "another-fake-pw" }, ignoreColumns: REGISTER_IGNORE },
  { name: "註冊 啟用中的白名單 email → isAdmin", method: "POST", path: "/api/auth/register", write: true,
    body: { username: "g3_future_admin", email: "g3.future.admin@example.test", password: "another-fake-pw" }, ignoreColumns: REGISTER_IGNORE },
  { name: "註冊 email 已存在 → 400", method: "POST", path: "/api/auth/register", body: { username: "zzz", email: "g3.login@example.test", password: "x" }, write: true, expectStatus: 400 },
  { name: "註冊 username 已存在 → 400", method: "POST", path: "/api/auth/register", body: { username: "g3_login", email: "g3.other@example.test", password: "x" }, write: true, expectStatus: 400 },
  { name: "註冊 手機重複(UNIQUE)→ 500 註冊失敗", knownDiff: { id: "KD-20", reason: "P-22:唯一值重複 → 409(舊:一律 500;utils/httpStatus.ts dbErrorStatus)" }, method: "POST", path: "/api/auth/register", body: { username: "g3_dup_phone", email: "g3.dup@example.test", password: "x", phoneNumber: "0911300001" }, write: true, expectStatus: 500 },
  { name: "註冊 缺欄位 → 400", method: "POST", path: "/api/auth/register", body: { email: "g3.x@example.test", password: "x" }, write: true, expectStatus: 400 },

  // ---- OAuth exchange ----
  { name: "exchange 成功", method: "POST", path: "/api/auth/oauth-exchange", body: { code: xcode(3001) } },
  { name: "exchange 成功(管理員)", method: "POST", path: "/api/auth/oauth-exchange", body: { code: xcode(2) } },
  { name: "exchange 成功(社群帳號,無密碼)", method: "POST", path: "/api/auth/oauth-exchange", body: { code: xcode(3005) } },
  { name: "exchange 使用者停用 → 401", method: "POST", path: "/api/auth/oauth-exchange", body: { code: xcode(3003) }, expectStatus: 401 },
  { name: "exchange 使用者已刪除 → 401", method: "POST", path: "/api/auth/oauth-exchange", body: { code: xcode(3004) }, expectStatus: 401 },
  { name: "exchange 使用者不存在 → 401", method: "POST", path: "/api/auth/oauth-exchange", body: { code: xcode(99999) }, expectStatus: 401 },
  { name: "exchange sub 不是整數 → 401", method: "POST", path: "/api/auth/oauth-exchange", body: { code: xcode("abc") }, expectStatus: 401 },
  { name: "exchange 過期 → 401", method: "POST", path: "/api/auth/oauth-exchange", body: { code: xcode(3001, { expiresIn: -5 }) }, expectStatus: 401 },
  { name: "exchange 用途不對 → 401", method: "POST", path: "/api/auth/oauth-exchange", body: { code: xcode(3001, { expiresIn: "10m" }, "login") }, expectStatus: 401 },
  { name: "exchange 簽章不對 → 401", method: "POST", path: "/api/auth/oauth-exchange", body: { code: xcode(3001, { expiresIn: "10m" }, "ox", "wrong-secret-0123456789") }, expectStatus: 401 },
  { name: "exchange 缺 code → 400", method: "POST", path: "/api/auth/oauth-exchange", body: {}, expectStatus: 400 },

  // ---- 社群帳號 ----
  { name: "社群帳號列表", as: "member", method: "GET", path: "/api/auth/social-accounts" },
  { name: "社群帳號列表 兩個", method: "GET", path: "/api/auth/social-accounts", headers: bearer(3006, "g3.two@example.test") },
  { name: "社群帳號列表 沒有", as: "empty", method: "GET", path: "/api/auth/social-accounts" },
  { name: "社群帳號列表 未登入 → 401", method: "GET", path: "/api/auth/social-accounts", expectStatus: 401 },
  { name: "解綁 有密碼 → 成功", as: "member", method: "DELETE", path: "/api/auth/social-accounts/google", write: true },
  { name: "解綁 無密碼但還有另一個 → 成功", method: "DELETE", path: "/api/auth/social-accounts/line", headers: bearer(3006, "g3.two@example.test"), write: true },
  { name: "解綁 唯一登入方式 → 400", method: "DELETE", path: "/api/auth/social-accounts/google", headers: bearer(3005, "g3.social@example.test"), write: true, expectStatus: 400 },
  { name: "解綁 沒綁過(有密碼,0 列仍成功)", as: "empty", method: "DELETE", path: "/api/auth/social-accounts/line", write: true },
  { name: "解綁 不支援的提供者 → 400", as: "member", method: "DELETE", path: "/api/auth/social-accounts/facebook", write: true, expectStatus: 400 },
  { name: "解綁 使用者不存在 → 400", method: "DELETE", path: "/api/auth/social-accounts/google", headers: bearer(99999, "nobody@example.test"), write: true, expectStatus: 400 },

  // ---- 個人資料 ----
  { name: "更新個人資料 全部", as: "member", method: "PUT", path: "/api/auth/profile", body: { displayName: "Amy 新名", avatarUrl: "https://cdn.example.test/a.webp", phoneNumber: "0911300777" }, write: true },
  { name: "更新個人資料 只改名", as: "empty", method: "PUT", path: "/api/auth/profile", body: { displayName: "Bob" }, write: true },
  { name: "更新個人資料 設 null", as: "member", method: "PUT", path: "/api/auth/profile", body: { avatarUrl: null, phoneNumber: null }, write: true },
  { name: "更新個人資料 空本體 → 500 更新失敗", as: "member", method: "PUT", path: "/api/auth/profile", body: {}, write: true, expectStatus: 500 },
  { name: "更新個人資料 手機重複 → 500 更新失敗", as: "member", method: "PUT", path: "/api/auth/profile", body: { phoneNumber: "0911000001" }, write: true, expectStatus: 500 },
  { name: "更新個人資料 使用者不存在 → 500", method: "PUT", path: "/api/auth/profile", body: { displayName: "x" }, headers: bearer(99999, "nobody@example.test"), write: true, expectStatus: 500 },
]);
