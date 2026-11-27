/**
 * 正規化 + 深度比對。規則(每條都有理由,改這裡要同步改 docs/SQL-改寫規範.md §8.3):
 *   1. 「執行當下產生的時間」:同一位置的兩個 ISO 時間字串,若都晚於本次執行開始前 1 分鐘、且相差 ≤ 5 秒 → 視為相同。
 *      理由:now() / new Date()(含 now() + 7 天這類預設值)兩邊各自執行,差幾毫秒。
 *      固定資料裡的時間都早於執行開始,仍逐字比對。
 *   2. 新產生的 uuid(不在固定資料裡的)→ "<UUID#n>",n 依第一次出現順序。理由:gen_random_uuid() 兩邊不同。
 *   3. JWT 字串 → "<JWT>"。理由:iat/exp 依簽發時間。
 *   4. 案例的 unordered 路徑 → 依元素的 JSON 字串排序後再比。
 *   5. 案例的 ignore 路徑 → 刪除。
 *   6. 資料庫表的整表比對**與列順序無關**(compareRowSets):dump 的列序依主鍵,主鍵是隨機 uuid 的表新增列的位置不固定;
 *      先依「正規化後的內容」把兩邊的列排序(canonicalSort)再逐列嚴格比對——列的內容、列數、uuid 對應關係照樣全比。
 *      案例的 ignoreColumns(表.欄)→ 該欄在兩邊都刪除後再比(只用在真的隨機 / 依時間的欄,要寫理由)。
 *   7. 檔案儲存(W6,lib/media.ts):
 *      a. 自家檔案公開網址的前綴:每邊只把**自己的**前綴換成 "<MEDIA>/"(OLD = 舊 Supabase 網址、NEW = /media/ 新網址)。
 *         理由:網址形式是刻意改的(plans/66 §A.5);NEW 若寫出舊網址,不會被換掉 → 照樣報差異。
 *      b. 字串裡「這次執行當下」的 13 位毫秒時間戳(Date.now();後面可能黏 4–6 碼亂數,即上傳檔名的 `{ts}{rand}`)
 *         → 新產生的檔案先依內容配對成 "<FILE#n>"(media.ts pairNewFiles),其餘依出現順序 "<TS#n>"。
 *         理由:檔名 / cache-bust 參數含時間戳 + Math.random(),兩邊必然不同;只認「執行開始前 1 分鐘之後」的時間戳。
 *   8. 字串**裡**「執行當下」的 zh-TW 本地時間(`new Date().toLocaleString("zh-TW")`,例「2026/11/27 下午5:28:12」;
 *      匯出檔表頭「匯出時間:…」)→ "<NOW>"。只認台北時間解讀後落在「執行開始前 1 分鐘 ~ 現在 + 5 秒」的;固定資料的時間照樣逐字比。
 *      理由:兩邊各自 new Date(),秒數可能跨秒(11-27 真資料演練實際碰到)。
 *   其餘一律嚴格:值、型別、**物件鍵順序**都要相同(Express res.json 輸出的位元組就由鍵順序決定)。
 */
const ISO_TS = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:?\d\d)?$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const JWT = /^eyJ[\w-]+\.eyJ[\w-]+\.[\w-]+$/;

export interface NormalizeCtx {
  runStart: number;
  knownUuids: Set<string>;
  uuidMap: Map<string, string>;
  /** 規則 7a:這一邊自己的自家檔案網址前綴(→ "<MEDIA>/") */
  mediaPrefixes: string[];
  /** 規則 7b:時間戳記號 → "<FILE#n>" / "<TS#n>" */
  tsMap: Map<string, string>;
  tsSeq: number;
  fileSeq?: number;
}

export function newCtx(runStart: number, knownUuids: Set<string>, mediaPrefixes: string[] = []): NormalizeCtx {
  return { runStart, knownUuids, uuidMap: new Map(), mediaPrefixes, tsMap: new Map(), tsSeq: 0 };
}

/** 規則 7b 的記號:13 位毫秒時間戳 + 可選的 [-_] 與 1–6 碼 base36 亂數(前面不能緊接數字) */
export const GEN_TOKEN_SOURCE = "(?<!\\d)\\d{13}(?:[-_]?[0-9a-z]{1,6})?";
const GEN_TOKEN = new RegExp(GEN_TOKEN_SOURCE, "g");

/** 13 位數字是否為「本次執行當下」的毫秒時間戳(執行開始前 1 分鐘 ~ 現在 + 1 小時) */
export function isFreshMs(digits: string): boolean {
  const t = Number(digits);
  return Number.isFinite(t) && t >= FRESH_SINCE && t <= Math.max(Date.now(), FRESH_SINCE) + 3_600_000;
}

/** 規則 8:zh-TW toLocaleString 的時間(台北時區;apps.ts 兩邊 TZ=Asia/Taipei) */
const ZH_LOCAL_TS = /(\d{4})\/(\d{1,2})\/(\d{1,2})[\s\u202f]?(上午|下午)(\d{1,2}):(\d{2}):(\d{2})/g;
export function freshLocalTimes(v: string): string {
  if (!v.includes("午")) return v;
  return v.replace(ZH_LOCAL_TS, (m, y, mo, d, ap, h, mi, se) => {
    let hh = Number(h) % 12; if (ap === "下午") hh += 12;
    const t = Date.UTC(Number(y), Number(mo) - 1, Number(d), hh, Number(mi), Number(se)) - 8 * 3_600_000;
    return t >= FRESH_SINCE && t <= Date.now() + 5_000 ? "<NOW>" : m;
  });
}

function mediaAndTokens(v: string, ctx: NormalizeCtx, assign: boolean): string {
  let out = freshLocalTimes(v);
  for (const p of ctx.mediaPrefixes ?? []) if (p && out.includes(p)) out = out.split(p).join("<MEDIA>/");
  return out.replace(GEN_TOKEN, (m) => {
    if (!isFreshMs(m.slice(0, 13))) return m;
    const hit = ctx.tsMap.get(m);
    if (hit) return hit;
    if (!assign) return "<TS>";
    const label = `<TS#${++ctx.tsSeq}>`;
    ctx.tsMap.set(m, label);
    return label;
  });
}

function normScalar(v: unknown, ctx: NormalizeCtx): unknown {
  if (typeof v !== "string") return v;
  if (JWT.test(v)) return "<JWT>";
  if (UUID.test(v) && !ctx.knownUuids.has(v.toLowerCase())) {
    const k = v.toLowerCase();
    if (!ctx.uuidMap.has(k)) ctx.uuidMap.set(k, `<UUID#${ctx.uuidMap.size + 1}>`);
    return ctx.uuidMap.get(k);
  }
  // 字串裡夾帶的新 uuid(例如上傳路徑 "conv/<uuid>/x.webp")
  const withUuids = v.replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, (m) => {
    const k = m.toLowerCase();
    if (ctx.knownUuids.has(k)) return m;
    if (!ctx.uuidMap.has(k)) ctx.uuidMap.set(k, `<UUID#${ctx.uuidMap.size + 1}>`);
    return ctx.uuidMap.get(k)!;
  });
  return mediaAndTokens(withUuids, ctx, true);
}

export function normalize(v: unknown, ctx: NormalizeCtx): unknown {
  if (Array.isArray(v)) return v.map((x) => normalize(x, ctx));
  if (v && typeof v === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(v)) out[k] = normalize(x, ctx);
    return out;
  }
  return normScalar(v, ctx);
}

type PathStep = { key: string } | { each: true };
function parsePath(p: string): PathStep[] {
  if (!p.startsWith("$")) throw new Error(`路徑要以 $ 開頭:${p}`);
  const steps: PathStep[] = [];
  const re = /\.([A-Za-z0-9_]+)|\[\*\]/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(p.slice(1)))) steps.push(m[1] !== undefined ? { key: m[1] } : { each: true });
  return steps;
}

/** 對路徑指到的每個值套用 fn(fn 回傳新值;回 undefined = 刪除該鍵) */
function applyAt(root: unknown, path: string, fn: (v: unknown) => unknown): unknown {
  const steps = parsePath(path);
  const walk = (node: unknown, i: number): unknown => {
    if (i === steps.length) return fn(node);
    const s = steps[i];
    if ("each" in s) return Array.isArray(node) ? node.map((x) => walk(x, i + 1)) : node;
    if (node && typeof node === "object" && !Array.isArray(node) && s.key in (node as object)) {
      const obj = node as Record<string, unknown>;
      const nv = walk(obj[s.key], i + 1);
      const out: Record<string, unknown> = {};
      for (const [k, x] of Object.entries(obj)) {
        if (k !== s.key) out[k] = x;
        else if (nv !== undefined || i + 1 < steps.length) out[k] = nv;
      }
      return out;
    }
    return node;
  };
  return walk(root, 0);
}

export function sortUnordered(v: unknown, paths: string[]): unknown {
  let out = v;
  for (const p of paths) {
    out = applyAt(out, p, (arr) => (Array.isArray(arr) ? [...arr].sort((a, b) => (JSON.stringify(a) < JSON.stringify(b) ? -1 : JSON.stringify(a) > JSON.stringify(b) ? 1 : 0)) : arr));
  }
  return out;
}

export function dropIgnored(v: unknown, paths: string[]): unknown {
  let out = v;
  for (const p of paths) out = applyAt(out, p, () => undefined);
  return out;
}

export interface Diff {
  path: string;
  old: unknown;
  new: unknown;
  note?: string;
}

/** 嚴格深度比對(含鍵順序);回傳最多 limit 筆差異 */
/** 規則 1:兩個都是「執行當下產生」的時間且相差 ≤ 5 秒 */
let FRESH_SINCE = Number.POSITIVE_INFINITY;
export function setFreshSince(t: number): void {
  FRESH_SINCE = t - 60_000;
}
function parseTs(v: unknown): number | null {
  if (typeof v !== "string" || !ISO_TS.test(v)) return null;
  // 無時區的 timestamp 欄(本站存 UTC 牆上時間)也當 UTC 解讀
  const t = Date.parse(/[Zz]$|[+-]\d\d:?\d\d$/.test(v) ? v : v + "Z");
  return Number.isNaN(t) ? null : t;
}
function freshTimesEqual(a: unknown, b: unknown): boolean {
  const ta = parseTs(a), tb = parseTs(b);
  return ta !== null && tb !== null && ta >= FRESH_SINCE && tb >= FRESH_SINCE && Math.abs(ta - tb) <= 5_000;
}

export function deepDiff(a: unknown, b: unknown, path = "$", out: Diff[] = [], limit = 30): Diff[] {
  if (out.length >= limit) return out;
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) out.push({ path: `${path}.length`, old: a.length, new: b.length });
    for (let i = 0; i < Math.min(a.length, b.length); i++) deepDiff(a[i], b[i], `${path}[${i}]`, out, limit);
    return out;
  }
  if (a && b && typeof a === "object" && typeof b === "object" && !Array.isArray(a) && !Array.isArray(b)) {
    const ka = Object.keys(a), kb = Object.keys(b);
    for (const k of ka) if (!(k in b)) out.push({ path: `${path}.${k}`, old: (a as Record<string, unknown>)[k], new: "<缺少>" });
    for (const k of kb) if (!(k in a)) out.push({ path: `${path}.${k}`, old: "<缺少>", new: (b as Record<string, unknown>)[k] });
    for (const k of ka) if (k in b) deepDiff((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k], `${path}.${k}`, out, limit);
    const common = ka.filter((k) => k in b), commonB = kb.filter((k) => k in a);
    if (out.length === 0 && common.join("\u0000") !== commonB.join("\u0000")) {
      out.push({ path, old: ka, new: kb, note: "物件鍵順序不同(JSON 輸出位元組會不同)" });
    }
    return out;
  }
  if (freshTimesEqual(a, b)) return out;
  if (!Object.is(a, b) && JSON.stringify(a) !== JSON.stringify(b)) out.push({ path, old: a, new: b });
  else if (typeof a !== typeof b) out.push({ path, old: a, new: b, note: "型別不同" });
  return out;
}


/**
 * 排序用的鍵:正規化後的 JSON,但「這次才產生、還沒編號的 uuid」→ "<UUID>"、「執行當下產生的時間」→ "<NOW>"
 * (兩者兩邊必然不同 / 差幾毫秒,不能拿來決定順序)。已經編號的 uuid(在本體裡出現過)用編號,固定資料的 uuid 用原值。
 * 不改動 ctx(排序後才正式 normalize 編號)。
 */
export function canonicalKey(v: unknown, ctx: NormalizeCtx): string {
  const conv = (x: unknown): unknown => {
    if (Array.isArray(x)) return x.map(conv);
    if (x && typeof x === "object") {
      const out: Record<string, unknown> = {};
      for (const [k, y] of Object.entries(x)) out[k] = conv(y);
      return out;
    }
    if (typeof x !== "string") return x;
    if (JWT.test(x)) return "<JWT>";
    const t = parseTs(x);
    if (t !== null && t >= FRESH_SINCE) return "<NOW>";
    const withUuids = x.replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, (m) => {
      const k = m.toLowerCase();
      if (ctx.knownUuids.has(k)) return m;
      return ctx.uuidMap.get(k) ?? "<UUID>";
    });
    return mediaAndTokens(withUuids, ctx, false);
  };
  return JSON.stringify(conv(v));
}

/** 依 canonicalKey 穩定排序(鍵相同的列保持原相對順序) */
export function canonicalSort<T>(rows: T[], ctx: NormalizeCtx): T[] {
  const keyed = rows.map((r, i) => ({ r, i, k: canonicalKey(r, ctx) }));
  keyed.sort((a, b) => (a.k < b.k ? -1 : a.k > b.k ? 1 : a.i - b.i));
  return keyed.map((x) => x.r);
}

/** 刪除每列的指定欄(ignoreColumns) */
export function dropColumns(rows: unknown[], cols: string[]): unknown[] {
  if (!cols.length) return rows;
  return rows.map((r) => {
    if (!r || typeof r !== "object" || Array.isArray(r)) return r;
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(r)) if (!cols.includes(k)) out[k] = v;
    return out;
  });
}

/**
 * 整表比對(與列順序無關):刪 ignore 欄 → 兩邊各自依 canonicalKey 排序 → 依序 normalize(uuid 編號)→ 嚴格 deepDiff。
 * 不放鬆:列數、每列每欄的值 / 型別 / 鍵順序、新 uuid 在各表之間的對應,照樣逐一比;只有「列在 dump 裡的位置」不算差異。
 */
export function compareRowSets(oldRows: unknown[], newRows: unknown[], ctxO: NormalizeCtx, ctxN: NormalizeCtx, path: string, ignoreCols: string[] = []): Diff[] {
  const o = canonicalSort(dropColumns(oldRows, ignoreCols), ctxO);
  const n = canonicalSort(dropColumns(newRows, ignoreCols), ctxN);
  return deepDiff(normalize(o, ctxO), normalize(n, ctxN), path);
}
