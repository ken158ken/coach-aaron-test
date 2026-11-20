/**
 * 舊 Supabase Storage 網址 → 自家 /media/ 網址的純函式改寫(資料庫無關,單元測試在 storage/__tests__)。
 *
 * 認得的舊網址(host 不分大小寫、http/https 都認):
 *   https://<ref>.supabase.co/storage/v1/<型態>/<bucket>/<路徑>[?查詢][#片段]
 *   <型態> = object/public | render/image/public | object/sign | render/image/sign | object/authenticated | render/image/authenticated | object
 * 改寫規則:
 *   - bucket 是 7 個公開 bucket 之一 → `${to}<bucket>/<路徑>`;路徑原樣保留(已是 encodeURI 形式,與新網址的編碼規則相同)
 *   - 查詢字串:保留其他參數(例如縮圖的 `?v=` 破快取),刪掉 Supabase 專用的 token / download / width / height / resize / quality / format
 *     (render/image 的縮放沒有對應功能 → 一律給原圖)
 *   - 私有 bucket(feedback-images)或不認得的 bucket、型態 → **不改**,列為殘留(要人工處理;程式本身不會產生這類網址)
 *   - 網址尾端黏到的 `.,;:!?&` 不算網址(與 utils/imageUrl.ts extractStorageUrls 同規則)
 * 反向(--reverse,退回用):`${to}<公開 bucket>/` → `https://<ref>.supabase.co/storage/v1/object/public/<bucket>/`
 */
import { ALL_IMAGE_BUCKETS } from "../../utils/imageUrl.js";

export type UrlKind = "object/public" | "render/image/public" | "object/sign" | "render/image/sign" | "object/authenticated" | "render/image/authenticated" | "object";

const KINDS: readonly UrlKind[] = ["object/public", "render/image/public", "object/sign", "render/image/sign", "object/authenticated", "render/image/authenticated", "object"];
const DROP_PARAMS = new Set(["token", "download", "width", "height", "resize", "quality", "format"]);

export interface RewriteHit {
  kind: UrlKind | "reverse";
  bucket: string;
  from: string;
  to: string | null;
  /** to === null 時:為什麼不改 */
  reason?: string;
}

export interface RewriteOptions {
  ref: string;
  /** 新前綴,結尾 `/`,例 https://aaron-coach.com/media/ */
  to: string;
  reverse?: boolean;
}

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export function validateRef(ref: string): string {
  if (!/^[a-z0-9][a-z0-9-]{2,62}$/i.test(ref)) throw new Error(`專案代號不合法:${ref}`);
  return ref.toLowerCase();
}

export function validateTarget(to: string, allowHttp = false): string {
  const u = new URL(to);
  if (u.protocol !== "https:" && !(allowHttp && u.protocol === "http:")) throw new Error(`新前綴必須是 https:${to}`);
  if (!to.endsWith("/")) throw new Error(`新前綴必須以 / 結尾:${to}`);
  if (/["'<>\\\s]/.test(to)) throw new Error(`新前綴含不允許的字元:${to}`);
  return to;
}

function oldUrlRegex(ref: string): RegExp {
  const kinds = KINDS.map((k) => esc(k)).join("|");
  return new RegExp(`https?://${esc(ref)}\\.supabase\\.co/storage/v1/(${kinds})/([^/\\s"'<>\\\\)?#]+)/([^\\s"'<>\\\\)]*)`, "gi");
}

function splitTail(rest: string): { body: string; tail: string } {
  const m = /[.,;:!?&]+$/.exec(rest);
  return m ? { body: rest.slice(0, m.index), tail: m[0] } : { body: rest, tail: "" };
}

function filterQuery(q: string): string {
  if (!q) return "";
  const kept = q.split("&").filter((kv) => kv && !DROP_PARAMS.has(decodeURIComponentSafe(kv.split("=")[0]).toLowerCase()));
  return kept.length ? `?${kept.join("&")}` : "";
}

function decodeURIComponentSafe(s: string): string {
  try { return decodeURIComponent(s); } catch { return s; }
}

/** 改寫一段文字;回傳新文字與每一個命中的網址 */
export function rewriteText(text: string, opts: RewriteOptions): { out: string; hits: RewriteHit[] } {
  const ref = validateRef(opts.ref);
  const hits: RewriteHit[] = [];
  if (opts.reverse) {
    const re = new RegExp(`${esc(opts.to)}(${ALL_IMAGE_BUCKETS.map(esc).join("|")})/`, "g");
    const out = text.replace(re, (m, bucket: string) => {
      const to = `https://${ref}.supabase.co/storage/v1/object/public/${bucket}/`;
      hits.push({ kind: "reverse", bucket, from: m, to });
      return to;
    });
    return { out, hits };
  }
  const out = text.replace(oldUrlRegex(ref), (m: string, kindRaw: string, bucket: string, restRaw: string) => {
    const { body, tail } = splitTail(restRaw);
    const kind = kindRaw.toLowerCase() as UrlKind;
    const from = m.slice(0, m.length - tail.length);
    const qi = body.search(/[?#]/);
    const objPath = qi >= 0 ? body.slice(0, qi) : body;
    const after = qi >= 0 ? body.slice(qi) : "";
    const hashAt = after.indexOf("#");
    const query = after.startsWith("?") ? (hashAt >= 0 ? after.slice(1, hashAt) : after.slice(1)) : "";
    const frag = hashAt >= 0 ? after.slice(hashAt) : "";
    if (!(ALL_IMAGE_BUCKETS as readonly string[]).includes(bucket)) {
      hits.push({ kind, bucket, from, to: null, reason: bucket === "feedback-images" ? "私有 bucket(只能經驗身分路由讀取,不可改成公開網址)" : "不認得的 bucket" });
      return m;
    }
    if (!objPath) {
      hits.push({ kind, bucket, from, to: null, reason: "沒有物件路徑" });
      return m;
    }
    const to = `${opts.to}${bucket}/${objPath}${filterQuery(query)}${frag}`;
    hits.push({ kind, bucket, from, to });
    return to + tail;
  });
  return { out, hits };
}
