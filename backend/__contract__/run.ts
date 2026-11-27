/**
 * 對照測試 runner:同一個請求打 OLD(改寫前)與 NEW(改寫後),逐一比對。
 *
 *   cd backend && npm run contract                       # 全部案例
 *   npm run contract -- --file admin,export              # 只跑 cases/admin.ts、cases/export.ts
 *   npm run contract -- --route /api/admin/orders        # 只跑路徑以此開頭的案例
 *   npm run contract -- --case 分頁                       # 案例名稱包含「分頁」
 *   npm run contract -- --coverage                       # 只印端點涵蓋率(不起後端)
 *   npm run contract -- --verbose                        # 失敗時印完整兩邊本體
 *   npm run contract -- --case X --tamper-cand "UPDATE …" # 框架自我測試:寫入案例後故意改 cand,確認會被判失敗
 *
 * 真資料唯讀對照(plans/66 W9;由 migration/realdata-contract.sh 呼叫,對照庫是真資料載入的拋棄式庫):
 *   --real      身分換成資料庫裡真實存在的使用者 + 加上 realdata/cases.ts 依真資料產生的唯讀案例
 *   --readonly  只跑讀取案例(GET、沒標 write),並跳過會寫入 / 打外部的 GET(realdata/cases.ts READONLY_SKIP)
 *   --redact    終端機與 contract-redacted.md **不印任何值**(只印端點、差異類型、欄位路徑);完整報表仍寫 OUT_DIR
 *               (真資料時 OUT_DIR 由 CONTRACT_OUT_DIR 指到 ~/aaron-coach-migration/ 底下)
 *
 * 前提:dev 對照環境已起(bash dev/scripts/up.sh)。報表:dev/out/contract-latest.{md,json,html}。
 * 結束碼:有任何 FAIL → 1。
 */
import { readdirSync, writeFileSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { createHash } from "node:crypto";
import { devEnv, REPO_DIR } from "./lib/devenv.js";
import { Gateway, type SideEffect } from "./lib/gateway.js";
import { NotifyTap, splitGatewayEffects } from "./lib/notifyTap.js";
import { ensureBaseline, startApp, stopApp, OUT_DIR, type AppProc } from "./lib/apps.js";
import { sides } from "./lib/dbstate.js";
import { newCtx, normalize, sortUnordered, dropIgnored, deepDiff, setFreshSince, compareRowSets, canonicalSort, type Diff } from "./lib/compare.js";
import { tokenFor, setIdentityOverride, type CaseFile, type ContractCase } from "./lib/define.js";
import { listEndpoints, matchEndpoint } from "./lib/endpoints.js";
import { MEDIA_ROOTS, OLD_MEDIA_BASES, NEW_MEDIA_BASE, resetMediaRoot, snapshotMedia, mediaFingerprint, pairNewFiles, compareMedia, substituteMedia, seedSet } from "./lib/media.js";

const argv = process.argv.slice(2);
const arg = (k: string) => { const i = argv.indexOf(k); return i >= 0 ? argv[i + 1] : undefined; };
const flag = (k: string) => argv.includes(k);
// 埠依 dev/.env 的 CONTRACT_PORT_BASE(DEV_SLOT 錯開),平行跑的 worktree 不會撞
const PORT_BASE = Number(devEnv().CONTRACT_PORT_BASE || 55432);
/**
 * --tamper-cand "<SQL>":框架自我測試用。每個寫入案例在請求後、比對前,對 **cand** 多跑這條 SQL(例如改一列),
 * 用來證明比對沒有被放鬆(該案例必須變成 ✗)。只在對照環境;正常跑不要帶。
 */
const TAMPER_CAND = arg("--tamper-cand");
/**
 * --tamper-media touch|flip:框架自我測試(W6)。每個寫入案例在請求後、比對前,對 **NEW 的檔案樹**動手腳:
 *   touch = 多放一個檔(public/course-images/tamper/x.webp);flip = 把 NEW 最後一個(依路徑)新產生的檔內容改掉一個位元組。
 * 用來證明檔案系統比對沒有被放鬆(會動到檔案的案例必須變 ✗)。
 */
const TAMPER_MEDIA = arg("--tamper-media");
const PORTS = { oldApp: PORT_BASE + 9, newApp: PORT_BASE + 10, oldGw: PORT_BASE + 19, newGw: PORT_BASE + 20 };
const REAL = flag("--real"), READONLY = flag("--readonly"), REDACT = flag("--redact");

/** --redact:值 → 型別與形狀(字母 a、數字 9、其他保留;長度上限 24),不含內容 */
function shape(v: unknown): string {
  if (v === null) return "null";
  if (v === undefined) return "undefined";
  if (Array.isArray(v)) return `array(${v.length})`;
  if (typeof v === "object") return `object{${Object.keys(v as object).length} keys}`;
  if (typeof v === "string") {
    if (v === "<缺少>") return "<缺少>";
    const sh = v.replace(/\p{L}/gu, "a").replace(/\p{N}/gu, "9").slice(0, 24);
    return `string(${v.length}) "${sh}${v.length > 24 ? "…" : ""}"`;
  }
  return typeof v;
}
function redactDiff(d: Diff): string {
  const p = d.path.replace(/\[\d+\]/g, "[*]");
  if (d.path === "HTTP 狀態碼" || d.path.endsWith(".length")) return `${p}: ${d.old} → ${d.new}`;
  if (d.note?.startsWith("物件鍵順序")) return `${p}: 物件鍵順序不同(OLD ${JSON.stringify(d.old)} / NEW ${JSON.stringify(d.new)})`;
  if (d.path === "寫入的表") return `${p}: ${JSON.stringify(d.old)} → ${JSON.stringify(d.new)}`;
  const kind = d.old === "<缺少>" ? "NEW 多了這個鍵" : d.new === "<缺少>" ? "NEW 少了這個鍵"
    : typeof d.old !== typeof d.new || (d.old === null) !== (d.new === null) ? "型別 / null 不同" : "值不同";
  return `${p}: ${kind}(OLD ${shape(d.old)} / NEW ${shape(d.new)})`;
}
/** --redact 時路徑只顯示端點樣式(不顯示 id / slug / 查詢值) */
function redactPath(path: string, ep: string | null): string {
  return ep ? ep.replace(/^[A-Z]+ /, "") + (path.includes("?") ? "?…" : "") : path.replace(/\?.*$/, "?…");
}

interface Resp { status: number; headers: Record<string, string>; body: unknown; raw: string; bytes: number }
type Verdict = "PASS" | "FAIL" | "KNOWN_DIFF" | "KNOWN_DIFF_GONE";
interface Result {
  file: string; name: string; method: string; path: string; as: string; endpoint: string | null;
  verdict: Verdict; diffs: Diff[]; oldStatus: number; newStatus: number; changedTables: string[];
  warnings: string[]; knownDiff?: string; byteIdentical: boolean;
}

async function loadCases(): Promise<CaseFile[]> {
  const dir = join(REPO_DIR, "backend", "__contract__", "cases");
  const files = readdirSync(dir).filter((f) => f.endsWith(".ts")).sort();
  const out: CaseFile[] = [];
  for (const f of files) {
    const mod = await import(pathToFileURL(join(dir, f)).href);
    out.push(mod.default as CaseFile);
  }
  return out;
}

const KEEP_HEADERS = ["content-type", "cache-control", "location", "content-disposition", "x-robots-tag", "retry-after"];

async function send(base: string, c: ContractCase, token: string | null, ip: string): Promise<Resp> {
  const headers: Record<string, string> = { "x-forwarded-for": ip, ...(c.headers ?? {}) };
  if (token) headers.authorization = `Bearer ${token}`;
  let body: string | FormData | undefined;
  if (c.body !== undefined && c.multipart) throw new Error(`案例「${c.name}」同時有 body 與 multipart`);
  if (c.body !== undefined) { headers["content-type"] = "application/json"; body = JSON.stringify(c.body); }
  if (c.multipart) body = buildMultipart(c.multipart); // content-type(含 boundary)由 fetch 自己帶
  const r = await fetch(base + c.path, { method: c.method, headers, body, redirect: "manual" });
  const buf = Buffer.from(await r.arrayBuffer());
  const h: Record<string, string> = {};
  for (const k of KEEP_HEADERS) { const v = r.headers.get(k); if (v !== null) h[k] = v; }
  const cookies = r.headers.getSetCookie?.() ?? [];
  if (cookies.length) h["set-cookie(names)"] = cookies.map((s) => s.split("=")[0]).sort().join(",");
  const ct = r.headers.get("content-type") ?? "";
  let parsed: unknown;
  const raw = buf.toString("utf8");
  if (ct.includes("json")) { try { parsed = JSON.parse(raw); } catch { parsed = raw; } }
  else if (/^(text\/|application\/xml)/.test(ct) || !ct) parsed = raw;
  else parsed = { binary: true, sha256: createHash("sha256").update(buf).digest("hex"), bytes: buf.length };
  return { status: r.status, headers: h, body: parsed, raw, bytes: buf.length };
}

function buildMultipart(m: NonNullable<ContractCase["multipart"]>): FormData {
  const fd = new FormData();
  for (const [k, v] of Object.entries(m.fields ?? {})) fd.append(k, v);
  for (const f of m.files ?? []) {
    const bytes = typeof f.data === "string" ? Buffer.from(f.data, "utf8") : Buffer.from(f.data.base64, "base64");
    fd.append(f.field, new Blob([bytes], { type: f.contentType }), f.filename);
  }
  return fd;
}

function tamperMedia(mode: string, seeds: Set<string>): void {
  if (mode === "touch") {
    mkdirSync(join(MEDIA_ROOTS.new, "public", "course-images", "tamper"), { recursive: true });
    writeFileSync(join(MEDIA_ROOTS.new, "public", "course-images", "tamper", "x.webp"), "tamper");
    return;
  }
  if (mode === "flip") {
    const fresh = snapshotMedia(MEDIA_ROOTS.new).files.filter((f) => !seeds.has(`${f.path}\u0000${f.sha256}`));
    const f = fresh[fresh.length - 1];
    if (!f) return;
    const p = join(MEDIA_ROOTS.new, ...f.path.split("/"));
    const buf = readFileSync(p);
    buf[buf.length - 1] ^= 0xff;
    writeFileSync(p, buf);
    return;
  }
  throw new Error(`--tamper-media 只接受 touch / flip:${mode}`);
}

function changed(before: Record<string, string>, after: Record<string, string>): string[] {
  return Object.keys(after).filter((t) => before[t] !== after[t]).sort();
}

async function main() {
  const env = devEnv();
  const eps = listEndpoints();
  const all = await loadCases();
  let realSummary: Record<string, string> | null = null;
  if (REAL) {
    const rd = await import("./realdata/cases.js");
    const pool = rd.candPool();
    try {
      const { map, summary } = await rd.realIdentities(pool);
      setIdentityOverride(map);
      // 程式裡依 COACH_EMAIL / DEVELOPER_EMAIL 判斷的分支也要對上真實身分(兩邊同值;只進子行程環境,不印出)
      if (map.coach?.email) process.env.CONTRACT_COACH_EMAIL = map.coach.email;
      if (map.admin?.email) process.env.CONTRACT_DEVELOPER_EMAIL = map.admin.email;
      realSummary = summary;
      all.push(await rd.realDataCases(pool, all, map.coach?.userId ?? null, map.member?.userId ?? null));
      const nShape = rd.applyDataShapeKd(all);
      console.log(`真資料形狀的刻意差異(KD-03 / KD-23)沿用到 ${nShape} 個案例`);
    } finally { await pool.end(); }
    console.log(`真資料身分:${Object.entries(realSummary).map(([k, v]) => `${k}=${v}`).join("、")}`);
  }
  const skipRo = REAL || READONLY ? (await import("./realdata/cases.js")).skipReason : () => null;
  const fileFilter = arg("--file")?.split(",");
  const routeFilter = arg("--route");
  const caseFilter = arg("--case");
  const selected: Array<{ file: string; c: ContractCase }> = [];
  for (const cf of all) {
    if (fileFilter && !fileFilter.includes(cf.file)) continue;
    for (const c of cf.cases) {
      if (READONLY && (c.method !== "GET" || c.write || skipRo(c.path))) continue;
      if (routeFilter && !c.path.startsWith(routeFilter)) continue;
      if (caseFilter && !c.name.includes(caseFilter)) continue;
      selected.push({ file: cf.file, c });
    }
  }

  // 涵蓋率(以全部案例計)
  const covered = new Set<string>();
  for (const cf of all) for (const c of cf.cases) { const e = matchEndpoint(eps, c.method, c.path); if (e) covered.add(`${e.method} ${e.path}`); }
  const byFile = new Map<string, { total: number; covered: number }>();
  for (const e of eps) {
    const s = byFile.get(e.file) ?? { total: 0, covered: 0 };
    s.total++; if (covered.has(`${e.method} ${e.path}`)) s.covered++;
    byFile.set(e.file, s);
  }
  const coverageLines = [...byFile.entries()].sort().map(([f, s]) => `${f.padEnd(26)} ${String(s.covered).padStart(3)}/${String(s.total).padEnd(3)}${s.covered === s.total ? " ✓" : ""}`);
  if (flag("--coverage")) {
    console.log(`端點涵蓋率:${covered.size}/${eps.length}\n` + coverageLines.join("\n"));
    if (flag("--missing") || arg("--file")) for (const e of eps) if (!covered.has(`${e.method} ${e.path}`)) console.log(`  缺 ${e.method} ${e.path}  (${e.file}:${e.line})`);
    return;
  }

  const baseRef = ensureBaseline();
  const db = sides();
  // 檔案儲存(W6):兩邊各一棵拋棄式檔案樹,從同一份種子還原(lib/media.ts)
  resetMediaRoot(MEDIA_ROOTS.old); resetMediaRoot(MEDIA_ROOTS.new);
  const seedSnap = snapshotMedia(MEDIA_ROOTS.old);
  const seedFp = mediaFingerprint(seedSnap), seeds = seedSet(seedSnap.files);
  const gwOld = new Gateway("old", env.PGRST_URL, PORTS.oldGw, MEDIA_ROOTS.old);
  const gwNew = new Gateway("new", `http://127.0.0.1:${env.PGRST_CAND_PORT || "55435"}`, PORTS.newGw);
  await gwOld.start(); await gwNew.start();
  // NEW 的即時事件走 PG NOTIFY(W5)→ 在 cand 上 LISTEN 擷取,與 OLD 的 Realtime 廣播換算成同一形狀比對
  const tapNew = new NotifyTap(env.CAND_URL);
  await tapNew.start();
  let apps: AppProc[] = [];
  const results: Result[] = [];
  const runStart = Date.now();
  setFreshSince(runStart);
  try {
    await Promise.all([db.oracle.reset(), db.cand.reset()]);
    const [fpO, fpC] = await Promise.all([db.oracle.fingerprint(), db.cand.fingerprint()]);
    // cand 的自家檔案網址在 build-db 時已改寫成新網址(切換日步驟)→ 指紋不同的表再以「各自前綴正規化」逐列比,仍要完全相同
    const startDiff: string[] = [];
    for (const t of changed(fpO, fpC)) {
      const [dO, dN] = await Promise.all([db.oracle.dump(t), db.cand.dump(t)]);
      const d = compareRowSets(dO, dN, newCtx(Date.now(), new Set(), OLD_MEDIA_BASES), newCtx(Date.now(), new Set(), [NEW_MEDIA_BASE]), t);
      if (d.length) startDiff.push(`${t}: ${JSON.stringify(d[0]).slice(0, 200)}`);
    }
    if (startDiff.length) throw new Error(`oracle 與 cand 起始資料不同(${startDiff.join("; ")})——重跑 dev/scripts/up.sh`);
    db.oracle.baseline = fpO; db.cand.baseline = fpC;
    const knownUuids = await db.oracle.uuidsInFixtures();

    apps = await Promise.all([startApp("old", PORTS.oldApp, PORTS.oldGw), startApp("new", PORTS.newApp, PORTS.newGw)]);
    const [oldApp, newApp] = apps;
    console.log(`基準版 ${baseRef.slice(0, 8)} vs 工作目錄;${selected.length} 個案例\n`);
    if (TAMPER_CAND) console.log(`⚠ 自我測試模式:每個寫入案例後對 cand 執行 ${TAMPER_CAND}\n`);

    let dirty = false;
    let mediaDirty = false;
    for (let i = 0; i < selected.length; i++) {
      const { file, c } = selected[i];
      if (dirty || c.write) { await Promise.all([db.oracle.reset(), db.cand.reset()]); dirty = false; }
      if (mediaDirty) { resetMediaRoot(MEDIA_ROOTS.old); resetMediaRoot(MEDIA_ROOTS.new); mediaDirty = false; }
      gwOld.takeEffects(); gwNew.takeEffects(); await tapNew.take();
      const token = tokenFor(c.as ?? "guest", env.APP_JWT_SECRET);
      const ip = `10.77.${(i >> 8) & 255}.${i & 255}`;
      // @@MEDIA@@ → 各邊的公開網址前綴(lib/media.ts)
      const sideCase = (side: "old" | "new"): ContractCase =>
        ({ ...c, path: substituteMedia(c.path, side), body: substituteMedia(c.body, side), multipart: substituteMedia(c.multipart, side) });
      const [ro, rn] = await Promise.all([send(oldApp.base, sideCase("old"), token, ip), send(newApp.base, sideCase("new"), token, ip)]);
      if (c.write) await new Promise((r) => setTimeout(r, 250)); // 等「回應後才做」的非同步寫入(通知等)
      const [effAllO, effAllN]: SideEffect[][] = [gwOld.takeEffects(), gwNew.takeEffects()];
      // Storage:OLD 的呼叫只是過程,改比兩邊「檔案系統最終狀態」(下面);NEW 不該再碰 Supabase Storage
      const newStorageCalls = effAllN.filter((e) => e.kind === "storage");
      const [effO, effN] = [effAllO.filter((e) => e.kind !== "storage"), effAllN.filter((e) => e.kind !== "storage")];
      // 其餘閘道呼叫與即時事件分兩份清單比(各自比順序;兩個系統之間的先後沒有意義,NEW 的兩者也來自不同管道)
      const sideO = splitGatewayEffects(effO), sideN = splitGatewayEffects(effN);
      sideN.realtime.push(...(await tapNew.take()));
      if (TAMPER_MEDIA && c.write) tamperMedia(TAMPER_MEDIA, seeds);
      const [msO, msN] = [snapshotMedia(MEDIA_ROOTS.old), snapshotMedia(MEDIA_ROOTS.new)];
      const mediaChanged = mediaFingerprint(msO) !== seedFp || mediaFingerprint(msN) !== seedFp;
      if (mediaChanged) mediaDirty = true;
      if (TAMPER_CAND && c.write) await db.cand.pool.query(TAMPER_CAND); // 框架自我測試:故意弄髒 cand,應該要被抓到
      const [fo, fn] = await Promise.all([db.oracle.fingerprint(), db.cand.fingerprint()]);
      const chO = changed(db.oracle.baseline, fo), chN = changed(db.cand.baseline, fn);
      // 寫入案例之後一律還原(即使指紋沒變):no-op UPDATE 不改內容但會改實體列序,而「沒有 ORDER BY / ORDER BY 有平手」的
      // 查詢回傳順序取決於實體列序 → 只在一邊發生時,後面的讀取案例會隨機不同(整合時的 articles 分頁平手、users 列表)。
      if (c.write || chO.length || chN.length) dirty = true;

      const ctxO = newCtx(runStart, knownUuids, OLD_MEDIA_BASES), ctxN = newCtx(runStart, knownUuids, [NEW_MEDIA_BASE]);
      pairNewFiles(seeds, msO.files, msN.files, ctxO, ctxN); // 新檔名裡的時間戳先依內容配對編號(compare.ts 規則 7b)
      const unordered = (c.unordered ?? []).map((u) => u.path), ignore = (c.ignore ?? []).map((u) => u.path);
      const prep = (r: Resp, ctx: ReturnType<typeof newCtx>) => dropIgnored(sortUnordered(normalize(r.body, ctx), unordered), ignore);
      const bo = prep(ro, ctxO), bn = prep(rn, ctxN);
      const diffs: Diff[] = [];
      if (ro.status !== rn.status) diffs.push({ path: "HTTP 狀態碼", old: ro.status, new: rn.status });
      diffs.push(...deepDiff(ro.headers, rn.headers, "標頭"));
      diffs.push(...deepDiff(bo, bn, "$"));
      const effIgnore = (c.effects?.ignore ?? []).map((u) => u.path);
      const prepEff = (effs: unknown[], ctx: ReturnType<typeof newCtx>) => {
        const dropped = effs.map((e) => dropIgnored(e, effIgnore));
        return normalize(c.effects?.unordered ? canonicalSort(dropped, ctx) : dropped, ctx);
      };
      diffs.push(...deepDiff(prepEff(sideO.storage, ctxO), prepEff(sideN.storage, ctxN), "其他閘道呼叫"));
      diffs.push(...deepDiff(prepEff(sideO.realtime, ctxO), prepEff(sideN.realtime, ctxN), "Realtime 事件"));
      const warnings: string[] = [];
      if (chO.join() !== chN.join()) diffs.push({ path: "寫入的表", old: chO, new: chN });
      const tables = (c.tables ?? [...new Set([...chO, ...chN])].sort()).filter((t) => chO.includes(t) || chN.includes(t));
      const ignoreCols = new Map<string, string[]>();
      for (const { column } of c.ignoreColumns ?? []) {
        const [t, col] = column.split(".");
        if (!t || !col) throw new Error(`案例「${c.name}」ignoreColumns 要寫成「表.欄」:${column}`);
        ignoreCols.set(t, [...(ignoreCols.get(t) ?? []), col]);
      }
      for (const t of tables) {
        const [dO, dN] = await Promise.all([db.oracle.dump(t), db.cand.dump(t)]);
        // 與列順序無關的整表比對(compare.ts 規則 6);ignoreColumns 只刪指定欄
        diffs.push(...compareRowSets(dO, dN, ctxO, ctxN, `資料庫.${t}`, ignoreCols.get(t)));
      }
      for (const [t] of ignoreCols) if (!chO.includes(t) && !chN.includes(t)) warnings.push(`ignoreColumns 指到沒有變動的表 ${t}(多餘,請拿掉)`);
      // 檔案系統最終狀態(W6):逐檔比路徑(正規化後)、內容 sha256、大小
      if (mediaChanged) diffs.push(...compareMedia(msO.files, msN.files, ctxO, ctxN));
      if (msN.staging.length) diffs.push({ path: "檔案系統.暫存檔殘留(NEW .staging)", old: [], new: msN.staging });
      if (msO.symlinks.length || msN.symlinks.length) diffs.push({ path: "檔案系統.符號連結", old: msO.symlinks, new: msN.symlinks });
      if (newStorageCalls.length) diffs.push({ path: "NEW 還在呼叫 Supabase Storage", old: [], new: newStorageCalls.map((e) => `${e.method} ${e.path}`) });
      if (!c.write && mediaChanged) warnings.push("讀取案例卻改了檔案(該標 write: true)");
      if (!c.write && (chO.length || chN.length)) warnings.push(`讀取案例卻改了資料:${[...new Set([...chO, ...chN])].join(", ")}(該標 write: true)`);
      if (c.expectStatus !== undefined && ro.status !== c.expectStatus) warnings.push(`OLD 回 ${ro.status},案例預期 ${c.expectStatus}`);
      if (ro.status >= 500 && rn.status >= 500 && c.expectStatus !== ro.status && !c.knownDiff) warnings.push(`兩邊都 ${ro.status}:案例可能沒打到正常路徑,或是既有 bug`);
      let verdict: Verdict = diffs.length ? "FAIL" : "PASS";
      if (c.knownDiff) verdict = diffs.length ? "KNOWN_DIFF" : "KNOWN_DIFF_GONE";
      const ep = matchEndpoint(eps, c.method, c.path);
      results.push({ file, name: c.name, method: c.method, path: c.path, as: c.as ?? "guest", endpoint: ep ? `${ep.method} ${ep.path}` : null,
        verdict, diffs, oldStatus: ro.status, newStatus: rn.status, changedTables: [...new Set([...chO, ...chN])], warnings,
        knownDiff: c.knownDiff ? `${c.knownDiff.id} ${c.knownDiff.reason}` : undefined, byteIdentical: ro.raw === rn.raw });
      const mark = { PASS: "✓", FAIL: "✗", KNOWN_DIFF: "≈", KNOWN_DIFF_GONE: "?" }[verdict];
      if (REDACT) {
        if (verdict !== "PASS") {
          console.log(`${mark} [${file}] ${c.method} ${redactPath(c.path, results[results.length - 1].endpoint)}  as=${c.as ?? "guest"}  (${ro.status}/${rn.status})${warnings.length ? "  ⚠ " + warnings.map((w) => w.replace(/:.*/, "")).join(";") : ""}`);
          for (const d of diffs.slice(0, 8)) console.log(`    ${redactDiff(d)}`);
        }
        continue;
      }
      console.log(`${mark} [${file}] ${c.name}  ${c.method} ${c.path}  (${ro.status}/${rn.status})${warnings.length ? "  ⚠ " + warnings.join(";") : ""}`);
      if (verdict === "FAIL") {
        for (const d of diffs.slice(0, flag("--verbose") ? 30 : 5)) console.log(`    ${d.path}: OLD=${JSON.stringify(d.old)?.slice(0, 160)}  NEW=${JSON.stringify(d.new)?.slice(0, 160)}${d.note ? `  (${d.note})` : ""}`);
      }
    }
  } finally {
    await Promise.all(apps.map(stopApp));
    await gwOld.stop(); await gwNew.stop(); await tapNew.stop();
    await db.oracle.end(); await db.cand.end();
  }

  // 報表
  const count = (v: Verdict) => results.filter((r) => r.verdict === v).length;
  const pass = count("PASS"), fail = count("FAIL"), kd = count("KNOWN_DIFF"), gone = count("KNOWN_DIFF_GONE");
  const rate = results.length ? (((pass + kd + gone) / results.length) * 100).toFixed(1) : "0";
  const summary = `通過 ${pass}、刻意差異 ${kd}、失敗 ${fail}${gone ? `、刻意差異尚未出現 ${gone}(該檔多半還沒改寫)` : ""} / 共 ${results.length}(通過率 ${rate}%);端點涵蓋 ${covered.size}/${eps.length}`;
  mkdirSync(OUT_DIR, { recursive: true });
  const md = [`# 對照測試報表`, ``, `- 時間:${new Date().toISOString()}`, `- 基準版:${baseRef}`, `- ${summary}`, ``,
    `| 結果 | 檔 | 案例 | 請求 | 身分 | 狀態 OLD/NEW | 寫入的表 | 備註 |`, `|---|---|---|---|---|---|---|---|`,
    ...results.map((r) => `| ${r.verdict} | ${r.file} | ${r.name} | \`${r.method} ${r.path}\` | ${r.as} | ${r.oldStatus}/${r.newStatus} | ${r.changedTables.join(", ")} | ${[r.knownDiff, ...r.warnings].filter(Boolean).join("<br>")} |`),
    ``, `## 差異明細`, ...results.filter((r) => r.diffs.length).flatMap((r) => [``, `### ${r.verdict} [${r.file}] ${r.name}`, ...r.diffs.map((d) => `- \`${d.path}\`:OLD \`${JSON.stringify(d.old)?.slice(0, 300)}\` → NEW \`${JSON.stringify(d.new)?.slice(0, 300)}\`${d.note ? `(${d.note})` : ""}`)]),
    ``, `## 端點涵蓋率`, "```", ...coverageLines, "```"].join("\n");
  writeFileSync(join(OUT_DIR, "contract-latest.md"), md);
  writeFileSync(join(OUT_DIR, "contract-latest.json"), JSON.stringify({ baseRef, summary, results }, null, 2));
  const esc = (s: string) => s.replace(/[&<>]/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" }[ch]!));
  writeFileSync(join(OUT_DIR, "contract-latest.html"), `<!DOCTYPE html><meta charset="utf-8"><title>對照測試</title><style>body{font:14px system-ui;margin:2em}td,th{border:1px solid #ccc;padding:4px 8px;vertical-align:top}table{border-collapse:collapse}.FAIL{background:#fdd}.KNOWN_DIFF{background:#ffd}.PASS{background:#efe}pre{margin:0;white-space:pre-wrap}</style><h1>對照測試</h1><p>${esc(summary)}</p><table><tr><th>結果<th>檔<th>案例<th>請求<th>OLD/NEW<th>差異</tr>${results.map((r) => `<tr class="${r.verdict}"><td>${r.verdict}<td>${esc(r.file)}<td>${esc(r.name)}<td><code>${esc(r.method + " " + r.path)}</code><td>${r.oldStatus}/${r.newStatus}<td><pre>${esc([r.knownDiff ?? "", ...r.warnings, ...r.diffs.map((d) => `${d.path}: ${JSON.stringify(d.old)?.slice(0, 200)} → ${JSON.stringify(d.new)?.slice(0, 200)}`)].filter(Boolean).join("\n"))}</pre></tr>`).join("")}</table>`);
  if (REDACT) {
    // 不含任何值的版本:端點、身分、狀態碼、差異類型與欄位路徑(真資料對照的結果只看這份)
    const red = [`# 對照測試報表(遮蔽版:不含任何資料值)`, ``, `- 時間:${new Date().toISOString()}`, `- 基準版:${baseRef}`,
      `- 模式:${[REAL && "真資料", READONLY && "唯讀", "遮蔽"].filter(Boolean).join(" / ")}`, `- ${summary}`,
      ...(realSummary ? [`- 身分:${Object.entries(realSummary).map(([k, v]) => `${k}=${v}`).join("、")}`] : []), ``,
      `## 依端點`, ``, `| 端點 | 案例數 | 通過 | 刻意差異 | 失敗 |`, `|---|---:|---:|---:|---:|`];
    const byEp = new Map<string, { n: number; p: number; k: number; f: number }>();
    for (const r of results) {
      const k = r.endpoint ?? `${r.method} (未對應端點)`;
      const s = byEp.get(k) ?? { n: 0, p: 0, k: 0, f: 0 };
      s.n++; if (r.verdict === "PASS") s.p++; else if (r.verdict === "FAIL") s.f++; else s.k++;
      byEp.set(k, s);
    }
    for (const [k, s] of [...byEp].sort()) red.push(`| \`${k}\` | ${s.n} | ${s.p} | ${s.k} | ${s.f}${s.f ? " ✗" : ""} |`);
    red.push(``, `## 非通過案例的差異(只有類型與欄位路徑)`);
    for (const r of results.filter((x) => x.verdict !== "PASS")) {
      red.push(``, `### ${r.verdict} [${r.file}] ${redactPath(r.path, r.endpoint)} as=${r.as}(${r.oldStatus}/${r.newStatus})`);
      if (r.knownDiff) red.push(`- 刻意差異:${r.knownDiff.split(" ")[0]}`);
      for (const w of r.warnings) red.push(`- ⚠ ${w.replace(/:.*/, "")}`);
      for (const d of r.diffs) red.push(`- ${redactDiff(d)}`);
    }
    writeFileSync(join(OUT_DIR, "contract-redacted.md"), red.join("\n"));
    console.log(`\n${summary}\n遮蔽版報表:${join(OUT_DIR, "contract-redacted.md")}(完整版同目錄 contract-latest.*,含資料值)`);
    if (fail) process.exitCode = 1;
    return;
  }
  console.log(`\n${summary}\n報表:dev/out/contract-latest.md(.json / .html)`);
  if (fail) process.exitCode = 1;
}

main().catch((e) => { console.error(e); process.exitCode = 2; });
