/**
 * utils/oauth.ts 的對照測試(G3)。
 *
 * 為什麼另寫:Google / LINE 的 callback / bind 要先打外部 API(換 token、取 profile),對照環境擋掉所有對外連線,
 * runner 的 HTTP 案例只能走到「對外失敗」那一步,打不到資料存取層。這裡改成**直接呼叫 utils/oauth.ts 匯出的函式**
 * (profile 由案例給 = 假的提供者回傳),同一個情境分別跑:
 *   OLD = 基準版 dev/.baseline/backend/utils/oauth.ts → supabase-js → 閘道 → PostgREST → oracle
 *   NEW = 工作目錄 backend/utils/oauth.ts            → db → cand
 * 比對:回傳值 / 重導向網址(exchange code 解成 {sub, p} 再比)/ 設定的 cookie 名稱 + 整庫差異(每個情境前兩邊都 _dev.reset())。
 * 正規化規則與 runner 相同(lib/compare.ts)。報表只印差異位置;token 類欄位(access_token / refresh_token / id_token、JWT)一律遮蔽。
 *
 *   cd backend && node --import tsx __contract__/tools/oauth-compare.ts
 * 結束碼:有任何差異 → 1。
 */
import jwt from "jsonwebtoken";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { devEnv, REPO_DIR } from "../lib/devenv.js";
import { Gateway } from "../lib/gateway.js";
import { ensureBaseline, BASELINE_DIR } from "../lib/apps.js";
import { sides } from "../lib/dbstate.js";
import { newCtx, normalize, deepDiff, setFreshSince, compareRowSets, type Diff } from "../lib/compare.js";
import { OLD_MEDIA_BASE, NEW_MEDIA_BASE } from "../lib/media.js";

const env = devEnv();
const PORT_BASE = Number(env.CONTRACT_PORT_BASE || 55432);
const GW_PORT = PORT_BASE + 39; // runner 用 +9/+10/+19/+20,這裡錯開
const FRONTEND = "http://127.0.0.1:5173";

// 兩個模組都在 import 時讀環境變數 → 先設好再動態 import
Object.assign(process.env, {
  NODE_ENV: "test",
  JWT_SECRET: env.APP_JWT_SECRET,
  SUPABASE_URL: `http://127.0.0.1:${GW_PORT}`,
  SUPABASE_ANON_KEY: env.ANON_KEY,
  SUPABASE_SERVICE_KEY: env.SERVICE_KEY,
  DATABASE_URL: env.CAND_URL,
  DB_APPLICATION_NAME: "oauth-compare-new",
  TZ: "Asia/Taipei",
});

type OAuthModule = typeof import("../../utils/oauth.js");

const SECRET_KEYS = /(^|\.)(access_token|refresh_token|id_token|accessToken|refreshToken|idToken)\b/;
const mask = (path: string, v: unknown) => (SECRET_KEYS.test(path) ? "<遮蔽>" : JSON.stringify(v)?.slice(0, 160));

/** 假的 Express Response:記錄 redirect / cookie / status / json */
function fakeRes() {
  const rec: { redirect?: string; cookies: string[]; status?: number; json?: unknown } = { cookies: [] };
  const res = {
    redirect(url: string) { rec.redirect = url; return res; },
    cookie(name: string) { rec.cookies.push(name); return res; },
    clearCookie(name: string) { rec.cookies.push(`clear:${name}`); return res; },
    status(c: number) { rec.status = c; return res; },
    json(b: unknown) { rec.json = b; return res; },
  };
  return { res: res as never, rec };
}

/** 重導向網址裡的 exchange code(JWT)→ 解開比 sub / p(簽章時間不比) */
function describeRedirect(url: string | undefined): unknown {
  if (!url) return url;
  return url.replace(/auth_code=([^&]+)/, (_m, code: string) => {
    const d = jwt.verify(code, env.APP_JWT_SECRET) as { sub: unknown; p: unknown };
    return `auth_code=<exchange sub=${JSON.stringify(d.sub)} p=${JSON.stringify(d.p)}>`;
  });
}

interface Scenario {
  name: string;
  run: (m: OAuthModule) => Promise<unknown>;
}

const google = (o: Record<string, unknown>) => ({
  provider: "google" as const,
  accessToken: "fake-google-access-token",
  refreshToken: "fake-google-refresh-token",
  idToken: "fake-google-id-token",
  tokenExpiresAt: "2026-12-01T00:00:00.000Z",
  ...o,
});
const line = (o: Record<string, unknown>) => ({ provider: "line" as const, accessToken: "fake-line-access-token", ...o });
const login = (profile: Record<string, unknown>) => async (m: OAuthModule) => {
  const { res, rec } = fakeRes();
  await m.handleSocialLogin(res, profile as never, FRONTEND);
  return { ...rec, redirect: describeRedirect(rec.redirect) };
};

const SCENARIOS: Scenario[] = [
  // ---- checkIsAdmin(白名單)----
  { name: "checkIsAdmin 啟用中的白名單", run: (m) => m.checkIsAdmin("coach.aaron@example.test") },
  { name: "checkIsAdmin 停用的白名單", run: (m) => m.checkIsAdmin("former.admin@example.test") },
  { name: "checkIsAdmin 不在白名單", run: (m) => m.checkIsAdmin("amy.member@example.test") },
  { name: "checkIsAdmin email 是 null", run: (m) => m.checkIsAdmin(null as never) },
  // ---- findUserBySocialAccount ----
  { name: "findUserBySocialAccount google 已綁定", run: (m) => m.findUserBySocialAccount("google", "google-sub-fake-5") },
  { name: "findUserBySocialAccount line 已綁定", run: (m) => m.findUserBySocialAccount("line", "U0000006") },
  { name: "findUserBySocialAccount 綁到停用帳號 → null", run: (m) => m.findUserBySocialAccount("google", "g3-google-sub-inactive") },
  { name: "findUserBySocialAccount 沒綁 → null", run: (m) => m.findUserBySocialAccount("google", "nope") },
  { name: "findUserBySocialAccount provider 不對 → null", run: (m) => m.findUserBySocialAccount("line", "google-sub-fake-5") },
  // ---- findUserByEmail ----
  { name: "findUserByEmail 一般", run: (m) => m.findUserByEmail("g3.login@example.test") },
  { name: "findUserByEmail 停用 → null", run: (m) => m.findUserByEmail("g3.inactive@example.test") },
  { name: "findUserByEmail 已刪除 → null", run: (m) => m.findUserByEmail("g3.deleted@example.test") },
  { name: "findUserByEmail 不存在 → null", run: (m) => m.findUserByEmail("nobody@example.test") },
  // ---- createUserFromSocial ----
  { name: "createUserFromSocial google(email 已驗證)", run: (m) => m.createUserFromSocial(google({ providerUserId: "g3-new-g", email: "g3.newg@example.test", displayName: "新 Google", avatarUrl: "https://lh3.example.test/a", googleEmailVerified: true })) },
  { name: "createUserFromSocial google(未驗證)", run: (m) => m.createUserFromSocial(google({ providerUserId: "g3-new-g2", email: "g3.newg2@example.test", googleEmailVerified: false })) },
  { name: "createUserFromSocial line 沒有 email", run: (m) => m.createUserFromSocial(line({ providerUserId: "Ug3new", displayName: "LINE 新人" })) },
  { name: "createUserFromSocial username 撞名 → null", run: (m) => m.createUserFromSocial(google({ providerUserId: "g3-dup", email: "g3.dupname@example.test", displayName: "g3_login" })) },
  { name: "createUserFromSocial email 撞 → null", run: (m) => m.createUserFromSocial(google({ providerUserId: "g3-dup2", email: "g3.login@example.test", displayName: "另一個人" })) },
  // ---- upsertSocialAccount ----
  { name: "upsertSocialAccount 新增(google 全欄位)", run: (m) => m.upsertSocialAccount(4, google({ providerUserId: "g3-sub-bob", email: "bob@example.test", displayName: "Bob G", avatarUrl: "https://lh3.example.test/b", googleGivenName: "Bob", googleFamilyName: "B", googleLocale: "zh-TW", googleEmailVerified: true, googleHd: "example.test", rawProfile: { sub: "g3-sub-bob", nested: { a: [1, 2] } } })) },
  { name: "upsertSocialAccount 新增(line)", run: (m) => m.upsertSocialAccount(4, line({ providerUserId: "Ug3bob", displayName: "Bob L", lineStatusMessage: "嗨", linePictureUrl: "https://profile.line-scdn.example.test/b" })) },
  { name: "upsertSocialAccount 更新既有(user 5 google)", run: (m) => m.upsertSocialAccount(5, google({ providerUserId: "google-sub-fake-5", email: "hua.new@example.test", displayName: "華 新名", googleEmailVerified: false })) },
  { name: "upsertSocialAccount 撞到別人的 provider_user_id → 吞掉錯誤", run: (m) => m.upsertSocialAccount(4, google({ providerUserId: "google-sub-fake-5" })) },
  { name: "upsertSocialAccount 使用者不存在(FK)→ 吞掉錯誤", run: (m) => m.upsertSocialAccount(99999, google({ providerUserId: "g3-ghost" })) },
  // ---- updateAuthProvider ----
  { name: "updateAuthProvider 有密碼 + 1 個社群 → multiple", run: (m) => m.updateAuthProvider(3, "google") },
  { name: "updateAuthProvider 無密碼 + 1 個社群 → google", run: (m) => m.updateAuthProvider(3005, "google") },
  { name: "updateAuthProvider 2 個社群 → multiple", run: (m) => m.updateAuthProvider(3006, "line") },
  { name: "updateAuthProvider 有密碼 + 0 個社群 → 原 provider", run: (m) => m.updateAuthProvider(4, "line") },
  { name: "updateAuthProvider 使用者不存在", run: (m) => m.updateAuthProvider(99999, "google") },
  // ---- handleSocialLogin(完整流程)----
  { name: "社群登入 已綁定(google)→ 更新社群資料 + last_login", run: login(google({ providerUserId: "google-sub-fake-5", email: "hua.chen@example.test", displayName: "陳小華", googleEmailVerified: true })) },
  { name: "社群登入 已綁定(line,沒有 email)", run: login(line({ providerUserId: "U0000006", displayName: "LINE 6" })) },
  { name: "社群登入 同 email + google 已驗證 → 自動綁定", run: login(google({ providerUserId: "g3-autobind", email: "g3.login@example.test", displayName: "G3", googleEmailVerified: true })) },
  { name: "社群登入 同 email + google 未驗證 → email_not_verified", run: login(google({ providerUserId: "g3-unverified", email: "g3.login@example.test", googleEmailVerified: false })) },
  { name: "社群登入 同 email + LINE → email_not_verified", run: login(line({ providerUserId: "Ug3same", email: "g3.login@example.test" })) },
  { name: "社群登入 新 email → 建立使用者 + 綁定", run: login(google({ providerUserId: "g3-brand-new", email: "g3.brandnew@example.test", displayName: "全新", googleEmailVerified: true })) },
  { name: "社群登入 LINE 沒有 email → 建立 line_xxx@oauth.local", run: login(line({ providerUserId: "Ug3noemail", displayName: "沒信箱" })) },
  { name: "社群登入 建立失敗(username 撞名)→ create_failed", run: login(google({ providerUserId: "g3-dupname", email: "g3.dupname2@example.test", displayName: "g3_login" })) },
  { name: "社群登入 綁到停用帳號 + 同 email → 建立失敗", run: login(google({ providerUserId: "g3-google-sub-inactive", email: "g3.inactive@example.test", displayName: "停用的人", googleEmailVerified: true })) },
  { name: "社群登入 已刪除帳號的 email → 建立失敗(email UNIQUE)", run: login(google({ providerUserId: "g3-del", email: "g3.deleted@example.test", displayName: "g3_deleted_again", googleEmailVerified: true })) },
  // ---- 純 JWT(不碰 DB,確認沒動到)----
  { name: "exchange code 產生 → 驗證", run: async (m) => m.verifyExchangeToken(m.generateExchangeCode(3001)) },
  { name: "exchange code 簽章不對 → null", run: async (m) => m.verifyExchangeToken(jwt.sign({ sub: 1, p: "ox" }, "wrong-secret-0123456789")) },
  { name: "exchange code 用途不對 → null", run: async (m) => m.verifyExchangeToken(jwt.sign({ sub: 1, p: "login" }, env.APP_JWT_SECRET)) },
  { name: "exchange code 過期 → null", run: async (m) => m.verifyExchangeToken(jwt.sign({ sub: 1, p: "ox" }, env.APP_JWT_SECRET, { expiresIn: -5 })) },
];

async function main() {
  ensureBaseline();
  const gw = new Gateway("old", env.PGRST_URL, GW_PORT);
  await gw.start();
  const db = sides();
  // 安靜:兩邊模組的 logger 會印 email 等(全是假資料),這裡不輸出,避免報表混雜;錯誤由比對結果呈現
  const quiet = <T>(fn: () => Promise<T>) => async (): Promise<T> => {
    const saved = { log: console.log, info: console.info, warn: console.warn, error: console.error };
    console.log = console.info = console.warn = console.error = () => undefined;
    try { return await fn(); } finally { Object.assign(console, saved); }
  };
  let fails = 0;
  try {
    const OLD: OAuthModule = await import(pathToFileURL(join(BASELINE_DIR, "backend", "utils", "oauth.ts")).href);
    const NEW: OAuthModule = await import(pathToFileURL(join(REPO_DIR, "backend", "utils", "oauth.ts")).href);
    const runStart = Date.now();
    setFreshSince(runStart);
    await Promise.all([db.oracle.reset(), db.cand.reset()]);
    const [fpO0, fpC0] = await Promise.all([db.oracle.fingerprint(), db.cand.fingerprint()]);
    const knownUuids = await db.oracle.uuidsInFixtures();
    const changed = (a: Record<string, string>, b: Record<string, string>) => Object.keys(b).filter((t) => a[t] !== b[t]).sort();
    // W6:cand 的自家檔案網址已改寫成新網址 → 指紋不同的表以各自前綴正規化逐列比(同 run.ts)
    for (const t of changed(fpO0, fpC0)) {
      const [dO, dN] = await Promise.all([db.oracle.dump(t), db.cand.dump(t)]);
      if (compareRowSets(dO, dN, newCtx(runStart, new Set(), [OLD_MEDIA_BASE]), newCtx(runStart, new Set(), [NEW_MEDIA_BASE]), t).length)
        throw new Error(`oracle 與 cand 起始資料不同(${t})——重跑 dev/scripts/up.sh`);
    }

    for (const s of SCENARIOS) {
      await Promise.all([db.oracle.reset(), db.cand.reset()]);
      const outO = await quiet(() => s.run(OLD))().catch((e) => ({ threw: String((e as Error)?.message ?? e) }));
      const outN = await quiet(() => s.run(NEW))().catch((e) => ({ threw: String((e as Error)?.message ?? e) }));
      const [fo, fn] = await Promise.all([db.oracle.fingerprint(), db.cand.fingerprint()]);
      const chO = changed(fpO0, fo), chN = changed(fpC0, fn);
      const ctxO = newCtx(runStart, knownUuids), ctxN = newCtx(runStart, knownUuids);
      const diffs: Diff[] = deepDiff(normalize(outO, ctxO), normalize(outN, ctxN), "$回傳");
      if (chO.join() !== chN.join()) diffs.push({ path: "寫入的表", old: chO, new: chN });
      for (const t of new Set([...chO, ...chN])) {
        const [dO, dN] = await Promise.all([db.oracle.dump(t), db.cand.dump(t)]);
        diffs.push(...compareRowSets(dO, dN, ctxO, ctxN, `資料庫.${t}`)); // 與列順序無關(同 runner)
      }
      const tag = chO.length ? `  寫入:${chO.join(", ")}` : "";
      if (diffs.length) {
        fails++;
        console.log(`✗ ${s.name}${tag}`);
        for (const d of diffs.slice(0, 8)) console.log(`    ${d.path}: OLD=${mask(d.path, d.old)}  NEW=${mask(d.path, d.new)}${d.note ? `  (${d.note})` : ""}`);
      } else {
        console.log(`✓ ${s.name}${tag}`);
      }
    }
    console.log(`\nutils/oauth.ts 對照:${SCENARIOS.length - fails}/${SCENARIOS.length} 通過、失敗 ${fails}`);
  } finally {
    await gw.stop();
    await db.oracle.end(); await db.cand.end();
    const { db: appDb } = await import("../../db/index.js");
    await appDb.close();
  }
  if (fails) process.exitCode = 1;
  // supabase-js / pg 可能留著 keep-alive 連線
  setTimeout(() => process.exit(process.exitCode ?? 0), 200).unref();
}

main().catch((e) => { console.error(e); process.exit(2); });
