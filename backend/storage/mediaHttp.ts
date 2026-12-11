/**
 * @fileoverview 公開檔供應:`GET|HEAD /media/<公開 bucket>/<物件路徑>`(plans/66 §A.5)
 *
 * 純 node:http 介面 `(req, res, next?)`,不依賴 Express / db / supabase → 部署 adapter(~/aaron-coach/server/index.mjs)
 * 可以直接 `import { createMediaHandler } from "<backend/dist>/storage/mediaHttp.js"` 掛在 `/media`,
 * backend 因缺環境變數停用時圖片照樣能供應。backend/index.ts 也掛同一支(本機開發 / 對照測試)。
 *
 * 規則:
 *   - 只供應 7 個公開 bucket;`feedback-images`(私有)與任何其他名稱一律 404(不透露存在與否)。
 *   - 物件路徑:逐段 decodeURIComponent 後用 mediaStore 同一套檢查(擋 `..`、絕對路徑、NUL、反斜線、隱藏檔、過長);
 *     不跟隨符號連結(mediaStore.open = 逐層 lstat + O_NOFOLLOW);目錄不可列舉(目錄 → 404)。
 *   - Content-Type 只由副檔名白名單決定(webp / jpg / jpeg / png / gif / avif),**不信任上傳時宣稱的型別**;
 *     白名單外(含 svg / html)→ 404。每個回應都帶 `X-Content-Type-Options: nosniff` 與
 *     `Content-Security-Policy: default-src 'none'; sandbox`(就算有人把 HTML 偽裝成 .png 上傳,瀏覽器也不會當頁面執行)。
 *   - 快取:檔名含時間戳 + 亂數且上傳不覆寫 → `public, max-age=31536000, immutable`;
 *       chat-images → `public, max-age=604800`(= 原上傳設定,7 天 TTL);
 *       thumbnails 的 `{video_id}.webp` 會被覆用(網址帶 `?v=` 破快取)→ 有 `v` 參數才 immutable,沒有 → `public, max-age=300`;
 *       404 → `public, max-age=60`。
 *   - 條件請求:ETag(弱,size + mtime)、Last-Modified;If-None-Match / If-Modified-Since → 304。
 *   - Range:單一範圍 `bytes=a-b` / `a-` / `-n` → 206;無法滿足 → 416;多重範圍 → 忽略、回整檔 200(RFC 9110 允許);
 *     If-Range 不符 → 整檔。
 *   - 只接受 GET / HEAD(其他 405)。
 *   - 縮圖變體(2026-12-11,PageSpeed「適當調整圖片大小」):`?w=<寬>`,寬度只接受 RESIZE_WIDTHS 白名單
 *     (其他值 → 忽略參數、回原檔,避免被任意寬度打爆 CPU / 快取)。只處理 webp / jpg / jpeg / png;
 *     輸出一律 WebP(不放大;原圖比要求的窄 → 回原檔)。結果放程序內 LRU(上限 RESIZE_CACHE_BYTES),
 *     鍵含原檔 size + mtime(檔案換了自然失效)。Cache-Control 與原檔相同規則,另加 `Vary: Accept` 不需要
 *     (WebP 現代瀏覽器全支援,不做內容協商)。Range / 條件請求照常(ETag 另含寬度)。
 *
 * @module storage/mediaHttp
 */

import type { IncomingMessage, ServerResponse } from "node:http";
import { IMAGE_BUCKETS } from "../utils/imageUrl.js";
import { isMediaError, isPublicBucket, mimeForPath, objectPathProblem, openRead, open as openObject } from "./mediaStore.js";

export const MEDIA_CSP = "default-src 'none'; sandbox";
export const CACHE_IMMUTABLE = "public, max-age=31536000, immutable";
export const CACHE_CHAT = "public, max-age=604800";
export const CACHE_REUSED_NAME = "public, max-age=300";
export const CACHE_NOT_FOUND = "public, max-age=60";

type Next = (err?: unknown) => void;

/** `?w=` 允許的寬度(前端 srcset 只會產生這幾個) */
export const RESIZE_WIDTHS: readonly number[] = [320, 480, 640, 960, 1280];
const RESIZABLE = new Set(["image/webp", "image/jpeg", "image/png"]);
const RESIZE_CACHE_BYTES = 64 * 1024 * 1024;
const resizeCache = new Map<string, Buffer>();
let resizeCacheBytes = 0;
function cacheGet(key: string): Buffer | undefined {
  const v = resizeCache.get(key);
  if (v) { resizeCache.delete(key); resizeCache.set(key, v); } // LRU:最近使用移到尾端
  return v;
}
function cachePut(key: string, buf: Buffer): void {
  if (buf.length > RESIZE_CACHE_BYTES / 8) return;
  resizeCache.set(key, buf);
  resizeCacheBytes += buf.length;
  while (resizeCacheBytes > RESIZE_CACHE_BYTES) {
    const [k, v] = resizeCache.entries().next().value as [string, Buffer];
    resizeCache.delete(k);
    resizeCacheBytes -= v.length;
  }
}
/** 只給測試:清快取 */
export function _clearResizeCache(): void { resizeCache.clear(); resizeCacheBytes = 0; }

/** 讀整檔 → sharp 縮到 width(不放大)→ WebP;原圖不比 width 寬 → null(呼叫端回原檔) */
async function resizeToWebp(bucket: string, objectPath: string, width: number): Promise<Buffer | null> {
  const { stream } = await openRead(bucket, objectPath);
  const chunks: Buffer[] = [];
  for await (const c of stream) chunks.push(c as Buffer);
  const input = Buffer.concat(chunks);
  const { default: sharp } = await import("sharp");
  const img = sharp(input, { failOn: "error", limitInputPixels: 40_000_000 });
  const meta = await img.metadata();
  if (!meta.width || meta.width <= width) return null;
  return img.rotate().resize({ width, withoutEnlargement: true }).webp({ quality: 78 }).toBuffer();
}

function baseHeaders(res: ServerResponse): void {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Content-Security-Policy", MEDIA_CSP);
}

function sendText(res: ServerResponse, status: number, text: string, cache: string, head: boolean, extra: Record<string, string> = {}): void {
  baseHeaders(res);
  res.statusCode = status;
  res.setHeader("Content-Type", "text/plain; charset=utf-8");
  res.setHeader("Cache-Control", cache);
  for (const [k, v] of Object.entries(extra)) res.setHeader(k, v);
  const body = Buffer.from(text, "utf8");
  res.setHeader("Content-Length", String(body.length));
  res.end(head ? undefined : body);
}

const notFound = (res: ServerResponse, head: boolean) => sendText(res, 404, "Not Found", CACHE_NOT_FOUND, head);

/** 解析 `/<bucket>/<path>`(已去掉掛載前綴 /media);不合法 → null */
export function parseMediaPath(rawUrl: string): { bucket: string; path: string; query: URLSearchParams } | null {
  const q = rawUrl.indexOf("?");
  const pathname = q >= 0 ? rawUrl.slice(0, q) : rawUrl;
  const query = new URLSearchParams(q >= 0 ? rawUrl.slice(q + 1) : "");
  if (!pathname.startsWith("/")) return null;
  const rawSegs = pathname.slice(1).split("/");
  if (rawSegs.length < 2) return null;
  const segs: string[] = [];
  for (const raw of rawSegs) {
    let s: string;
    try {
      s = decodeURIComponent(raw);
    } catch {
      return null;
    }
    // 編碼過的 / 或 \ 不准(%2F、%5C):一個 URL 段只能對應一個路徑段
    if (s.includes("/") || s.includes("\\")) return null;
    segs.push(s);
  }
  const [bucket, ...rest] = segs;
  const objectPath = rest.join("/");
  if (objectPathProblem(objectPath)) return null;
  return { bucket, path: objectPath, query };
}

function cacheControlFor(bucket: string, query: URLSearchParams): string {
  if (bucket === IMAGE_BUCKETS.CHAT) return CACHE_CHAT;
  if (bucket === IMAGE_BUCKETS.VIDEO && !query.has("v")) return CACHE_REUSED_NAME;
  return CACHE_IMMUTABLE;
}

function etagOf(size: number, mtime: Date): string {
  return `W/"${size.toString(16)}-${Math.floor(mtime.getTime()).toString(16)}"`;
}

/** If-None-Match 是否命中(弱比對) */
function etagMatches(header: string, etag: string): boolean {
  if (header.trim() === "*") return true;
  const strip = (t: string) => t.trim().replace(/^W\//, "");
  return header.split(",").some((t) => strip(t) === strip(etag));
}

/** 單一 Range;null = 不處理(回整檔);"unsatisfiable" = 416 */
export function parseRange(header: string | undefined, size: number): { start: number; end: number } | null | "unsatisfiable" {
  if (!header) return null;
  const m = /^bytes=([^,]*)$/.exec(header.trim());
  if (!m) return null; // 多重範圍或其他單位 → 忽略
  const spec = m[1].trim();
  const mm = /^(\d*)-(\d*)$/.exec(spec);
  if (!mm || (mm[1] === "" && mm[2] === "")) return null;
  let start: number;
  let end: number;
  if (mm[1] === "") {
    const n = Number(mm[2]);
    if (n === 0) return "unsatisfiable";
    start = Math.max(0, size - n);
    end = size - 1;
  } else {
    start = Number(mm[1]);
    end = mm[2] === "" ? size - 1 : Math.min(Number(mm[2]), size - 1);
    if (mm[2] !== "" && Number(mm[2]) < start) return null; // 語法錯 → 忽略
  }
  if (start >= size || size === 0) return "unsatisfiable";
  return { start, end };
}

export interface MediaHandlerOptions {
  /** 只給測試:自訂 log(預設 console.error JSON) */
  onError?: (err: unknown, path: string) => void;
}

/**
 * 建立 `/media` 的處理函式。req.url 必須是掛載點之後的部分(`/<bucket>/<path>?…`;Express app.use("/media", h) 會自動去掉前綴)。
 * MEDIA_ROOT 在每次請求時讀(storage/mediaStore.ts)。
 */
export function createMediaHandler(opts: MediaHandlerOptions = {}) {
  const logError = opts.onError ?? ((err: unknown, p: string) =>
    console.error(JSON.stringify({ t: new Date().toISOString(), level: "error", msg: "media 供應失敗", path: p, error: (err as Error)?.message })));

  return async function mediaHandler(req: IncomingMessage, res: ServerResponse, _next?: Next): Promise<void> {
    const method = req.method || "GET";
    const head = method === "HEAD";
    if (method !== "GET" && !head) {
      sendText(res, 405, "Method Not Allowed", "no-store", false, { Allow: "GET, HEAD" });
      return;
    }
    const parsed = parseMediaPath(req.url || "/");
    if (!parsed || !isPublicBucket(parsed.bucket)) return notFound(res, head);
    const mime = mimeForPath(parsed.path);
    if (!mime) return notFound(res, head);

    let size: number;
    let mtime: Date;
    try {
      // 先開檔拿 size / mtime(O_NOFOLLOW + 一般檔案檢查),條件請求 / Range 判斷完才串流
      const o = await openObject(parsed.bucket, parsed.path);
      size = o.size;
      mtime = o.mtime;
      await o.fd.close();
    } catch (e) {
      if (isMediaError(e, "not_found") || isMediaError(e, "invalid_path") || isMediaError(e, "invalid_bucket")) return notFound(res, head);
      logError(e, req.url || "");
      sendText(res, 500, "Internal Server Error", "no-store", head);
      return;
    }

    // 縮圖變體(?w=):只有白名單寬度 + 可縮的格式才處理;縮不了(原圖較窄)→ 照常回原檔
    const wParam = Number(parsed.query.get("w"));
    if (RESIZE_WIDTHS.includes(wParam) && RESIZABLE.has(mime)) {
      const key = `${parsed.bucket}/${parsed.path}|${size}|${mtime.getTime()}|${wParam}`;
      let buf: Buffer | null | undefined = cacheGet(key);
      if (!buf) {
        try {
          buf = await resizeToWebp(parsed.bucket, parsed.path, wParam);
        } catch (e) {
          if (isMediaError(e)) return notFound(res, head);
          logError(e, req.url || "");
          buf = null; // 壞圖 / sharp 失敗 → 回原檔,不要讓整張圖消失
        }
        if (buf) cachePut(key, buf);
      }
      if (buf) {
        const vEtag = `W/"${size.toString(16)}-${Math.floor(mtime.getTime()).toString(16)}-w${wParam}"`;
        baseHeaders(res);
        res.setHeader("Content-Type", "image/webp");
        res.setHeader("Cache-Control", cacheControlFor(parsed.bucket, parsed.query));
        res.setHeader("ETag", vEtag);
        res.setHeader("Last-Modified", new Date(Math.floor(mtime.getTime() / 1000) * 1000).toUTCString());
        const inmV = req.headers["if-none-match"];
        if (typeof inmV === "string" && etagMatches(inmV, vEtag)) {
          res.statusCode = 304;
          res.removeHeader("Content-Type");
          res.end();
          return;
        }
        res.statusCode = 200;
        res.setHeader("Content-Length", String(buf.length));
        res.end(head ? undefined : buf);
        return;
      }
    }

    const etag = etagOf(size, mtime);
    const lastModified = new Date(Math.floor(mtime.getTime() / 1000) * 1000).toUTCString();
    baseHeaders(res);
    res.setHeader("Content-Type", mime);
    res.setHeader("Cache-Control", cacheControlFor(parsed.bucket, parsed.query));
    res.setHeader("ETag", etag);
    res.setHeader("Last-Modified", lastModified);
    res.setHeader("Accept-Ranges", "bytes");

    // 條件請求(RFC 9110 §13.2.2:有 If-None-Match 就不看 If-Modified-Since)
    const inm = req.headers["if-none-match"];
    const ims = req.headers["if-modified-since"];
    let notModified = false;
    if (typeof inm === "string") notModified = etagMatches(inm, etag);
    else if (typeof ims === "string") {
      const t = Date.parse(ims);
      notModified = !Number.isNaN(t) && Math.floor(mtime.getTime() / 1000) * 1000 <= t;
    }
    if (notModified) {
      res.statusCode = 304;
      res.removeHeader("Content-Type");
      res.end();
      return;
    }

    // Range(If-Range 不符 → 整檔)
    let range = parseRange(typeof req.headers.range === "string" ? req.headers.range : undefined, size);
    const ifRange = req.headers["if-range"];
    if (range && typeof ifRange === "string") {
      const ok = ifRange.startsWith('"') || ifRange.startsWith("W/") ? false /* 弱 ETag 不可用於 If-Range */ : Date.parse(ifRange) >= Math.floor(mtime.getTime() / 1000) * 1000;
      if (!ok) range = null;
    }
    if (range === "unsatisfiable") {
      res.setHeader("Content-Range", `bytes */${size}`);
      sendText(res, 416, "Range Not Satisfiable", "no-store", head);
      return;
    }

    const start = range ? range.start : 0;
    const end = range ? range.end : size - 1;
    res.statusCode = range ? 206 : 200;
    if (range) res.setHeader("Content-Range", `bytes ${start}-${end}/${size}`);
    res.setHeader("Content-Length", String(size === 0 ? 0 : end - start + 1));
    if (head || size === 0) {
      res.end();
      return;
    }
    try {
      const { stream } = await openRead(parsed.bucket, parsed.path, { start, end });
      stream.on("error", (e) => {
        logError(e, req.url || "");
        res.destroy(e as Error);
      });
      res.on("close", () => stream.destroy());
      stream.pipe(res);
    } catch (e) {
      // 檔案在 stat 之後被刪掉 / 換掉
      if (!res.headersSent) {
        res.removeHeader("Content-Range");
        res.removeHeader("ETag");
        res.removeHeader("Last-Modified");
        res.removeHeader("Accept-Ranges");
        if (isMediaError(e)) return notFound(res, head);
        logError(e, req.url || "");
        sendText(res, 500, "Internal Server Error", "no-store", head);
      } else {
        res.destroy();
      }
    }
  };
}
