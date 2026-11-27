// =====================================================================
// storage/serve-check.mjs — 網站 /media 實際供應的每個檔 = 雲端下載的那份(= Supabase eTag md5)
//
//   node migration/storage/serve-check.mjs --base <http://主機:埠> --dir <fetch.sh 輸出目錄> [--host aaron-coach.com] [--jobs 8]
//
// 對 objects.jsonl 每個公開 bucket 物件:GET <base>/media/<bucket>/<encodeURI(name)>(Host 標頭 = --host)→ 狀態 200、
//   Content-Type = 副檔名白名單、X-Content-Type-Options: nosniff、內容 sha256 = 下載樹那份、md5 = 清單 eTag(有 32 位 hex 才比)。
//   私有 bucket(feedback-images)不經 /media(只走驗身分的 API)→ 改確認 /media/<私有>/… 回 404。
// 輸出只有計數與 bucket(不印路徑以外的資料);不一致 → 結束碼 1(列前 20 個路徑)。
// =====================================================================
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import path from "node:path";

const argv = process.argv.slice(2);
const arg = (k, d) => { const i = argv.indexOf(k); return i >= 0 ? argv[i + 1] : d; };
const base = arg("--base"), dir = arg("--dir"), host = arg("--host", "aaron-coach.com"), jobs = Number(arg("--jobs", "8"));
if (!base || !dir) { console.error("用法:serve-check.mjs --base <url> --dir <fetch 輸出目錄>"); process.exit(64); }
const PUBLIC = new Set(["course-images", "lesson-thumbnails", "article-images", "content-images", "thumbnails", "lp-images", "chat-images"]);
const MIME = { webp: "image/webp", jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", gif: "image/gif", avif: "image/avif" };
const rows = readFileSync(path.join(dir, "objects.jsonl"), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l))
  .filter((r) => !r.name.endsWith(".emptyFolderPlaceholder"));
const res = { ok: 0, bad: [], privateChecked: 0, byBucket: {} };
const one = async (r) => {
  const url = `${base.replace(/\/$/, "")}/media/${r.bucket_id}/${encodeURI(r.name)}`;
  const resp = await fetch(url, { headers: { Host: host } });
  const buf = Buffer.from(await resp.arrayBuffer());
  if (!PUBLIC.has(r.bucket_id)) { if (resp.status === 404) res.privateChecked++; else res.bad.push(`${r.bucket_id}/${r.name}:私有 bucket 經 /media 回 ${resp.status}`); return; }
  const ext = r.name.split(".").pop().toLowerCase();
  const want = readFileSync(path.join(dir, "tree", r.bucket_id, ...r.name.split("/")));
  const sha = (b) => createHash("sha256").update(b).digest("hex");
  const etag = String(r.metadata?.eTag ?? "").replace(/"/g, "");
  const why = [];
  if (resp.status !== 200) why.push(`HTTP ${resp.status}`);
  if ((resp.headers.get("content-type") || "") !== MIME[ext]) why.push(`content-type ${resp.headers.get("content-type")}`);
  if (resp.headers.get("x-content-type-options") !== "nosniff") why.push("缺 nosniff");
  if (sha(buf) !== sha(want)) why.push("內容 ≠ 下載樹");
  if (/^[0-9a-f]{32}$/.test(etag) && createHash("md5").update(buf).digest("hex") !== etag) why.push("md5 ≠ eTag");
  if (why.length) res.bad.push(`${r.bucket_id}/${r.name}:${why.join("、")}`);
  else { res.ok++; res.byBucket[r.bucket_id] = (res.byBucket[r.bucket_id] ?? 0) + 1; }
};
const queue = [...rows];
await Promise.all(Array.from({ length: jobs }, async () => { while (queue.length) await one(queue.shift()); }));
console.log(`/media 供應核對:${rows.length} 個物件;公開一致 ${res.ok} ${JSON.stringify(res.byBucket)};私有確認 404 ${res.privateChecked};不一致 ${res.bad.length}`);
for (const b of res.bad.slice(0, 20)) console.log("  ✗ " + b);
process.exit(res.bad.length ? 1 : 0);
