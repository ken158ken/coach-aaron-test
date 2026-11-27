#!/usr/bin/env node
/**
 * fetch.mjs — Supabase Storage 公開物件下載(由 migration/storage/fetch.sh 呼叫;零相依,只用 node 內建)
 *
 *   node fetch.mjs --objects <storage-objects.tsv> --buckets <bucket→public 對照 tsv> --ref-file <檔> --out <目錄> [--jobs 4] [--verify-etag auto|all|off]
 *
 * 產出(<out>,目錄 700 / 檔案 600):
 *   tree/<bucket>/<物件路徑>     下載樹(= backend/scripts/media-import.ts import --from 的格式)
 *   objects.jsonl                media-import 要的清單:{bucket_id, name, created_at, metadata:{size, eTag, mimetype}}
 *   fetch-report.json            只有聚合(各 bucket 數量 / 位元組、下載 / 略過 / 失敗數、eTag 結論)
 *   fetch-failures.tsv           失敗清單(含物件路徑 = 真實資料;只在 $MIG_HOME 內,不印到終端)
 *
 * 規則:
 *   - 只下載公開 bucket(公開網址 https://<ref>.supabase.co/storage/v1/object/public/<bucket>/<路徑>,
 *     與 storage-js getPublicUrl 相同:整串 encodeURI)。不需要任何金鑰。
 *   - **私有 bucket 有物件 → 不下載任何東西、結束碼 3**(要用 service key 另行處理,不在本工具範圍)。
 *     bucket 的公開與否不明 → 視同私有。
 *   - `.emptyFolderPlaceholder`(Supabase 資料夾佔位檔)不下載(media-import 也不搬)。
 *   - 逐檔比大小;eTag(32 hex = md5)比 md5:auto = 先抽 5 個驗證 eTag 是不是內容的 md5,是 → 全部比;不是 → 只比大小並記錄結論。
 *   - 續傳 / 重跑:已存在且大小(與 md5,若比)相符 → 略過;不符 → 重抓。寫 .part 再 rename(不會留下半個檔)。
 *   - 每檔逾時 60 秒,重試 4 次(1 / 2 / 4 / 8 秒退避);HTTP 404 不重試。
 *   - 終端只印聚合;絕不印 ref、網址、物件路徑。
 * 結束碼:0 全部到齊且相符;2 有失敗 / 不符;3 私有 bucket 有物件;1 用法 / 其他錯誤。
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync, chmodSync, unlinkSync } from "node:fs";
import { dirname, join, resolve, sep } from "node:path";

const argv = process.argv.slice(2);
const arg = (k, d) => { const i = argv.indexOf(k); return i >= 0 ? argv[i + 1] : d; };
const OBJECTS = arg("--objects"), BUCKETS = arg("--buckets"), REF_FILE = arg("--ref-file"), OUT = arg("--out");
const JOBS = Math.max(1, Math.min(16, Number(arg("--jobs", "4"))));
const VERIFY = arg("--verify-etag", "auto");
const BASE_OVERRIDE = process.env.FETCH_PUBLIC_BASE; // 只給自我測試(本機假伺服器);正式不設
if (!OBJECTS || !BUCKETS || (!REF_FILE && !BASE_OVERRIDE) || !OUT) { console.error("用法見檔頭"); process.exit(1); }
const say = (s) => console.error(`${new Date().toISOString().slice(11, 19)} ${s}`);

/** storage-objects.tsv(export.sh 的 \copy CSV + TAB + HEADER) */
function parseTsv(text) {
  // CSV 規則(FORMAT csv):欄位可能被雙引號包住、內含 "" 跳脫、TAB、換行
  const rows = []; let row = [], cell = "", q = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) {
      if (ch === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else q = false; }
      else cell += ch;
    } else if (ch === '"' && cell === "") q = true;
    else if (ch === "\t") { row.push(cell); cell = ""; }
    else if (ch === "\n") { row.push(cell); rows.push(row); row = []; cell = ""; }
    else if (ch !== "\r") cell += ch;
  }
  if (cell !== "" || row.length) { row.push(cell); rows.push(row); }
  const [head, ...body] = rows;
  return body.filter((r) => r.length > 1).map((r) => Object.fromEntries(head.map((h, i) => [h, r[i] ?? ""])));
}

const objects = parseTsv(readFileSync(OBJECTS, "utf8"));
const bucketPublic = new Map(readFileSync(BUCKETS, "utf8").split("\n").filter((l) => /\t/.test(l))
  .map((l) => l.split("\t")).filter(([id]) => id && id !== "id").map(([id, p]) => [id, p.trim() === "t" || p.trim() === "true"]));
const ref = REF_FILE ? readFileSync(REF_FILE, "utf8").trim() : "";
if (REF_FILE && !/^[a-z0-9]{20}$/.test(ref)) { console.error("專案代號格式不對(不印出)"); process.exit(1); }
const PUBLIC_BASE = BASE_OVERRIDE || `https://${ref}.supabase.co/storage/v1/object/public/`;

// 私有 bucket 檢查(先於任何下載)
const byBucket = {};
for (const o of objects) (byBucket[o.bucket_id] ??= { objects: 0, bytes: 0 }), byBucket[o.bucket_id].objects++, byBucket[o.bucket_id].bytes += Number(o.size || 0);
const privateWithObjects = Object.keys(byBucket).filter((b) => bucketPublic.get(b) !== true);
if (privateWithObjects.length) {
  say(`✗ 私有(或公開狀態不明)的 bucket 有物件:${privateWithObjects.map((b) => `${b}(${byBucket[b].objects} 個)`).join("、")}`);
  say("  公開網址下載不到私有物件,需要另行處理(service key 經 Storage API 下載;不在本工具範圍)。什麼都沒下載。");
  process.exit(3);
}

const TREE = join(resolve(OUT), "tree");
mkdirSync(TREE, { recursive: true, mode: 0o700 });
const isPlaceholder = (n) => n === ".emptyFolderPlaceholder" || n.endsWith("/.emptyFolderPlaceholder");
const md5 = (b) => createHash("md5").update(b).digest("hex");
const etagMd5 = (e) => { const m = /^"?([0-9a-f]{32})"?$/i.exec(e || ""); return m ? m[1].toLowerCase() : null; };
function localPath(o) {
  const p = resolve(TREE, o.bucket_id, o.name);
  if (!p.startsWith(TREE + sep)) throw new Error("物件路徑跳出下載樹(拒絕)");
  return p;
}
const urlOf = (o) => encodeURI(PUBLIC_BASE + `${o.bucket_id}/${o.name.replace(/^\/+/, "")}`);

async function download(o) {
  let last;
  for (let attempt = 0; attempt < 5; attempt++) {
    if (attempt) await new Promise((r) => setTimeout(r, 1000 * 2 ** (attempt - 1)));
    try {
      const res = await fetch(urlOf(o), { signal: AbortSignal.timeout(60_000), redirect: "follow", headers: { "User-Agent": "aaron-migration-fetch/1.0" } });
      if (res.status === 404) return { err: "HTTP 404" };
      if (!res.ok) { last = `HTTP ${res.status}`; continue; }
      return { buf: Buffer.from(await res.arrayBuffer()), etagHeader: res.headers.get("etag") };
    } catch (e) { last = String(e?.name === "TimeoutError" ? "逾時" : e?.message || e).slice(0, 80); }
  }
  return { err: last };
}

const stats = { total: objects.length, placeholders: 0, downloaded: 0, skipped: 0, redownloaded: 0, failed: 0, bytesDownloaded: 0, sizeMismatch: 0, md5Mismatch: 0 };
const failures = [];
let mode = VERIFY; // auto → 抽驗後決定 all / size
const etagProbe = { checked: 0, equal: 0, headerEqual: 0 };

function writeFile(p, buf) {
  mkdirSync(dirname(p), { recursive: true, mode: 0o700 });
  const tmp = p + ".part";
  writeFileSync(tmp, buf, { mode: 0o600 });
  renameSync(tmp, p);
}

async function handle(o) {
  if (isPlaceholder(o.name)) { stats.placeholders++; return; }
  const p = localPath(o);
  const want = Number(o.size);
  const em = etagMd5(o.etag);
  if (existsSync(p) && statSync(p).size === want) {
    const ok = mode !== "all" || !em || md5(readFileSync(p)) === em;
    if (ok) { stats.skipped++; return; }
    stats.redownloaded++;
  }
  const r = await download(o);
  if (r.err) { stats.failed++; failures.push([o.bucket_id, o.name, r.err]); return; }
  if (r.buf.length !== want) { stats.sizeMismatch++; failures.push([o.bucket_id, o.name, `大小 ${r.buf.length} ≠ 清單 ${want}`]); return; }
  if (mode === "all" && em && md5(r.buf) !== em) { stats.md5Mismatch++; failures.push([o.bucket_id, o.name, "md5 ≠ eTag"]); return; }
  writeFile(p, r.buf);
  stats.downloaded++; stats.bytesDownloaded += r.buf.length;
}

async function pool(list, n, fn) {
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(n, list.length) }, async () => { while (i < list.length) await fn(list[i++]); }));
}

const t0 = Date.now();
let queue = objects;
let etagConclusion = "未檢查(清單沒有 md5 形狀的 eTag)";
const withEtag = objects.filter((o) => !isPlaceholder(o.name) && etagMd5(o.etag));
if (VERIFY === "off") { mode = "size"; etagConclusion = "未檢查(--verify-etag off;只比大小)"; }
else if (VERIFY === "all") { etagConclusion = "全部比 md5(--verify-etag all)"; }
else if (withEtag.length) {
  // 抽驗:前 5 個有 eTag 的物件一律重新下載比 md5(不管本機有沒有)
  const probe = withEtag.slice(0, 5);
  // (抽驗的 5 個每次執行都會重新抓一次來比,不寫入、不算進「下載」)
  for (const o of probe) {
    const r = await download(o);
    if (r.err || r.buf.length !== Number(o.size)) continue;
    etagProbe.checked++;
    if (md5(r.buf) === etagMd5(o.etag)) etagProbe.equal++;
    if (etagMd5(r.etagHeader) === md5(r.buf)) etagProbe.headerEqual++;
  }
  if (etagProbe.checked && etagProbe.equal === etagProbe.checked) { mode = "all"; etagConclusion = `抽驗 ${etagProbe.checked} 個:eTag = 內容 md5(${etagProbe.equal}/${etagProbe.checked})→ 全部比 md5`; }
  else { mode = "size"; etagConclusion = `抽驗 ${etagProbe.checked} 個:eTag = md5 只有 ${etagProbe.equal} 個 → 不能當 md5 用,只比大小`; }
}
say(`開始:${objects.length} 個物件(${Object.keys(byBucket).length} 個 bucket),並行 ${JOBS};${etagConclusion}`);
await pool(queue, JOBS, handle);
const secs = (Date.now() - t0) / 1000;

const manifest = objects.map((o) => JSON.stringify({ bucket_id: o.bucket_id, name: o.name, created_at: o.created_at, updated_at: o.updated_at,
  metadata: { size: Number(o.size), eTag: o.etag || null, mimetype: o.mimetype || null } })).join("\n") + "\n";
writeFileSync(join(OUT, "objects.jsonl"), manifest, { mode: 0o600 });
if (failures.length) writeFileSync(join(OUT, "fetch-failures.tsv"), failures.map((f) => f.join("\t")).join("\n") + "\n", { mode: 0o600 });
else if (existsSync(join(OUT, "fetch-failures.tsv"))) unlinkSync(join(OUT, "fetch-failures.tsv"));
const report = { at: new Date().toISOString(), seconds: secs, jobs: JOBS, etag: { mode, conclusion: etagConclusion, probe: etagProbe }, stats, byBucket };
writeFileSync(join(OUT, "fetch-report.json"), JSON.stringify(report, null, 2), { mode: 0o600 });
chmodSync(OUT, 0o700);
say(`完成(${secs.toFixed(1)} 秒):下載 ${stats.downloaded}(${(stats.bytesDownloaded / 1024 / 1024).toFixed(2)} MB)、已存在略過 ${stats.skipped}、重抓 ${stats.redownloaded}、佔位檔 ${stats.placeholders}、失敗 ${stats.failed}、大小不符 ${stats.sizeMismatch}、md5 不符 ${stats.md5Mismatch}`);
for (const [b, v] of Object.entries(byBucket)) say(`  ${b}:${v.objects} 個 / ${(v.bytes / 1024 / 1024).toFixed(2)} MB`);
if (failures.length) say(`  失敗清單:${join(OUT, "fetch-failures.tsv")}(含物件路徑,只在本機)`);
process.exit(failures.length ? 2 : 0);
