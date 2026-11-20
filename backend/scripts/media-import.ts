/**
 * 切換日工具:檔案搬移與核對(plans/66 §A.5、docs/檔案儲存.md §5)。
 *
 * 1) 搬移(import):把「從 Supabase Storage 下載回來的一棵目錄」放進 MEDIA_ROOT 的正確位置
 *      node --import tsx scripts/media-import.ts import --from <下載樹> [--manifest objects.json] [--apply] [--move] [--report r.json]
 *    下載樹的格式:<from>/<bucket>/<物件路徑>(= storage.objects 的 bucket_id / name;非 ASCII 檔名用解碼後的實際名稱)。
 *    → public bucket 放 $MEDIA_ROOT/public/<bucket>/…、feedback-images 放 $MEDIA_ROOT/private/feedback-images/…;路徑與檔名原樣。
 *    --manifest:雲端 storage.objects 清單(JSON 陣列或每行一筆 JSONL;欄位 bucket_id、name、created_at、metadata.size)
 *      → 逐檔比大小、檔案時間設成雲端 created_at(孤兒掃描的「24 小時內不刪」靠這個);清單有、下載樹沒有的列為缺漏。
 *    規則:預設 dry-run;已存在且內容相同 → 略過(可重複執行);已存在但內容不同 → 衝突、不覆寫;
 *          `.emptyFolderPlaceholder`(Supabase 的資料夾佔位檔)不搬;路徑不合法 / 符號連結 / 不認得的 bucket → 不搬、列報表;
 *          副檔名不在白名單(webp/jpg/jpeg/png/gif/avif)→ 照搬但警告(/media 不會供應)。--move = 成功後刪掉來源檔。
 *
 * 2) 缺漏報表(check):資料庫引用到的每個檔在磁碟上是否存在、磁碟上有但沒人引用的檔(孤兒)
 *      DATABASE_URL=… node --import tsx scripts/media-import.ts check [--legacy-ref <專案代號>] [--report r.json]
 *    引用來源:schema 內所有文字 / json 欄位裡的自家網址(utils/imageUrl.ts 的同一套解析;新網址 + --legacy-ref 的舊網址)
 *             + chat_messages.image_path(chat-images)+ feedback_images.file_path(feedback-images)。
 *    結束碼:0 = 沒有缺檔;2 = 有缺檔;1 = 錯誤。孤兒只報告不刪(刪除交給 imageCron 依規則處理)。
 *
 * 兩者共用:--media-root(預設環境變數 MEDIA_ROOT)。
 */
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { db } from "../db/index.js";
import { extractStorageUrls, parseStorageUrl } from "../utils/imageUrl.js";
import { BUCKETS, PRIVATE_BUCKETS, objectPathProblem, mimeForPath, placeFile, walkAll, bucketDir, isMediaError } from "../storage/mediaStore.js";
import { listTextColumns, iterateColumnValues } from "./lib/dbScan.js";

const argv = process.argv.slice(2);
const arg = (k: string) => { const i = argv.indexOf(k); return i >= 0 ? argv[i + 1] : undefined; };
const flag = (k: string) => argv.includes(k);
const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex");

interface ManifestRow { bucket_id: string; name: string; created_at?: string; metadata?: { size?: number | string } | null }

function readManifest(file: string): Map<string, ManifestRow> {
  const text = fs.readFileSync(file, "utf8").trim();
  const rows: ManifestRow[] = text.startsWith("[") ? JSON.parse(text) : text.split("\n").filter(Boolean).map((l) => JSON.parse(l));
  return new Map(rows.map((r) => [`${r.bucket_id}/${r.name}`, r]));
}

export interface ImportReport {
  apply: boolean;
  placed: string[];
  identical: string[];
  conflicts: string[];
  invalid: Array<{ path: string; reason: string }>;
  placeholders: number;
  extWarnings: string[];
  sizeMismatch: Array<{ path: string; manifest: number; actual: number }>;
  missingFromDownload: string[];
  notInManifest: string[];
  byBucket: Record<string, number>;
}

export async function runImport(opts: { from: string; manifest?: string; apply: boolean; move: boolean; log: (s: string) => void }): Promise<ImportReport> {
  const manifest = opts.manifest ? readManifest(opts.manifest) : null;
  const rep: ImportReport = { apply: opts.apply, placed: [], identical: [], conflicts: [], invalid: [], placeholders: 0, extWarnings: [], sizeMismatch: [], missingFromDownload: [], notInManifest: [], byBucket: {} };
  const seen = new Set<string>();
  const from = path.resolve(opts.from);

  const walk = async (dir: string, rel: string): Promise<void> => {
    for (const e of await fsp.readdir(dir, { withFileTypes: true })) {
      const r = rel ? `${rel}/${e.name}` : e.name;
      const a = path.join(dir, e.name);
      if (e.isSymbolicLink()) { rep.invalid.push({ path: r, reason: "來源是符號連結(不跟隨)" }); continue; }
      if (e.isDirectory()) { await walk(a, r); continue; }
      if (!e.isFile()) { rep.invalid.push({ path: r, reason: "不是一般檔案" }); continue; }
      const slash = r.indexOf("/");
      const bucket = slash > 0 ? r.slice(0, slash) : "";
      const objectPath = slash > 0 ? r.slice(slash + 1) : r;
      if (!BUCKETS.includes(bucket)) { rep.invalid.push({ path: r, reason: "不認得的 bucket(下載樹第一層必須是 bucket 名稱)" }); continue; }
      if (objectPath.endsWith(".emptyFolderPlaceholder")) { rep.placeholders++; seen.add(r); continue; }
      const problem = objectPathProblem(objectPath);
      if (problem) { rep.invalid.push({ path: r, reason: `物件路徑不合法(${problem})` }); continue; }
      seen.add(r);
      if (!PRIVATE_BUCKETS.includes(bucket) && !mimeForPath(objectPath)) rep.extWarnings.push(r);
      const data = await fsp.readFile(a);
      const m = manifest?.get(r);
      if (manifest && !m) rep.notInManifest.push(r);
      const mSize = m?.metadata?.size !== undefined && m?.metadata?.size !== null ? Number(m.metadata.size) : null;
      if (mSize !== null && mSize !== data.length) rep.sizeMismatch.push({ path: r, manifest: mSize, actual: data.length });
      const dest = path.join(bucketDir(bucket), ...objectPath.split("/"));
      let existing: Buffer | null = null;
      try { existing = (await fsp.lstat(dest)).isFile() ? await fsp.readFile(dest) : null; } catch { existing = null; }
      if (existing) {
        if (sha(existing) === sha(data)) rep.identical.push(r); else rep.conflicts.push(r);
        continue;
      }
      if (opts.apply) {
        const mtime = m?.created_at ? new Date(m.created_at) : (await fsp.stat(a)).mtime;
        try {
          await placeFile(bucket, objectPath, data, { mtime });
        } catch (err) {
          if (isMediaError(err, "exists")) { rep.conflicts.push(r); continue; }
          rep.invalid.push({ path: r, reason: (err as Error).message });
          continue;
        }
        if (opts.move) await fsp.unlink(a);
      }
      rep.placed.push(r);
      rep.byBucket[bucket] = (rep.byBucket[bucket] ?? 0) + 1;
    }
  };
  await walk(from, "");
  if (manifest) for (const k of manifest.keys()) if (!seen.has(k) && !k.endsWith(".emptyFolderPlaceholder")) rep.missingFromDownload.push(k);

  opts.log(`${opts.apply ? "已搬入" : "dry-run(未寫入)"}:${rep.placed.length} 個檔 ${JSON.stringify(rep.byBucket)};已存在且相同 ${rep.identical.length};` +
    `衝突(已存在但內容不同,未覆寫)${rep.conflicts.length};不搬 ${rep.invalid.length};佔位檔 ${rep.placeholders};副檔名警告 ${rep.extWarnings.length}` +
    (manifest ? `;清單有但下載樹沒有 ${rep.missingFromDownload.length};大小不符 ${rep.sizeMismatch.length};下載樹有但清單沒有 ${rep.notInManifest.length}` : ""));
  for (const [label, list] of [["衝突", rep.conflicts], ["清單有但沒下載到", rep.missingFromDownload], ["副檔名不在白名單", rep.extWarnings]] as const) {
    for (const x of list.slice(0, 20)) opts.log(`  ${label}:${x}`);
  }
  for (const x of rep.invalid.slice(0, 20)) opts.log(`  不搬:${x.path}(${x.reason})`);
  for (const x of rep.sizeMismatch.slice(0, 20)) opts.log(`  大小不符:${x.path} 清單 ${x.manifest} / 實際 ${x.actual}`);
  return rep;
}

export interface CheckReport {
  referenced: number;
  onDisk: number;
  missing: Array<{ key: string; from: string[] }>;
  orphans: Record<string, number>;
  orphanSamples: string[];
  symlinks: string[];
}

export async function runCheck(opts: { legacyRef?: string; log: (s: string) => void }): Promise<CheckReport> {
  if (opts.legacyRef) {
    const legacy = `https://${opts.legacyRef.toLowerCase()}.supabase.co/storage/v1/object/public/`;
    process.env.LEGACY_STORAGE_PUBLIC_BASE = [process.env.LEGACY_STORAGE_PUBLIC_BASE, legacy].filter(Boolean).join(",");
  }
  const refs = new Map<string, Set<string>>();
  const addRef = (key: string, src: string) => { const s = refs.get(key) ?? new Set(); s.add(src); refs.set(key, s); };
  const { columns } = await listTextColumns("public");
  for (const needle of ["/media/", "supabase.co"]) {
    for await (const { col, v } of iterateColumnValues(db, columns, needle)) {
      const src = `${col.table}.${col.column}`;
      const direct = parseStorageUrl(v);
      if (direct) addRef(`${direct.bucket}/${direct.path}`, src);
      for (const u of extractStorageUrls(v)) {
        const p = parseStorageUrl(u);
        if (p) addRef(`${p.bucket}/${p.path}`, src);
      }
    }
  }
  for (const r of await db.many<{ p: string }>(`SELECT image_path AS p FROM chat_messages WHERE image_path IS NOT NULL AND image_path <> ''`)) addRef(`chat-images/${r.p}`, "chat_messages.image_path");
  for (const r of await db.many<{ p: string }>(`SELECT file_path AS p FROM feedback_images WHERE file_path IS NOT NULL AND file_path <> ''`)) addRef(`feedback-images/${r.p}`, "feedback_images.file_path");

  const { objects, symlinks } = await walkAll();
  const disk = new Set(objects.map((o) => `${o.bucket}/${o.path}`));
  const missing = [...refs.entries()].filter(([k]) => !disk.has(k)).map(([key, from]) => ({ key, from: [...from] })).sort((a, b) => (a.key < b.key ? -1 : 1));
  const orphans: Record<string, number> = {};
  const orphanSamples: string[] = [];
  for (const o of objects) {
    const k = `${o.bucket}/${o.path}`;
    if (refs.has(k)) continue;
    orphans[o.bucket] = (orphans[o.bucket] ?? 0) + 1;
    if (orphanSamples.length < 30) orphanSamples.push(k);
  }
  const rep: CheckReport = { referenced: refs.size, onDisk: objects.length, missing, orphans, orphanSamples, symlinks };
  opts.log(`引用 ${rep.referenced} 個檔;磁碟上 ${rep.onDisk} 個檔;缺檔(引用了、磁碟沒有)${missing.length};` +
    `孤兒(磁碟有、沒人引用)${Object.values(orphans).reduce((a, b) => a + b, 0)} ${JSON.stringify(orphans)}${symlinks.length ? `;符號連結 ${symlinks.length}(不供應)` : ""}`);
  for (const m of missing.slice(0, 50)) opts.log(`  缺:${m.key}  ← ${m.from.join(", ")}`);
  for (const s of orphanSamples.slice(0, 10)) opts.log(`  孤兒:${s}`);
  return rep;
}

async function main() {
  const mode = argv[0];
  if (arg("--media-root")) process.env.MEDIA_ROOT = path.resolve(arg("--media-root")!);
  if (!process.env.MEDIA_ROOT) throw new Error("缺 MEDIA_ROOT(環境變數或 --media-root)");
  const log = flag("--quiet") ? () => undefined : (s: string) => console.log(s);
  let report: unknown;
  if (mode === "import") {
    const from = arg("--from");
    if (!from) throw new Error("缺 --from <下載樹>");
    const r = await runImport({ from, manifest: arg("--manifest"), apply: flag("--apply"), move: flag("--move"), log });
    report = r;
    if (r.conflicts.length || r.missingFromDownload.length || r.sizeMismatch.length) process.exitCode = 2;
  } else if (mode === "check") {
    const r = await runCheck({ legacyRef: arg("--legacy-ref"), log });
    report = r;
    if (r.missing.length) process.exitCode = 2;
    await db.close();
  } else {
    throw new Error("用法:media-import.ts import --from <目錄> [--manifest f] [--apply] [--move] | check [--legacy-ref ref](見檔頭)");
  }
  const out = arg("--report");
  if (out) writeFileSync(out, JSON.stringify({ mode, at: new Date().toISOString(), mediaRoot: process.env.MEDIA_ROOT, ...(report as object) }, null, 2));
}

const isMain = process.argv[1] && /media-import\.(ts|js)$/.test(process.argv[1]);
if (isMain) {
  main().catch(async (e) => {
    console.error("✗", (e as Error).message);
    await db.close().catch(() => undefined);
    process.exitCode = 1;
  });
}
