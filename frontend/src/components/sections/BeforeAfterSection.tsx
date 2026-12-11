/**
 * BeforeAfterSection - 學員 Before / After 對比（DaisyUI `diff`）
 * @module components/sections/BeforeAfterSection
 *
 * ⚠️ 目前沒有任何真實的學員對比照，所以**沒有資料就完全不渲染**（回傳 null，
 *    不佔版面、不產生 CLS）。絕不放示意照或編造的成果數字。
 *
 * 資料來源：site_content（公開 `GET /api/content`，與其他首頁區塊共用
 * useSiteContent 的模組快取，不會多打一支 API；首頁 SSR 也會預抓同一份）。
 * 客戶要啟用時，在 site_content 新增：
 *   - `before_after_items`（必填，JSON 陣列）：
 *       [{ "before": "<圖片網址>", "after": "<圖片網址>", "caption": "說明（選填）" }]
 *   - `before_after_title`（選填）：區塊標題；沒填就只顯示 Before / After 小標
 *
 * 互動：左右拖曳中間把手比對前後（DaisyUI diff 原生，純 CSS resize，不需 JS）。
 * 圖片一律 loading="lazy" + 固定 aspect 比例，避免版面跳動。
 */

import React from 'react';
import { useSiteContent } from '@/hooks/useSiteContent';

export interface BeforeAfterItem {
  before: string;
  after: string;
  caption?: string;
}

/** 只收兩張圖都是 http(s) 或站內路徑的項目，其餘丟掉 */
const isValidItem = (v: unknown): v is BeforeAfterItem => {
  if (!v || typeof v !== 'object') return false;
  const o = v as Record<string, unknown>;
  const ok = (u: unknown) =>
    typeof u === 'string' && /^(https?:\/\/|\/)[^\s"'<>]+$/.test(u.trim());
  return ok(o.before) && ok(o.after);
};

const BeforeAfterSection: React.FC = () => {
  const { get, getArray } = useSiteContent();
  const items = getArray<unknown>('before_after_items', []).filter(isValidItem).slice(0, 6);
  if (items.length === 0) return null;

  const title = get('before_after_title', '');

  return (
    <section className="py-16 sm:py-20 px-4">
      <div className="text-center mb-10 sm:mb-12">
        <span className="text-gold text-xs uppercase tracking-widest">Before / After</span>
        {title && (
          <h2 className="mt-2 text-2xl sm:text-3xl font-light text-white/90">{title}</h2>
        )}
      </div>

      <div
        className={`mx-auto grid gap-6 sm:gap-8 ${
          items.length > 1 ? 'max-w-3xl sm:grid-cols-2' : 'max-w-sm'
        }`}
      >
        {items.map((item, i) => (
          <figure key={`${item.before}-${i}`} className="space-y-3">
            {/* DaisyUI diff：item-1 = 左側（Before），item-2 = 右側（After），中間把手可拖曳 */}
            <div
              className="diff aspect-3/4 rounded-xl border border-luxe-gold/20 overflow-hidden"
              tabIndex={0}
            >
              <div className="diff-item-1" role="img" tabIndex={0} aria-label="Before">
                <img src={item.before} alt="" loading="lazy" decoding="async" />
              </div>
              <div className="diff-item-2" role="img" aria-label="After">
                <img src={item.after} alt="" loading="lazy" decoding="async" />
              </div>
              <div className="diff-resizer" />
              {/* 角標：純裝飾，不擋拖曳 */}
              <span className="pointer-events-none absolute z-3 left-3 top-3 px-2 py-0.5 rounded-full bg-black/55 text-[#fff] text-[10px] tracking-widest uppercase">
                Before
              </span>
              <span className="pointer-events-none absolute z-3 right-3 top-3 px-2 py-0.5 rounded-full bg-black/55 text-[#fff] text-[10px] tracking-widest uppercase">
                After
              </span>
            </div>
            {item.caption && (
              <figcaption className="text-center text-sm text-white/55">
                {item.caption}
              </figcaption>
            )}
          </figure>
        ))}
      </div>
    </section>
  );
};

export default BeforeAfterSection;
