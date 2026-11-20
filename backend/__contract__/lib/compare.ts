/**
 * 正規化 + 深度比對。規則(每條都有理由,改這裡要同步改 docs/SQL-改寫規範.md §8.3):
 *   1. 「執行當下產生的時間」:同一位置的兩個 ISO 時間字串,若都晚於本次執行開始前 1 分鐘、且相差 ≤ 5 秒 → 視為相同。
 *      理由:now() / new Date()(含 now() + 7 天這類預設值)兩邊各自執行,差幾毫秒。
 *      固定資料裡的時間都早於執行開始,仍逐字比對。
 *   2. 新產生的 uuid(不在固定資料裡的)→ "<UUID#n>",n 依第一次出現順序。理由:gen_random_uuid() 兩邊不同。
 *   3. JWT 字串 → "<JWT>"。理由:iat/exp 依簽發時間。
 *   4. 案例的 unordered 路徑 → 依元素的 JSON 字串排序後再比。
 *   5. 案例的 ignore 路徑 → 刪除。
 *   其餘一律嚴格:值、型別、**物件鍵順序**都要相同(Express res.json 輸出的位元組就由鍵順序決定)。
 */
const ISO_TS = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:?\d\d)?$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const JWT = /^eyJ[\w-]+\.eyJ[\w-]+\.[\w-]+$/;

export interface NormalizeCtx {
  runStart: number;
  knownUuids: Set<string>;
  uuidMap: Map<string, string>;
}

export function newCtx(runStart: number, knownUuids: Set<string>): NormalizeCtx {
  return { runStart, knownUuids, uuidMap: new Map() };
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
  return v.replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, (m) => {
    const k = m.toLowerCase();
    if (ctx.knownUuids.has(k)) return m;
    if (!ctx.uuidMap.has(k)) ctx.uuidMap.set(k, `<UUID#${ctx.uuidMap.size + 1}>`);
    return ctx.uuidMap.get(k)!;
  });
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
