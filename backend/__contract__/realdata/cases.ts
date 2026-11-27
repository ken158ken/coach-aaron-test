/**
 * 真資料唯讀對照(plans/66 W9;migration/realdata-contract.sh 呼叫 `npm run contract -- --real --readonly --redact`)
 *
 * 這支**不含任何真實資料**:執行時才從對照庫(cand,= 真資料 dump 載入的拋棄式庫)查出
 *   1. 身分:真實存在的使用者 id(教練 / 管理員 / 一般會員 / 沒資料的會員)→ 用對照環境的測試密鑰簽 token
 *   2. 唯讀案例:每個 GET 端點用真實的 id / slug 填路徑參數,列表端點加大分頁(跨 1000 列上限)
 * 身分內容(email 等)只放在 token 裡、只寫進 CONTRACT_OUT_DIR(~/aaron-coach-migration/ 底下)的檔案,不印出。
 * 產生的案例沿用既有案例檔對同一端點宣告的 unordered / ignore(理由在原案例);刻意差異只在該端點的既有案例只出現過一種 KD 時沿用。
 */
import pg from "pg";
import { devEnv } from "../lib/devenv.js";
import { type CaseFile, type ContractCase, type Identity, type IdentityPayload } from "../lib/define.js";
import { listEndpoints, matchEndpoint } from "../lib/endpoints.js";

/** 與參數無關、整個端點都成立的刻意差異(docs/SQL-改寫規範.md §9) */
const ENDPOINT_LEVEL_KD = new Set(["KD-01", "KD-04", "KD-05", "KD-08"]);

/** 取決於資料形狀的刻意差異:真資料觸發時(例如 0 筆訂單 → 假資料「有下一頁」的案例變成超過最後一頁;文章 created_at 大量平手),
 *  同端點既有案例宣告過 → 真資料模式下沿用到同端點所有沒宣告 KD 的案例(applyDataShapeKd;報表照樣列在「刻意差異」) */
const DATA_SHAPE_KD = new Set(["KD-03", "KD-23"]);
/** routes/adminExport.ts 各模組的排序:表、ORDER BY 第一欄(主鍵 tie-breaker 之前) */
const EXPORT_ORDER: Record<string, [string, string]> = {
  users: ["users", "created_at"], courses: ["courses", "created_at"], articles: ["articles", "created_at"], videos: ["videos", "sort_order"],
  lessons: ["lesson_videos", "created_at"], bookings: ["bookings", "start_at"], chat_all: ["chat_messages", "created_at"],
  marquee: ["marquee_items", "sort_order"], podcast: ["podcast_episodes", "sort_order"], notifications: ["notifications", "created_at"],
  site_content: ["site_content", "content_key"], whitelist: ["admin_whitelist", "created_at"], landing_pages: ["lp_projects", "created_at"],
};

/** realDataCases 算出的「排序欄有平手」的匯出模組(applyDataShapeKd 也套到既有 adminExport 案例) */
const TIED_EXPORT = new Set<string>();
const kd23 = (ms: string[]) => ({ id: "KD-23", reason: `(真資料形狀)${ms.join("、")} 的排序欄在真資料有平手:NEW 補主鍵 tie-breaker、OLD 依實體列序;內容相同只差平手列的順序` });

export function applyDataShapeKd(all: CaseFile[]): number {
  const eps = listEndpoints();
  const kds = new Map<string, Map<string, string>>();
  const keyOf = (c: ContractCase) => { const e = matchEndpoint(eps, c.method, c.path); return e ? `${e.method} ${e.path}` : null; };
  for (const cf of all) for (const c of cf.cases) {
    if (cf.file === "realdata") continue; // 來源只認既有案例檔(假資料上宣告過的),不從依真資料產生的案例再擴散
    const k = keyOf(c); if (!k || !c.knownDiff || !DATA_SHAPE_KD.has(c.knownDiff.id)) continue;
    const m = kds.get(k) ?? new Map(); m.set(c.knownDiff.id, c.knownDiff.reason); kds.set(k, m);
  }
  let n = 0;
  for (const cf of all) for (const c of cf.cases) {
    if (c.knownDiff || c.method !== "GET" || c.expectStatus) continue;
    const ex = /^\/api\/admin\/export\/([a-z_]+)(\?|$)/.exec(c.path);
    if (ex && (ex[1] === "full" ? TIED_EXPORT.size > 0 : TIED_EXPORT.has(ex[1]))) {
      c.knownDiff = kd23(ex[1] === "full" ? [...TIED_EXPORT] : [ex[1]]); n++; continue;
    }
    if (ex) continue; // 匯出只依「該模組在真資料有沒有平手」判斷,不從同端點其他模組沿用
    const m = keyOf(c) ? kds.get(keyOf(c)!) : undefined; if (!m) continue;
    const ids = [...m.keys()].sort();
    c.knownDiff = { id: ids.join("+"), reason: `(真資料形狀;沿用同端點既有案例的 ${ids.join(" / ")})${[...m.values()].join(";")}` };
    n++;
  }
  return n;
}

/** GET 但會寫入 / 打外部 / 只是轉址的端點:真資料唯讀對照不跑 */
export const READONLY_SKIP: Array<{ re: RegExp; reason: string }> = [
  { re: /^\/api\/cron\//, reason: "排程端點會刪資料 / 寫入" },
  { re: /^\/api\/auth\/(google|line)(\/callback)?(\?|$)/, reason: "OAuth 轉址 / callback(會寫入或打外部)" },
  { re: /^\/api\/coach\/google\/(connect|callback|events)/, reason: "Google 日曆 OAuth / 外部 API" },
];

export function skipReason(path: string): string | null {
  for (const s of READONLY_SKIP) if (s.re.test(path)) return s.reason;
  return null;
}

async function q<T = Record<string, unknown>>(pool: pg.Pool, sql: string, params: unknown[] = []): Promise<T[]> {
  return (await pool.query(sql, params)).rows as T[];
}

/** 從真資料挑身分。只回 payload(進 token),呼叫端不得印出 */
export async function realIdentities(pool: pg.Pool): Promise<{ map: Partial<Record<Identity, IdentityPayload | null>>; summary: Record<string, string> }> {
  const users = await q<{ user_id: number; username: string; email: string; display_name: string | null; is_admin: boolean; is_coach: boolean; score: number }>(pool, `
    WITH adm AS (SELECT lower(email) AS e FROM admin_whitelist WHERE is_active AND email IS NOT NULL)
    SELECT u.user_id, u.username, u.email, u.display_name,
           lower(u.email) IN (SELECT e FROM adm) AS is_admin,
           EXISTS (SELECT 1 FROM coach_profile c WHERE c.user_id = u.user_id) AS is_coach,
           (SELECT count(*) FROM bookings b WHERE b.user_id = u.user_id)
         + (SELECT count(*) FROM user_courses x WHERE x.user_id = u.user_id)
         + (SELECT count(*) FROM notebooks n WHERE n.client_user_id = u.user_id)
         + (SELECT count(*) FROM feedback_threads f WHERE f.user_id = u.user_id)
         + (SELECT count(*) FROM user_social_accounts s WHERE s.user_id = u.user_id)
         + (SELECT count(*) FROM user_course_price_visibility p WHERE p.user_id = u.user_id) AS score
      FROM users u WHERE u.deleted_at IS NULL
     ORDER BY u.user_id`);
  const payload = (u: (typeof users)[number] | undefined): IdentityPayload | null =>
    u ? { userId: u.user_id, username: u.username, email: u.email, displayName: u.display_name, isAdmin: u.is_admin } : null;
  const coach = users.find((u) => u.is_coach) ?? users.find((u) => u.is_admin);
  const admin = users.find((u) => u.is_admin && u.user_id !== coach?.user_id) ?? coach;
  const members = users.filter((u) => !u.is_admin && !u.is_coach).sort((a, b) => Number(b.score) - Number(a.score) || a.user_id - b.user_id);
  const map: Partial<Record<Identity, IdentityPayload | null>> = {
    guest: null,
    coach: payload(coach),
    admin: payload(admin),
    member: payload(members[0]),
    member2: payload(members[1] ?? members[0]),
    empty: payload(members[members.length - 1] ?? members[0]),
  };
  // 摘要只給 id 與角色(不含個資)
  const summary: Record<string, string> = {};
  for (const [k, v] of Object.entries(map)) summary[k] = v ? `user_id=${v.userId}${v.isAdmin ? "(admin)" : ""}` : "guest";
  summary.users = `${users.length} 位(admin ${users.filter((u) => u.is_admin).length}、教練 ${users.filter((u) => u.is_coach).length}、一般 ${members.length})`;
  return { map, summary };
}

/** 依真資料產生唯讀案例 */
export async function realDataCases(pool: pg.Pool, existing: CaseFile[], coachUserId: number | null, memberUserId: number | null): Promise<CaseFile> {
  const ids = async (sql: string, params: unknown[] = []) => (await q<{ v: string }>(pool, sql, params)).map((r) => String(r.v)).filter((v) => v !== "");
  const enc = encodeURIComponent;
  const cases: ContractCase[] = [];
  const add = (c: ContractCase) => cases.push(c);
  const each = async (sql: string, fn: (v: string) => ContractCase | ContractCase[], params: unknown[] = []) => {
    for (const v of await ids(sql, params)) { const r = fn(v); for (const c of Array.isArray(r) ? r : [r]) add(c); }
  };

  // ---- 訪客:公開內容
  for (const p of ["/api/courses", "/api/videos", "/api/lessons", "/api/articles", "/api/articles?limit=100", "/api/articles?page=2&limit=10",
    "/api/content", "/api/content/popup/active", "/api/slides/testimonials", "/api/slides/testimonials/config", "/api/slides/gallery",
    "/api/slides/gallery/config", "/api/marquee", "/api/podcast", "/api/landing/templates", "/api/landing/templates?limit=1000",
    "/api/landing/templates?page=2&limit=100", "/api/landing/projects/published", "/api/coach/profile", "/api/coach/availability",
    "/api/auth/providers", "/api/notifications/push/public-key", "/api/presence"]) {
    add({ name: `訪客 ${p}`, method: "GET", path: p });
  }
  await each(`SELECT course_id::text AS v FROM courses UNION ALL SELECT course_slug FROM courses WHERE course_slug IS NOT NULL ORDER BY 1`,
    (v) => ({ name: `課程詳情 ${v.length > 12 ? "slug" : "id"}#${cases.length}`, method: "GET", path: `/api/courses/${enc(v)}` }));
  await each(`SELECT course_id::text AS v FROM courses ORDER BY course_id`,
    (v) => ({ name: `課程評論 #${v}`, method: "GET", path: `/api/courses/${v}/reviews` }));
  await each(`SELECT id::text AS v FROM lesson_videos ORDER BY id`, (v) => ({ name: `教學影片 #${v}`, method: "GET", path: `/api/lessons/${v}` }));
  await each(`SELECT article_id::text AS v FROM articles UNION ALL SELECT article_slug FROM articles WHERE article_slug IS NOT NULL ORDER BY 1`,
    (v) => ({ name: `文章詳情 #${cases.length}`, method: "GET", path: `/api/articles/${enc(v)}` }));
  await each(`SELECT article_id::text AS v FROM articles ORDER BY article_id`, (v) => [
    { name: `文章評分 #${v}`, method: "GET", path: `/api/articles/${v}/ratings` },
    { name: `文章留言 #${v}`, method: "GET", path: `/api/articles/${v}/comments` },
  ]);
  await each(`SELECT id::text AS v FROM lp_templates ORDER BY id`, (v) => [
    { name: `模板詳情 #${v}`, method: "GET", path: `/api/landing/templates/${v}` },
    { name: `模板詳情含選項 #${v}`, method: "GET", path: `/api/landing/templates/${v}?include_options=1` },
    { name: `模板樣式 #${v}`, method: "GET", path: `/api/landing/templates/${v}/variants` },
  ]);
  await each(`SELECT DISTINCT v FROM (SELECT custom_slug AS v FROM lp_projects UNION ALL SELECT project_code FROM lp_projects) s WHERE v IS NOT NULL ORDER BY 1`,
    (v) => ({ name: `銷售頁 slug #${cases.length}`, method: "GET", path: `/api/landing/projects/slug/${enc(v)}` }));
  // 站內搜尋:關鍵字取真實課程 / 文章標題的前兩個字(只當請求參數,不輸出)
  await each(`SELECT DISTINCT left(t, 2) AS v FROM (SELECT course_title AS t FROM courses UNION ALL SELECT article_title FROM articles) s WHERE length(t) >= 2 ORDER BY 1 LIMIT 5`,
    (v) => ({ name: `站內搜尋 #${cases.length}`, method: "GET", path: `/api/search?q=${enc(v)}` }));
  await each(`SELECT DISTINCT left(t, 2) AS v FROM (SELECT course_title AS t FROM courses UNION ALL SELECT article_title FROM articles) s WHERE length(t) >= 2 ORDER BY 1 LIMIT 2`,
    (v) => ({ name: `站內搜尋 type #${cases.length}`, method: "GET", path: `/api/search?q=${enc(v)}&type=articles` }));

  // ---- 會員(真實一般會員)
  for (const who of ["member", "member2", "empty"] as const) {
    for (const p of ["/api/auth/me", "/api/auth/social-accounts", "/api/user/courses", "/api/user/profile", "/api/bookings/mine",
      "/api/notes/notebooks", "/api/chat/conversations", "/api/chat/admins", "/api/notifications", "/api/notifications/unread-count",
      "/api/notifications/push/status", "/api/whispers", "/api/export/my-chats", "/api/presence"]) {
      add({ name: `${who} ${p}`, as: who, method: "GET", path: p });
    }
  }
  await each(`SELECT course_id::text AS v FROM courses ORDER BY course_id`,
    (v) => ({ name: `會員課程權限 #${v}`, as: "member", method: "GET", path: `/api/user/courses/${v}/access` }));
  for (const who of ["member", "coach"] as const) {
    await each(`SELECT id::text AS v FROM notebooks ORDER BY id`, (v) => ({ name: `${who} 筆記本樹 #${v}`, as: who, method: "GET", path: `/api/notes/notebooks/${v}/tree` }));
    await each(`SELECT id::text AS v FROM note_pages ORDER BY id`, (v) => ({ name: `${who} 筆記頁 #${v}`, as: who, method: "GET", path: `/api/notes/pages/${v}` }));
    await each(`SELECT id::text AS v FROM chat_conversations ORDER BY id`, (v) => [
      { name: `${who} 對話 ${v.slice(0, 8)}`, as: who, method: "GET", path: `/api/chat/conversations/${v}` },
      { name: `${who} 對話訊息 ${v.slice(0, 8)}`, as: who, method: "GET", path: `/api/chat/conversations/${v}/messages` },
      { name: `${who} 匯出對話 ${v.slice(0, 8)}`, as: who, method: "GET", path: `/api/export/chat/${v}` },
    ]);
  }

  // ---- 教練 / 管理員
  for (const who of ["coach", "admin"] as const) {
    for (const p of ["/api/auth/me", "/api/admin/users", "/api/admin/users?limit=1000", "/api/admin/whitelist", "/api/admin/orders",
      "/api/admin/stats", "/api/admin/traffic/summary", "/api/admin/traffic/summary?days=30", "/api/admin/traffic/summary?days=365",
      "/api/admin/export/modules", "/api/courses/admin/all", "/api/videos/admin/all", "/api/lessons/admin/all", "/api/articles/admin/all",
      "/api/articles/admin/all?status=all&limit=100", "/api/content/admin/all", "/api/content/admin/popups", "/api/slides/admin/testimonials",
      "/api/slides/admin/testimonials/config", "/api/slides/admin/gallery", "/api/slides/admin/gallery/config", "/api/marquee/admin",
      "/api/podcast/admin", "/api/landing/projects", "/api/landing/projects?limit=100", "/api/landing/leads", "/api/landing/leads/stats",
      "/api/feedback/admin", "/api/feedback/admin?limit=100", "/api/feedback/admin/stats", "/api/coach/profile/full", "/api/coach/time-off",
      "/api/coach/google/status", "/api/bookings/coach/all", "/api/bookings/coach/pending", "/api/chat/conversations", "/api/chat/admins",
      "/api/chat/users/search?q=a", "/api/chat/users/search?q=%40", "/api/notes/notebooks", "/api/notifications", "/api/whispers"]) {
      add({ name: `${who} ${p}`, as: who, method: "GET", path: p });
    }
  }
  // 匯出:模組的 ORDER BY 欄在真資料有平手 → OLD 的平手順序取決於實體列序 / 計畫,NEW 補了主鍵 tie-breaker(KD-23)
  const tied = TIED_EXPORT; tied.clear();
  for (const [m, [t, col]] of Object.entries(EXPORT_ORDER)) {
    const [{ n }] = await q<{ n: number }>(pool, `SELECT count(*)::int AS n FROM (SELECT 1 FROM ${t} GROUP BY ${col} HAVING count(*) > 1) x`);
    if (n > 0) tied.add(m);
  }
  for (const m of ["users", "courses", "articles", "videos", "lessons", "bookings", "chat_all", "marquee", "podcast", "notifications",
    "site_content", "whitelist", "landing_pages"]) {
    for (const f of ["md", "csv", "html", "txt"]) add({ name: `匯出 ${m}.${f}`, as: "admin", method: "GET", path: `/api/admin/export/${m}?format=${f}`, ...(tied.has(m) ? { knownDiff: kd23([m]) } : {}) });
  }
  for (const f of ["md", "csv", "html", "txt"]) add({ name: `完整匯出 .${f}`, as: "admin", method: "GET", path: `/api/admin/export/full?format=${f}`, ...(tied.size ? { knownDiff: kd23([...tied]) } : {}) });
  await each(`SELECT user_id::text AS v FROM users ORDER BY user_id`, (v) => ({ name: `價格可見性 user#${v}`, as: "admin", method: "GET", path: `/api/admin/price-visibility/${v}` }));
  await each(`SELECT id::text AS v FROM lp_projects ORDER BY id`, (v) => ({ name: `銷售頁(後台) #${v}`, as: "admin", method: "GET", path: `/api/landing/projects/${v}` }));
  await each(`SELECT id::text AS v FROM lp_leads ORDER BY id`, (v) => ({ name: `名單 #${v}`, as: "admin", method: "GET", path: `/api/landing/leads/${v}` }));
  await each(`SELECT id::text AS v FROM feedback_threads ORDER BY id`, (v) => ({ name: `回饋單 ${v.slice(0, 8)}`, as: "admin", method: "GET", path: `/api/feedback/admin/${v}` }));
  await each(`SELECT id::text AS v FROM feedback_images ORDER BY id`, (v) => ({ name: `回饋圖 ${v.slice(0, 8)}`, as: "admin", method: "GET", path: `/api/feedback/images/${v}/file` }));
  // 預約時段:今天起兩週(兩邊同一個請求)
  const today = new Date().toISOString().slice(0, 10);
  const in14 = new Date(Date.now() + 14 * 864e5).toISOString().slice(0, 10);
  add({ name: "預約時段 兩週", method: "GET", path: `/api/bookings/slots?from=${today}&to=${in14}` });
  add({ name: "教練 全部預約 含時間範圍", as: "coach", method: "GET", path: `/api/bookings/coach/all?from=2020-01-01T00:00:00Z&to=2030-01-01T00:00:00Z` });
  void coachUserId; void memberUserId;

  // ---- 沿用既有案例對同端點的 unordered / ignore / knownDiff
  const eps = listEndpoints();
  const byEp = new Map<string, ContractCase[]>();
  for (const cf of existing) for (const c of cf.cases) {
    const e = matchEndpoint(eps, c.method, c.path); if (!e) continue;
    const k = `${e.method} ${e.path}`; byEp.set(k, [...(byEp.get(k) ?? []), c]);
  }
  for (const c of cases) {
    const e = matchEndpoint(eps, c.method, c.path); if (!e) continue;
    const prev = byEp.get(`${e.method} ${e.path}`) ?? [];
    const un = new Map<string, string>(), ig = new Map<string, string>();
    for (const p of prev) { for (const u of p.unordered ?? []) un.set(u.path, u.reason); for (const i of p.ignore ?? []) ig.set(i.path, i.reason); }
    if (un.size) c.unordered = [...un].map(([path, reason]) => ({ path, reason: `(沿用既有案例)${reason}` }));
    if (ig.size) c.ignore = [...ig].map(([path, reason]) => ({ path, reason: `(沿用既有案例)${reason}` }));
    // 刻意差異:該端點的既有案例只出現過「一種」KD(例如 KD-01 search 欄位錯)→ 沿用;報表仍分開列「刻意差異」,不會算通過
    // 只沿用「整個端點都會出現」的 KD(KD-01 search 欄位、KD-04 users.name、KD-05 conversations.name、KD-08 view_count);
    // KD-02 / KD-03 / KD-07 之類取決於參數,不沿用(真資料觸發時會列為失敗,再逐案判讀)
    const kds = [...new Map(prev.filter((p) => p.knownDiff && ENDPOINT_LEVEL_KD.has(p.knownDiff.id)).map((p) => [p.knownDiff!.id, p.knownDiff!])).values()];
    if (kds.length === 1) c.knownDiff = { id: kds[0].id, reason: `(沿用既有案例)${kds[0].reason}` };
  }
  return { file: "realdata", cases: cases.filter((c) => !skipReason(c.path)) };
}

export function candPool(): pg.Pool {
  return new pg.Pool({ connectionString: devEnv().SUPER_CAND_URL, max: 2, options: "-c TimeZone=UTC" });
}
