/**
 * media-reverse.ts — 反向搬回(自家 → Supabase Storage)的檔案部分(plans/66 §C.3 退路 ③;docs/資料搬移.md §7.2)
 *
 *   # 列出「切換後才出現 / 內容變了」的檔(= 要傳回雲端的):MEDIA_ROOT 對 切換日的 storage.objects 清單
 *   node --import tsx scripts/media-reverse.ts plan --media-root <MEDIA_ROOT> --manifest <objects.jsonl> [--report r.json]
 *   # 上傳(預設 dry-run;--apply 才真的傳)。端點 = Supabase 專案網址(https://<ref>.supabase.co)或演練用假 Storage
 *   node --import tsx scripts/media-reverse.ts push --media-root … --manifest … --endpoint <網址> --key-file <service key 檔> [--apply] [--allow-http]
 *
 * 規則:
 *   - 清單裡有、MEDIA_ROOT 也有且大小相同 → 雲端已有,不傳(md5 = eTag 時也比內容;清單沒有 eTag 就只比大小)。
 *   - MEDIA_ROOT 有、清單沒有 → 新檔,要傳。清單有、內容不同 → 「同名改過」(videos.ts 的 {video_id}.webp 會覆寫)→ 以 x-upsert: true 傳。
 *   - 清單有、MEDIA_ROOT 沒有(切換後被刪的)→ 只列報表,不在雲端刪(孤兒無害;要刪由舊版 imageCron)。
 *   - 上傳 = Storage API `POST /storage/v1/object/<bucket>/<路徑>`(storage-js 同一個端點),Content-Type 依副檔名白名單。
 *   - 金鑰只從檔案讀(0600),不經指令列、不印出;錯誤訊息不含金鑰。
 * 結束碼:0 = 全部完成(或 dry-run);2 = 有上傳失敗。
 */
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { walkAll, mimeForPath, BUCKETS } from "../storage/mediaStore.js";

const argv = process.argv.slice(2);
const arg = (k: string) => { const i = argv.indexOf(k); return i >= 0 ? argv[i + 1] : undefined; };
const flag = (k: string) => argv.includes(k);

interface ManifestRow { bucket_id: string; name: string; metadata?: { size?: number | string; eTag?: string } | null }

function readManifest(file: string): Map<string, ManifestRow> {
  const text = fs.readFileSync(file, "utf8").trim();
  const rows: ManifestRow[] = !text ? [] : text.startsWith("[") ? JSON.parse(text) : text.split("\n").filter(Boolean).map((l) => JSON.parse(l));
  return new Map(rows.map((r) => [`${r.bucket_id}/${r.name}`, r]));
}

export interface ReversePlan {
  upload: Array<{ bucket: string; path: string; size: number; reason: "new" | "changed" }>;
  same: number;
  deletedSinceCutover: string[];
  skipped: Array<{ key: string; reason: string }>;
}

export async function planReverse(mediaRoot: string, manifestFile: string): Promise<ReversePlan> {
  const manifest = readManifest(manifestFile);
  const { objects } = await walkAll(mediaRoot);
  const plan: ReversePlan = { upload: [], same: 0, deletedSinceCutover: [], skipped: [] };
  const seen = new Set<string>();
  for (const o of objects.sort((a, b) => (`${a.bucket}/${a.path}` < `${b.bucket}/${b.path}` ? -1 : 1))) {
    const key = `${o.bucket}/${o.path}`; seen.add(key);
    if (!BUCKETS.includes(o.bucket)) { plan.skipped.push({ key, reason: "不認得的 bucket" }); continue; }
    if (!mimeForPath(o.path)) { plan.skipped.push({ key, reason: "副檔名不在白名單(雲端 bucket 也不收)" }); continue; }
    const m = manifest.get(key);
    if (!m) { plan.upload.push({ bucket: o.bucket, path: o.path, size: o.size, reason: "new" }); continue; }
    const mSize = m.metadata?.size == null ? null : Number(m.metadata.size);
    const etag = String(m.metadata?.eTag ?? "").replace(/"/g, "");
    let same = mSize === null || mSize === o.size;
    if (same && /^[0-9a-f]{32}$/.test(etag)) {
      const md5 = createHash("md5").update(fs.readFileSync(path.join(mediaRoot, o.bucket === "feedback-images" ? "private" : "public", o.bucket, ...o.path.split("/")))).digest("hex");
      same = md5 === etag;
    }
    if (same) plan.same++; else plan.upload.push({ bucket: o.bucket, path: o.path, size: o.size, reason: "changed" });
  }
  for (const k of manifest.keys()) if (!seen.has(k) && !k.endsWith(".emptyFolderPlaceholder")) plan.deletedSinceCutover.push(k);
  return plan;
}

export async function pushReverse(opts: { mediaRoot: string; plan: ReversePlan; endpoint: string; key: string; apply: boolean; log: (s: string) => void }) {
  const base = opts.endpoint.replace(/\/+$/, "") + "/storage/v1/object/";
  const done: string[] = [], failed: Array<{ key: string; status: number; message: string }> = [];
  for (const u of opts.plan.upload) {
    const key = `${u.bucket}/${u.path}`;
    if (!opts.apply) { done.push(key); continue; }
    const file = path.join(opts.mediaRoot, u.bucket === "feedback-images" ? "private" : "public", u.bucket, ...u.path.split("/"));
    const body = fs.readFileSync(file);
    const res = await fetch(base + encodeURI(key), {
      method: "POST",
      headers: {
        Authorization: `Bearer ${opts.key}`, apikey: opts.key,
        "Content-Type": mimeForPath(u.path) ?? "application/octet-stream",
        "x-upsert": u.reason === "changed" ? "true" : "false",
        "cache-control": "max-age=3600",
      },
      body,
    });
    if (res.ok) done.push(key);
    else failed.push({ key, status: res.status, message: (await res.text()).slice(0, 200) });
  }
  opts.log(`${opts.apply ? "已上傳" : "dry-run(未上傳)"}:${done.length} 個;失敗 ${failed.length}`);
  for (const f of failed.slice(0, 20)) opts.log(`  失敗 ${f.key}:HTTP ${f.status} ${f.message}`);
  return { done, failed };
}

async function main() {
  const mode = argv[0];
  const root = arg("--media-root"), manifest = arg("--manifest");
  if (!root || !manifest || !["plan", "push"].includes(mode)) {
    console.error("用法:media-reverse.ts plan|push --media-root <目錄> --manifest <objects.jsonl> [--endpoint 網址 --key-file 檔 --apply]");
    process.exit(64);
  }
  const log = (s: string) => console.log(s);
  const plan = await planReverse(path.resolve(root), manifest);
  const by = (r: string) => plan.upload.filter((u) => u.reason === r).length;
  log(`反向檔案計畫:雲端已有 ${plan.same};要傳 ${plan.upload.length}(新 ${by("new")}、同名改過 ${by("changed")});切換後刪掉的 ${plan.deletedSinceCutover.length}(不在雲端刪);略過 ${plan.skipped.length}`);
  let result: unknown = null;
  if (mode === "push") {
    const endpoint = arg("--endpoint"), keyFile = arg("--key-file");
    if (!endpoint || !keyFile) { console.error("push 要 --endpoint 與 --key-file"); process.exit(64); }
    if (!/^https:\/\//.test(endpoint) && !(flag("--allow-http") && /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?\/?$/.test(endpoint))) {
      console.error("--endpoint 要 https://(--allow-http 只准本機演練)"); process.exit(64);
    }
    const st = fs.statSync(keyFile);
    if ((st.mode & 0o077) !== 0) { console.error("金鑰檔權限要 600"); process.exit(64); }
    const key = fs.readFileSync(keyFile, "utf8").trim();
    result = await pushReverse({ mediaRoot: path.resolve(root), plan, endpoint, key, apply: flag("--apply"), log });
    if ((result as { failed: unknown[] }).failed.length) process.exitCode = 2;
  }
  const out = arg("--report");
  if (out) fs.writeFileSync(out, JSON.stringify({ plan, result }, null, 1), { mode: 0o600 });
}

const isMain = process.argv[1] && /media-reverse\.(ts|js)$/.test(process.argv[1]);
if (isMain) {
  main().catch((e) => { console.error(String(e?.message ?? e)); process.exit(1); });
}
