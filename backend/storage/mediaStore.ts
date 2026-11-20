/**
 * @fileoverview 本機檔案儲存(取代 Supabase Storage;plans/66 §A.5)
 *
 * 目錄結構(根目錄 = 環境變數 MEDIA_ROOT,正式環境 /data/media ← hello ~/aaron-data/media):
 *
 *   $MEDIA_ROOT/public/<7 個公開 bucket>/<物件路徑>     由 /media/<bucket>/<路徑> 對外供應(storage/mediaHttp.ts)
 *   $MEDIA_ROOT/private/feedback-images/<物件路徑>      只經後端驗身分的路由讀取,永遠不從 /media 供應
 *   $MEDIA_ROOT/.staging/                               上傳暫存(寫完再 link / rename 進去;bucket 目錄裡不會有半個檔)
 *
 * 物件路徑 = Supabase 上的物件名,原樣沿用(DB 的 image_path / file_path 不用改)。
 *
 * 路徑安全(validateObjectPath / resolveObject):
 *   - bucket 只認白名單(BUCKETS);
 *   - 物件路徑:非空、≤ 1024 位元組、每段 ≤ 255 位元組;不准 NUL / 控制字元 / 反斜線;不准開頭 `/`、空段(`//`、結尾 `/`)、
 *     `.`、`..`、以 `.` 開頭的段(隱藏檔;也擋掉 Supabase 的 `.emptyFolderPlaceholder`);
 *   - 解析後的絕對路徑必須仍在該 bucket 目錄內(第二道防線);
 *   - **不跟隨符號連結**:bucket 目錄本身、每一層目錄、最後的檔案,只要是符號連結一律拒絕(lstat 逐層檢查 + 開檔 O_NOFOLLOW)。
 *
 * 語意對照 Supabase Storage(storage-js 2.91,呼叫點的等價性靠這些):
 *   upload  upsert:false → 已存在即失敗(MediaError "exists",= Supabase 409 Duplicate);upsert:true → 原子取代
 *   remove  不存在的路徑略過、不報錯(= Supabase 回傳實際刪掉的清單);刪完把變空的上層目錄收掉(Supabase 沒有「空資料夾」)
 *   list    只列一層:檔案 + 子資料夾(isFolder;= Supabase id === null),依名稱(位元組序)排序,limit / offset
 *   copy / move  目的已存在 → 失敗(Supabase 預設不覆寫);來源不存在 → not_found
 *   read / openRead  不存在 → not_found(Supabase download 回 error)
 *   publicUrl  `${PUBLIC_MEDIA_BASE}${encodeURI(bucket/path)}`(與 storage-js getPublicUrl 相同的 encodeURI 規則)
 *
 * 本模組只依賴 node 內建模組與 utils/imageUrl.ts(零相依),部署 adapter 可直接 import mediaHttp 而不載入 db / supabase。
 *
 * @module storage/mediaStore
 */

import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { randomBytes } from "node:crypto";
import type { Readable } from "node:stream";
import { ALL_IMAGE_BUCKETS, mediaPublicBase } from "../utils/imageUrl.js";

// ───────────────────────────────────────────────────────────────
// bucket / 型別白名單
// ───────────────────────────────────────────────────────────────

/** 公開 bucket(7 個;= utils/imageUrl.ts 的 ALL_IMAGE_BUCKETS) */
export const PUBLIC_BUCKETS: readonly string[] = ALL_IMAGE_BUCKETS;
/** 私有 bucket(只經驗身分的路由) */
export const PRIVATE_BUCKETS: readonly string[] = Object.freeze(["feedback-images"]);
export const BUCKETS: readonly string[] = Object.freeze([...PUBLIC_BUCKETS, ...PRIVATE_BUCKETS]);

/**
 * 副檔名 → Content-Type 白名單(上傳檢查與 /media 供應共用)。
 * 刻意沒有 svg / html / xml / 任何可執行或可被當成頁面的型別。
 */
export const EXT_MIME: Readonly<Record<string, string>> = Object.freeze({
  webp: "image/webp",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  gif: "image/gif",
  avif: "image/avif",
});

/** 各 bucket 單檔上限(安全網;各路由的 multer 上限更早擋):回饋圖 10 MB(= feedback.ts multer),其餘 5 MB(= bucket 原設定) */
export const BUCKET_MAX_BYTES: Readonly<Record<string, number>> = Object.freeze({
  ...Object.fromEntries(PUBLIC_BUCKETS.map((b) => [b, 5 * 1024 * 1024])),
  "feedback-images": 10 * 1024 * 1024,
});

const MAX_PATH_BYTES = 1024;
const MAX_SEGMENT_BYTES = 255;

export type MediaErrorCode = "invalid_bucket" | "invalid_path" | "not_found" | "exists" | "too_large" | "bad_type" | "config" | "io";

export class MediaError extends Error {
  constructor(readonly code: MediaErrorCode, message: string) {
    super(message);
    this.name = "MediaError";
  }
}

export const isMediaError = (e: unknown, code?: MediaErrorCode): e is MediaError =>
  e instanceof MediaError && (code === undefined || e.code === code);

// ───────────────────────────────────────────────────────────────
// 設定
// ───────────────────────────────────────────────────────────────

/** 檔案根目錄(MEDIA_ROOT)。函式而非常數:本檔可能在 dotenv 之前被 import。 */
export function mediaRoot(): string {
  const root = process.env.MEDIA_ROOT;
  if (!root) throw new MediaError("config", "MEDIA_ROOT 未設定");
  return path.resolve(root);
}

export function isPublicBucket(bucket: unknown): boolean {
  return typeof bucket === "string" && PUBLIC_BUCKETS.includes(bucket);
}

function assertBucket(bucket: unknown): asserts bucket is string {
  if (typeof bucket !== "string" || !BUCKETS.includes(bucket)) {
    throw new MediaError("invalid_bucket", `不認得的 bucket:${String(bucket)}`);
  }
}

/** bucket 目錄的絕對路徑 */
export function bucketDir(bucket: string, root = mediaRoot()): string {
  assertBucket(bucket);
  return path.join(root, isPublicBucket(bucket) ? "public" : "private", bucket);
}

// ───────────────────────────────────────────────────────────────
// 路徑檢查
// ───────────────────────────────────────────────────────────────

/** 控制字元(含 NUL、DEL)與反斜線 */
// eslint-disable-next-line no-control-regex
const FORBIDDEN_CHARS = /[\u0000-\u001f\u007f\\]/;

/**
 * 物件路徑是否合法;不合法回原因字串,合法回 null。
 * 不做任何「修正」(不去頭尾斜線、不合併 `//`):呼叫端給什麼就驗什麼,有問題就拒絕。
 */
export function objectPathProblem(p: unknown, { allowEmpty = false } = {}): string | null {
  if (typeof p !== "string") return "不是字串";
  if (p === "") return allowEmpty ? null : "空路徑";
  if (Buffer.byteLength(p, "utf8") > MAX_PATH_BYTES) return "路徑過長";
  if (FORBIDDEN_CHARS.test(p)) return "含控制字元或反斜線";
  if (p.startsWith("/")) return "絕對路徑";
  const segs = p.split("/");
  for (const s of segs) {
    if (s === "") return "空的路徑段(// 或結尾 /)";
    if (s === "." || s === "..") return "含 . 或 ..";
    if (s.startsWith(".")) return "隱藏檔 / 以 . 開頭的路徑段";
    if (Buffer.byteLength(s, "utf8") > MAX_SEGMENT_BYTES) return "路徑段過長";
  }
  if (path.posix.normalize(p) !== p) return "路徑未正規化";
  // 不允許 Unicode 雙向控制 / 不可見格式字元混進檔名(假冒副檔名用)
  if (/[​-‏‪-‮⁦-⁩﻿]/.test(p)) return "含不可見格式字元";
  return null;
}

export function validateObjectPath(p: unknown, opts: { allowEmpty?: boolean } = {}): string {
  const problem = objectPathProblem(p, opts);
  if (problem) throw new MediaError("invalid_path", `物件路徑不合法(${problem}):${JSON.stringify(String(p)).slice(0, 200)}`);
  return p as string;
}

/** 副檔名(小寫,不含點);沒有 → "" */
export function extOf(p: string): string {
  const base = p.slice(p.lastIndexOf("/") + 1);
  const i = base.lastIndexOf(".");
  return i > 0 ? base.slice(i + 1).toLowerCase() : "";
}

/** 依副檔名白名單決定 Content-Type;不在白名單 → null */
export function mimeForPath(p: string): string | null {
  return EXT_MIME[extOf(p)] ?? null;
}

/**
 * 解析成絕對路徑,並逐層 lstat 確認:bucket 目錄與每一層既有目錄都是「真的目錄」(不是符號連結)、
 * 最後一段若存在不是符號連結。create = true 時順手建出缺的目錄(0750)。
 * @returns { abs, dir } dir = 最後一段所在目錄
 */
async function resolveObject(bucket: string, objectPath: string, { create = false, allowEmpty = false } = {}): Promise<{ abs: string; dir: string; base: string }> {
  validateObjectPath(objectPath, { allowEmpty });
  const root = bucketDir(bucket);
  const rootStat = await lstatOrNull(root);
  if (!rootStat) {
    if (!create) throw new MediaError("not_found", "bucket 目錄不存在");
    await fsp.mkdir(root, { recursive: true, mode: 0o750 });
  } else if (!rootStat.isDirectory() || rootStat.isSymbolicLink()) {
    throw new MediaError("invalid_path", "bucket 目錄不是一般目錄(符號連結?)");
  }
  if (objectPath === "") return { abs: root, dir: path.dirname(root), base: path.basename(root) };
  const segs = objectPath.split("/");
  let cur = root;
  for (let i = 0; i < segs.length - 1; i++) {
    cur = path.join(cur, segs[i]);
    const st = await lstatOrNull(cur);
    if (!st) {
      if (!create) throw new MediaError("not_found", "上層目錄不存在");
      try {
        await fsp.mkdir(cur, { mode: 0o750 });
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
      }
      const again = await fsp.lstat(cur);
      if (!again.isDirectory() || again.isSymbolicLink()) throw new MediaError("invalid_path", "路徑中有非目錄 / 符號連結");
    } else if (st.isSymbolicLink() || !st.isDirectory()) {
      throw new MediaError("invalid_path", "路徑中有非目錄 / 符號連結");
    }
  }
  const abs = path.join(cur, segs[segs.length - 1]);
  // 第二道防線:解析後一定還在 bucket 目錄內
  if (!abs.startsWith(root + path.sep)) throw new MediaError("invalid_path", "路徑逃出 bucket 目錄");
  const last = await lstatOrNull(abs);
  if (last?.isSymbolicLink()) throw new MediaError("invalid_path", "目標是符號連結");
  return { abs, dir: cur, base: segs[segs.length - 1] };
}

async function lstatOrNull(p: string): Promise<fs.Stats | null> {
  try {
    return await fsp.lstat(p);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT" || (e as NodeJS.ErrnoException).code === "ENOTDIR") return null;
    throw e;
  }
}

/** 暫存目錄(與 bucket 同一個檔案系統 → link / rename 是原子的) */
async function stagingFile(): Promise<string> {
  const dir = path.join(mediaRoot(), ".staging");
  await fsp.mkdir(dir, { recursive: true, mode: 0o700 });
  return path.join(dir, `${Date.now()}-${process.pid}-${randomBytes(6).toString("hex")}.part`);
}

/** 把 bucket 內變空的上層目錄收掉(到 bucket 根為止) */
async function pruneEmptyDirs(bucket: string, fromDir: string): Promise<void> {
  const root = bucketDir(bucket);
  let cur = fromDir;
  while (cur.startsWith(root + path.sep)) {
    try {
      await fsp.rmdir(cur);
    } catch {
      return; // 不空 / 不存在 / 權限 → 停
    }
    cur = path.dirname(cur);
  }
}

// ───────────────────────────────────────────────────────────────
// 介面
// ───────────────────────────────────────────────────────────────

export interface UploadOptions {
  /** 宣稱的型別:必須是圖片白名單,且與副檔名一致 */
  contentType: string;
  /** 預設 false(= storage-js 預設):已存在即失敗 */
  upsert?: boolean;
}

/**
 * 上傳:寫進 .staging 暫存檔 → fsync → link(upsert:false,已存在即 EEXIST)或 rename(upsert:true,原子取代)。
 * 失敗時暫存檔一律刪掉。
 */
export async function upload(bucket: string, objectPath: string, data: Buffer, opts: UploadOptions): Promise<{ path: string }> {
  assertBucket(bucket);
  validateObjectPath(objectPath);
  const ext = extOf(objectPath);
  const byExt = EXT_MIME[ext];
  if (!byExt) throw new MediaError("bad_type", `副檔名不在白名單:.${ext}`);
  const declared = String(opts.contentType || "").split(";")[0].trim().toLowerCase();
  if (declared !== byExt) throw new MediaError("bad_type", `型別 ${declared || "(空)"} 與副檔名 .${ext} 不符`);
  if (!Buffer.isBuffer(data)) throw new MediaError("io", "內容不是 Buffer");
  if (data.length > BUCKET_MAX_BYTES[bucket]) throw new MediaError("too_large", `檔案過大(${data.length} > ${BUCKET_MAX_BYTES[bucket]})`);

  const { abs } = await resolveObject(bucket, objectPath, { create: true });
  const tmp = await stagingFile();
  try {
    const fh = await fsp.open(tmp, "wx", 0o640);
    try {
      await fh.writeFile(data);
      await fh.sync();
    } finally {
      await fh.close();
    }
    if (opts.upsert) {
      await fsp.rename(tmp, abs);
    } else {
      try {
        await fsp.link(tmp, abs);
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === "EEXIST") throw new MediaError("exists", "The resource already exists");
        throw e;
      }
      await fsp.unlink(tmp);
    }
  } catch (e) {
    await fsp.rm(tmp, { force: true });
    throw e;
  }
  return { path: objectPath };
}

/**
 * 刪除多個物件;回傳實際刪掉的路徑。不存在 / 路徑不合法 / 是目錄的一律略過(不丟錯,= Supabase 只刪得到的)。
 */
export async function remove(bucket: string, paths: readonly string[]): Promise<string[]> {
  assertBucket(bucket);
  const removed: string[] = [];
  for (const p of paths) {
    if (objectPathProblem(p)) continue;
    let target: { abs: string; dir: string };
    try {
      target = await resolveObject(bucket, p);
    } catch (e) {
      if (isMediaError(e, "not_found") || isMediaError(e, "invalid_path")) continue;
      throw e;
    }
    const st = await lstatOrNull(target.abs);
    if (!st || !st.isFile()) continue;
    try {
      await fsp.unlink(target.abs);
      removed.push(p);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
    }
    await pruneEmptyDirs(bucket, target.dir);
  }
  return removed;
}

export interface ListItem {
  name: string;
  /** 子資料夾(= Supabase 的 id === null) */
  isFolder: boolean;
  /** ISO 時間(檔案 mtime;資料夾 null,= Supabase) */
  createdAt: string | null;
  updatedAt: string | null;
  size: number | null;
}

/**
 * 列出某資料夾的直接子項目(檔案 + 子資料夾)。dir = "" 代表 bucket 根目錄。
 * 排序:名稱位元組序(= Supabase 預設 sortBy name asc);隱藏檔與符號連結不列。資料夾不存在 → []。
 */
export async function list(
  bucket: string,
  dir: string,
  opts: { limit?: number; offset?: number; order?: "asc" | "desc" } = {},
): Promise<ListItem[]> {
  assertBucket(bucket);
  let abs: string;
  try {
    ({ abs } = await resolveObject(bucket, dir, { allowEmpty: true }));
  } catch (e) {
    if (isMediaError(e, "not_found")) return [];
    throw e;
  }
  let entries: fs.Dirent[];
  try {
    entries = await fsp.readdir(abs, { withFileTypes: true });
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR") return [];
    throw e;
  }
  const items: ListItem[] = [];
  for (const ent of entries) {
    if (ent.name.startsWith(".")) continue;
    if (ent.isDirectory()) {
      items.push({ name: ent.name, isFolder: true, createdAt: null, updatedAt: null, size: null });
    } else if (ent.isFile()) {
      const st = await lstatOrNull(path.join(abs, ent.name));
      if (!st || !st.isFile()) continue;
      const t = st.mtime.toISOString();
      items.push({ name: ent.name, isFolder: false, createdAt: t, updatedAt: t, size: st.size });
    }
    // 符號連結 / 其他型別:不列
  }
  const cmp = (a: ListItem, b: ListItem) => Buffer.compare(Buffer.from(a.name), Buffer.from(b.name));
  items.sort(opts.order === "desc" ? (a, b) => cmp(b, a) : cmp);
  const offset = Math.max(0, Math.trunc(opts.offset ?? 0));
  const limit = Math.max(0, Math.trunc(opts.limit ?? 100));
  return items.slice(offset, offset + limit);
}

/** 同 bucket 內複製;目的已存在 → exists、來源不存在 → not_found。新檔的時間 = 現在(= Supabase copy 建新物件) */
export async function copy(bucket: string, from: string, to: string): Promise<{ path: string }> {
  assertBucket(bucket);
  const src = await resolveObject(bucket, from).catch((e) => {
    throw isMediaError(e, "not_found") ? new MediaError("not_found", "Object not found") : e;
  });
  const st = await lstatOrNull(src.abs);
  if (!st || !st.isFile()) throw new MediaError("not_found", "Object not found");
  const dst = await resolveObject(bucket, to, { create: true });
  const tmp = await stagingFile();
  try {
    // 來源以 O_NOFOLLOW 開(resolveObject 之後被換成符號連結也不跟)
    const fd = await fsp.open(src.abs, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
    try {
      await fsp.writeFile(tmp, await fd.readFile(), { flag: "wx", mode: 0o640 });
    } finally {
      await fd.close();
    }
    try {
      await fsp.link(tmp, dst.abs);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "EEXIST") throw new MediaError("exists", "The resource already exists");
      throw e;
    }
  } finally {
    await fsp.rm(tmp, { force: true });
  }
  return { path: to };
}

/** 同 bucket 內搬移(不覆寫):link 新名 → unlink 舊名(原子、不會蓋掉既有目的檔);保留原檔時間 */
export async function move(bucket: string, from: string, to: string): Promise<void> {
  assertBucket(bucket);
  const src = await resolveObject(bucket, from).catch((e) => {
    throw isMediaError(e, "not_found") ? new MediaError("not_found", "Object not found") : e;
  });
  const st = await lstatOrNull(src.abs);
  if (!st || !st.isFile()) throw new MediaError("not_found", "Object not found");
  const dst = await resolveObject(bucket, to, { create: true });
  try {
    await fsp.link(src.abs, dst.abs);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "EEXIST") throw new MediaError("exists", "The resource already exists");
    throw e;
  }
  await fsp.unlink(src.abs);
  await pruneEmptyDirs(bucket, src.dir);
}

export interface OpenedObject {
  fd: fsp.FileHandle;
  size: number;
  mtime: Date;
}

/**
 * 以 O_NOFOLLOW 開啟物件(讀取用),確認是一般檔案。呼叫端負責 close(或交給 createReadStream)。
 * 不存在 / 是目錄 / 是符號連結 → not_found 或 invalid_path。
 */
export async function open(bucket: string, objectPath: string): Promise<OpenedObject> {
  const { abs } = await resolveObject(bucket, objectPath);
  let fd: fsp.FileHandle;
  try {
    fd = await fsp.open(abs, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR") throw new MediaError("not_found", "Object not found");
    if (code === "ELOOP") throw new MediaError("invalid_path", "目標是符號連結");
    throw e;
  }
  const st = await fd.stat();
  if (!st.isFile()) {
    await fd.close();
    throw new MediaError("not_found", "Object not found");
  }
  return { fd, size: st.size, mtime: st.mtime };
}

/** 讀整個物件(私有回饋圖用;≤ 10 MB) */
export async function read(bucket: string, objectPath: string): Promise<Buffer> {
  const o = await open(bucket, objectPath);
  try {
    return await o.fd.readFile();
  } finally {
    await o.fd.close();
  }
}

/** 串流讀取(start / end 含端點,同 fs.createReadStream) */
export async function openRead(bucket: string, objectPath: string, range?: { start: number; end: number }): Promise<{ stream: Readable; size: number; mtime: Date }> {
  const o = await open(bucket, objectPath);
  const stream = o.fd.createReadStream({ start: range?.start, end: range?.end, autoClose: true });
  return { stream, size: o.size, mtime: o.mtime };
}

/** 是否存在(一般檔案) */
export async function exists(bucket: string, objectPath: string): Promise<boolean> {
  try {
    const { abs } = await resolveObject(bucket, objectPath);
    const st = await lstatOrNull(abs);
    return !!st && st.isFile();
  } catch (e) {
    if (isMediaError(e, "not_found")) return false;
    throw e;
  }
}

/**
 * 公開網址:`${PUBLIC_MEDIA_BASE}${encodeURI(bucket + "/" + path)}`(PUBLIC_MEDIA_BASE 預設 `${SITE_URL}/media/`)。
 * 與 storage-js getPublicUrl 同一套 encodeURI 規則 → 非 ASCII 檔名的編碼方式與舊網址相同。
 * 私有 bucket 沒有公開網址(丟錯)。
 */
export function publicUrl(bucket: string, objectPath: string): string {
  if (!isPublicBucket(bucket)) throw new MediaError("invalid_bucket", `${bucket} 不是公開 bucket`);
  const base = mediaPublicBase();
  if (!base) throw new MediaError("config", "PUBLIC_MEDIA_BASE / SITE_URL 未設定,組不出公開網址");
  return base + encodeURI(`${bucket}/${objectPath.replace(/^\/+/, "")}`);
}

/**
 * 搬移工具用(scripts/media-import.ts):把一份既有內容原樣放進 bucket,不檢查型別 / 大小(舊檔照收),
 * 但路徑檢查、不跟隨符號連結、不覆寫(已存在 → exists)、暫存檔 + link 原子寫入都與 upload 相同。mtime 可指定(= 雲端 created_at)。
 */
export async function placeFile(bucket: string, objectPath: string, data: Buffer, opts: { mtime?: Date } = {}): Promise<void> {
  assertBucket(bucket);
  const { abs } = await resolveObject(bucket, objectPath, { create: true });
  const tmp = await stagingFile();
  try {
    await fsp.writeFile(tmp, data, { flag: "wx", mode: 0o640 });
    if (opts.mtime) await fsp.utimes(tmp, opts.mtime, opts.mtime);
    try {
      await fsp.link(tmp, abs);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "EEXIST") throw new MediaError("exists", "The resource already exists");
      throw e;
    }
  } finally {
    await fsp.rm(tmp, { force: true });
  }
}

/** 走訪整個 MEDIA_ROOT 的物件(搬移 / 核對工具用):{ bucket, path, size, mtime };不跟隨符號連結(列在 symlinks) */
export async function walkAll(root = mediaRoot()): Promise<{ objects: Array<{ bucket: string; path: string; size: number; mtime: Date }>; symlinks: string[] }> {
  const objects: Array<{ bucket: string; path: string; size: number; mtime: Date }> = [];
  const symlinks: string[] = [];
  for (const bucket of BUCKETS) {
    const base = bucketDir(bucket, root);
    const walk = async (dir: string, rel: string): Promise<void> => {
      let ents: fs.Dirent[];
      try { ents = await fsp.readdir(dir, { withFileTypes: true }); } catch { return; }
      for (const e of ents) {
        const r = rel ? `${rel}/${e.name}` : e.name;
        const a = path.join(dir, e.name);
        if (e.isSymbolicLink()) symlinks.push(`${bucket}/${r}`);
        else if (e.isDirectory()) await walk(a, r);
        else if (e.isFile()) {
          const st = await fsp.lstat(a);
          objects.push({ bucket, path: r, size: st.size, mtime: st.mtime });
        }
      }
    };
    await walk(base, "");
  }
  return { objects, symlinks };
}
