/**
 * 對照測試的檔案儲存部分(W6):兩邊各一棵拋棄式檔案樹,從同一份種子還原,案例後逐檔比對最終狀態。
 *
 *   OLD:supabase-js → 假閘道 → lib/fakeStorage.ts → dev/out/media/old/{public,private}/<bucket>/…
 *   NEW:storage/mediaStore.ts(MEDIA_ROOT)        → dev/out/media/new/{public,private}/<bucket>/…
 *   種子:dev/fixtures/media/{public,private}/<bucket>/…(進 git 的小圖檔;對應 dev/fixtures/36-w6-storage.sql 等)
 *
 * 網址:OLD 的 SUPABASE_URL = https://contractref.supabase.co(no-egress 的主機別名把它導到本機假閘道)
 *   → OLD 的公開網址 `https://contractref.supabase.co/storage/v1/object/public/…`(= 正式環境舊網址的形狀);
 *   NEW 的公開網址 `${SITE_URL}/media/…` = `https://aaron-coach.example.test/media/…`。
 *   cand 庫的假資料在 build-db 時已用 backend/scripts/media-url-rewrite.ts 改寫成新網址(= 切換日的步驟)。
 *   比對時兩邊各自把**自己的**前綴換成 `<MEDIA>/`(OLD 只換舊前綴、NEW 只換新前綴 → NEW 若誤寫出舊網址會被抓到)。
 *   案例的 path / body / multipart 欄位可寫 `@@MEDIA@@`,送出前換成該邊的前綴(= 前端把伺服器給的網址原樣送回)。
 *
 * 檔名裡的時間戳:`Date.now()` 產生的 13 位毫秒數(後面可能黏著 4–6 碼亂數)在兩邊必然不同 →
 *   先用「新產生的檔案」配對(同 bucket、同路徑樣式、同內容 sha256)給同一個編號 `<FILE#n>`,
 *   其餘出現在本體 / 資料庫 / 副作用裡的新鮮時間戳依出現順序編號 `<TS#n>`(規則同新 uuid;compare.ts 規則 7)。
 */
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { DEV_DIR, REPO_DIR } from "./devenv.js";
import type { NormalizeCtx, Diff } from "./compare.js";
import { normalize, deepDiff, GEN_TOKEN_SOURCE, isFreshMs } from "./compare.js";

export const CONTRACT_SUPABASE_HOST = "contractref.supabase.co";
export const CONTRACT_SUPABASE_REF = "contractref";
export const OLD_SUPABASE_URL = `https://${CONTRACT_SUPABASE_HOST}`;
export const OLD_MEDIA_BASE = `${OLD_SUPABASE_URL}/storage/v1/object/public/`;
/** = apps.ts 的 SITE_URL + /media/ */
export const NEW_MEDIA_BASE = "https://aaron-coach.example.test/media/";
export const MEDIA_TOKEN = "@@MEDIA@@";

/**
 * 真資料對照(migration/realdata-contract.sh,第二次演練起含檔案):三個環境變數把種子 / 工作目錄 / OLD 前綴換成真資料的
 *   CONTRACT_MEDIA_SEED_DIR       種子 = 真實 Storage 下載後 media-import 搬好的 MEDIA_ROOT({public,private}/<bucket>/…)
 *   CONTRACT_MEDIA_OUT_DIR        兩邊的工作目錄(真實檔案只放 ~/aaron-coach-migration 底下,不進 repo 的 dev/out)
 *   CONTRACT_OLD_MEDIA_BASES_FILE 一行一個 OLD 額外的自家前綴(= 真實專案的 https://<ref>.supabase.co/storage/v1/object/public/;
 *                                 從檔案讀、不經指令列,報表與終端不會出現)
 */
export const MEDIA_SEED_DIR = process.env.CONTRACT_MEDIA_SEED_DIR || path.join(DEV_DIR, "fixtures", "media");
export const MEDIA_OUT_DIR = process.env.CONTRACT_MEDIA_OUT_DIR || path.join(DEV_DIR, "out", "media");
/** OLD 這一邊所有算「自家檔案」的前綴(compare.ts 規則 7a):假資料的 contractref + 真資料的真實前綴 */
export const OLD_MEDIA_BASES: string[] = [
  OLD_MEDIA_BASE,
  ...(process.env.CONTRACT_OLD_MEDIA_BASES_FILE
    ? fs.readFileSync(process.env.CONTRACT_OLD_MEDIA_BASES_FILE, "utf8").split("\n").map((l) => l.trim()).filter((l) => /^https:\/\/[a-z0-9.-]+\/storage\/v1\/object\/public\/$/.test(l))
    : []),
];
export const MEDIA_ROOTS = { old: path.join(MEDIA_OUT_DIR, "old"), new: path.join(MEDIA_OUT_DIR, "new") } as const;

/** 種子檔的時間:預設很舊(超過所有 TTL);檔名以 `recent` 開頭的 = 還原當下(剛上傳、還沒過 24 小時) */
const SEED_OLD_MTIME = new Date("2026-01-01T00:00:00Z");

/** 把一邊的檔案樹還原成種子(整棵刪掉重建;只在 dev/out/media 底下動) */
export function resetMediaRoot(root: string): void {
  if (!root.startsWith(MEDIA_OUT_DIR + path.sep)) throw new Error(`拒絕還原 dev/out/media 以外的目錄:${root}`);
  fs.rmSync(root, { recursive: true, force: true });
  fs.mkdirSync(root, { recursive: true });
  const now = new Date();
  const walk = (src: string, dst: string) => {
    for (const e of fs.readdirSync(src, { withFileTypes: true })) {
      if (e.name === "README.md" && src === MEDIA_SEED_DIR) continue;
      const s = path.join(src, e.name), d = path.join(dst, e.name);
      if (e.isDirectory()) { fs.mkdirSync(d, { recursive: true }); walk(s, d); }
      else if (e.isFile()) {
        fs.copyFileSync(s, d);
        const t = e.name.startsWith("recent") ? now : SEED_OLD_MTIME;
        fs.utimesSync(d, t, t);
      }
    }
  };
  if (fs.existsSync(MEDIA_SEED_DIR)) walk(MEDIA_SEED_DIR, root);
  // 每個 bucket 目錄都先建好(= 正式環境由部署建好的空目錄)
  for (const [vis, buckets] of [["public", ["course-images", "lesson-thumbnails", "article-images", "content-images", "thumbnails", "lp-images", "chat-images"]], ["private", ["feedback-images"]]] as const) {
    for (const b of buckets) fs.mkdirSync(path.join(root, vis, b), { recursive: true });
  }
}

export interface MediaFile { path: string; sha256: string; bytes: number }

/** 檔案樹快照:{public,private}/<bucket>/<路徑> → 內容雜湊(依路徑排序);.staging 另外回報 */
export function snapshotMedia(root: string): { files: MediaFile[]; staging: string[]; symlinks: string[] } {
  const files: MediaFile[] = [];
  const symlinks: string[] = [];
  const walk = (dir: string, rel: string) => {
    let ents: fs.Dirent[] = [];
    try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (!rel && e.name === ".staging") continue;
      const a = path.join(dir, e.name);
      if (e.isSymbolicLink()) symlinks.push(r);
      else if (e.isDirectory()) walk(a, r);
      else if (e.isFile()) {
        const buf = fs.readFileSync(a);
        files.push({ path: r, sha256: createHash("sha256").update(buf).digest("hex"), bytes: buf.length });
      }
    }
  };
  walk(root, "");
  files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  let staging: string[] = [];
  try { staging = fs.readdirSync(path.join(root, ".staging")); } catch { staging = []; }
  return { files, staging, symlinks };
}

export function mediaFingerprint(snap: { files: MediaFile[] }): string {
  return createHash("sha256").update(JSON.stringify(snap.files)).digest("hex");
}

const UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;

/**
 * 新產生的檔案配對:兩邊「種子裡沒有的檔」依(路徑樣式 = 時間戳 → <T>、新 uuid → <U>,內容 sha256)分組排序,
 * 依序把各檔路徑裡的時間戳記號登記成同一個 `<FILE#n>`。之後本體 / 資料庫 / 檔案路徑的正規化都會用這個對應。
 * 內容與樣式都相同的多個新檔(例如同一張圖傳兩次)彼此可互換,任何配對都等價。
 */
export function pairNewFiles(seed: Set<string>, o: MediaFile[], n: MediaFile[], ctxO: NormalizeCtx, ctxN: NormalizeCtx): void {
  const shape = (p: string, ctx: NormalizeCtx) =>
    p.replace(new RegExp(GEN_TOKEN_SOURCE, "g"), (m) => (isFreshMs(m.slice(0, 13)) ? "<T>" : m))
      .replace(UUID_RE, (m) => (ctx.knownUuids.has(m.toLowerCase()) ? m : "<U>"));
  const keyed = (files: MediaFile[], ctx: NormalizeCtx) =>
    files.filter((f) => !seed.has(`${f.path}\u0000${f.sha256}`))
      .map((f) => ({ f, k: `${shape(f.path, ctx)}\u0000${f.sha256}` }))
      .sort((a, b) => (a.k < b.k ? -1 : a.k > b.k ? 1 : a.f.path < b.f.path ? -1 : 1));
  const ko = keyed(o, ctxO), kn = keyed(n, ctxN);
  let label = ctxO.fileSeq ?? 0;
  for (let i = 0; i < Math.min(ko.length, kn.length); i++) {
    if (ko[i].k !== kn[i].k) continue; // 對不上的留給後面的比對報差異
    const to = [...ko[i].f.path.matchAll(new RegExp(GEN_TOKEN_SOURCE, "g"))].map((m) => m[0]).filter((t) => isFreshMs(t.slice(0, 13)));
    const tn = [...kn[i].f.path.matchAll(new RegExp(GEN_TOKEN_SOURCE, "g"))].map((m) => m[0]).filter((t) => isFreshMs(t.slice(0, 13)));
    if (to.length !== tn.length) continue;
    for (let j = 0; j < to.length; j++) {
      if (ctxO.tsMap.has(to[j]) || ctxN.tsMap.has(tn[j])) continue;
      label++;
      ctxO.tsMap.set(to[j], `<FILE#${label}>`);
      ctxN.tsMap.set(tn[j], `<FILE#${label}>`);
    }
  }
  ctxO.fileSeq = ctxN.fileSeq = label;
}

/** 兩邊檔案樹的最終狀態比對(路徑先正規化:新 uuid 編號、時間戳記號);內容 sha256 與大小逐檔嚴格比 */
export function compareMedia(o: MediaFile[], n: MediaFile[], ctxO: NormalizeCtx, ctxN: NormalizeCtx): Diff[] {
  const prep = (files: MediaFile[], ctx: NormalizeCtx) =>
    files.map((f) => ({ path: normalize(f.path, ctx) as string, sha256: f.sha256, bytes: f.bytes }))
      .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  return deepDiff(prep(o, ctxO), prep(n, ctxN), "檔案系統");
}

/** 案例的 path / body / multipart 欄位裡的 @@MEDIA@@ → 該邊的公開網址前綴 */
export function substituteMedia<T>(v: T, side: "old" | "new"): T {
  if (v === undefined) return v;
  const base = side === "old" ? OLD_MEDIA_BASE : NEW_MEDIA_BASE;
  return JSON.parse(JSON.stringify(v).split(MEDIA_TOKEN).join(base)) as T;
}

/** 種子集合(路徑 + 雜湊),配對時用來判斷「新產生的檔」 */
export function seedSet(files: MediaFile[]): Set<string> {
  return new Set(files.map((f) => `${f.path}\u0000${f.sha256}`));
}

export const MEDIA_REL = path.relative(REPO_DIR, MEDIA_OUT_DIR);
