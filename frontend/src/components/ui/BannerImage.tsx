/**
 * 詳情頁頂部滿版 Banner 的背景圖（文章 / 課程共用）
 *
 * 原本用 CSS `background: url(...) center/cover`：
 *   1. 瀏覽器要等 CSS 套用、版面算完才開始抓圖，PageSpeed「LCP 要求探索」扣分；
 *   2. 只能抓原圖（無法 srcset），手機下載桌機尺寸。
 * 改成真正的 <img>（fetchpriority=high + srcset），外觀不變：object-cover 置中，
 * 漸層疊在圖上（與原本 background 的第一層相同）。沒有圖 → 交給呼叫端的 banner-fallback。
 */
import React from "react";
import { mediaSrcSet } from "@/lib/imageUrl";

interface BannerImageProps {
  /** 圖片網址；空值 → 只輸出 fallback 容器 */
  url?: string | null;
  /** 疊在圖上的漸層（CSS background 值） */
  overlay: string;
}

const BannerImage: React.FC<BannerImageProps> = ({ url, overlay }) => (
  <div className={`absolute inset-0 -z-10${url ? " overflow-hidden" : " banner-fallback"}`}>
    {url && (
      <>
        <img
          src={url}
          srcSet={mediaSrcSet(url)}
          sizes="100vw"
          alt=""
          aria-hidden="true"
          decoding="async"
          {...{ fetchpriority: "high" }}
          className="absolute inset-0 h-full w-full object-cover object-center"
        />
        <div className="absolute inset-0" style={{ background: overlay }} />
      </>
    )}
  </div>
);

export default BannerImage;
