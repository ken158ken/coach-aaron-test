/**
 * 圖片網址驗證 — 前端唯一實作
 * @module lib/imageUrl
 *
 * @description
 * 全站圖片欄位只接受兩種來源：
 *   1. Cloudinary（不限帳號）— 只驗證與引用，程式無法刪除遠端資產
 *   2. 自家檔案公開網址 — 由後端 /api/uploads/* 上傳產生：
 *        `${VITE_SITE_URL}/media/<bucket>/<路徑>`(例 https://aaron-coach.com/media/course-images/12/cover_….webp)
 *      過渡期(資料庫內容還沒改寫成新網址之前)也認舊的 `https://<ref>.supabase.co/storage/v1/object/public/<bucket>/…`
 *
 * ⚠️ 這是前端唯一一份驗證實作。新增圖片欄位請 import 這裡，
 *    不要再各自寫一份 regex（歷史上散落 8 份，行為互相矛盾造成存檔失敗）。
 *    後端對應實作在 `backend/utils/imageUrl.ts`，兩邊規則必須一致。
 */

/** Cloudinary 網址前綴（不限帳號，業主可用任何 Cloudinary 帳號的圖） */
export const CLOUDINARY_PREFIX = "https://res.cloudinary.com/";

/**
 * 自管 bucket 清單(與 backend/utils/imageUrl.ts 的 bucket 註冊表對齊),
 * 避免前端放行了外站/未管理 bucket 的網址、到後端才被 400 擋下。
 */
const OWN_BUCKETS = "(thumbnails|course-images|lesson-thumbnails|article-images|content-images|lp-images|chat-images)";

/** 網站根網址(與 SEOHead 相同的來源);新的自家檔案網址 = `${SITE_ORIGIN}/media/<bucket>/…` */
const SITE_ORIGIN = String(import.meta.env?.VITE_SITE_URL || "https://aaron-coach.com").replace(/\/+$/, "");

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** 新格式:本站 /media/ 底下的自管 bucket(絕對網址) */
const MEDIA_PUBLIC_PATTERN = new RegExp(`^${escapeRe(SITE_ORIGIN)}/media/${OWN_BUCKETS}/.+`, "i");

/**
 * 舊格式(過渡期):Supabase Storage 公開物件網址。
 * 何時可刪:切換日 `cutover.sh` 的 residual 步驟確認資料庫 0 個 supabase.co、`media-import check` 0 缺之後,
 * 這個正規式就不會再命中任何資料庫內容 → 下一次前端改版時刪掉(連同 backend/utils/imageUrl.ts 的 LEGACY_STORAGE_PUBLIC_BASE)。
 * 最晚在 Supabase 專案刪除(切換後約 30 天,plans/66 §C.3)時一併刪。
 */
const LEGACY_SUPABASE_PUBLIC_PATTERN = new RegExp(
  `^https://[a-z0-9-]+\\.supabase\\.co/storage/v1/object/public/${OWN_BUCKETS}/.+`,
  "i",
);

/** 允許上傳的 MIME 類型（與後端 multer fileFilter 對齊） */
export const ACCEPTED_IMAGE_TYPES = [
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/gif",
  "image/avif",
] as const;

/** `<input accept>` 用字串 */
export const ACCEPT_ATTR = ACCEPTED_IMAGE_TYPES.join(",");

/** 單檔大小上限（5MB，與後端 multer limits 對齊） */
export const MAX_IMAGE_BYTES = 5 * 1024 * 1024;

/** 是否為本站 Cloudinary 網址 */
export function isCloudinaryUrl(url: string): boolean {
  return typeof url === "string" && url.trim().startsWith(CLOUDINARY_PREFIX);
}

/** 是否為自家檔案公開網址(新格式 /media/;過渡期也認舊 Supabase 網址) */
export function isOwnStorageUrl(url: string): boolean {
  if (typeof url !== "string") return false;
  const u = url.trim();
  return MEDIA_PUBLIC_PATTERN.test(u) || LEGACY_SUPABASE_PUBLIC_PATTERN.test(u);
}

/**
 * 是否為站內相對路徑（例如 `/images/coach-aaron.jpg`）。
 * 明確排除 protocol-relative（`//evil.com/x.jpg`）。與後端規則一致。
 */
export function isSiteRelativeImagePath(url: string): boolean {
  return typeof url === "string" && /^\/(?!\/)/.test(url.trim());
}

/**
 * 圖片欄位是否可存檔。
 * 空字串視為合法（代表「未設定」，欄位非必填時由呼叫端自行擋）。
 */
export function isAllowedImageUrl(url: string | null | undefined): boolean {
  if (url === null || url === undefined) return true;
  const trimmed = url.trim();
  if (trimmed === "") return true;
  return (
    isCloudinaryUrl(trimmed) ||
    isOwnStorageUrl(trimmed) ||
    isSiteRelativeImagePath(trimmed)
  );
}

/**
 * 取得不合法圖片網址的繁中錯誤訊息；合法時回 null。
 * @param label 欄位名稱，用來組出「封面縮圖 必須…」這種訊息
 */
export function imageUrlError(
  url: string | null | undefined,
  label = "圖片",
): string | null {
  if (isAllowedImageUrl(url)) return null;
  return `${label}網址不合法：請使用「上傳圖片」，或貼上以 ${CLOUDINARY_PREFIX} 開頭的 Cloudinary 網址。`;
}

/** 檔案本身是否可上傳；不合法回繁中原因，合法回 null */
export function validateImageFile(file: File): string | null {
  if (!ACCEPTED_IMAGE_TYPES.includes(file.type as (typeof ACCEPTED_IMAGE_TYPES)[number])) {
    return "檔案格式不支援，請選擇 JPG / PNG / WebP / GIF / AVIF 圖片。";
  }
  if (file.size > MAX_IMAGE_BYTES) {
    const mb = (file.size / 1024 / 1024).toFixed(1);
    return `檔案太大（${mb} MB），請壓縮到 5 MB 以內再上傳。`;
  }
  return null;
}

/** 後端 /media 的 `?w=` 白名單寬度(backend/storage/mediaHttp.ts RESIZE_WIDTHS,兩邊必須一致) */
export const MEDIA_RESIZE_WIDTHS = [320, 480, 640, 960, 1280] as const;

/**
 * 本站 /media 圖片的 srcset(後端依 `?w=` 即時縮成 WebP、程序內快取、CF 邊緣快取)。
 * 不是本站 /media 的圖(Cloudinary、外站、站內靜態檔)或非點陣格式 → undefined(照舊只用 src)。
 * 原圖比某個寬度窄時,後端直接回原檔,所以 srcset 列滿全部寬度也安全。
 *
 * @example <img src={url} srcSet={mediaSrcSet(url)} sizes="(min-width: 1024px) 33vw, 100vw" />
 */
export function mediaSrcSet(url: string | null | undefined): string | undefined {
  if (typeof url !== "string") return undefined;
  const u = url.trim();
  const isOwn = MEDIA_PUBLIC_PATTERN.test(u) || /^\/media\//.test(u);
  if (!isOwn) return undefined;
  const pathPart = u.split(/[?#]/)[0];
  if (!/\.(webp|jpe?g|png)$/i.test(pathPart)) return undefined;
  const sep = u.includes("?") ? "&" : "?";
  return MEDIA_RESIZE_WIDTHS.map((w) => `${u}${sep}w=${w} ${w}w`).join(", ");
}
