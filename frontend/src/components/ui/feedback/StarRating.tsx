/**
 * StarRating - DaisyUI `rating` 星等（金色，支援半顆星）
 * @module components/ui/feedback/StarRating
 *
 * 兩種用法：
 *   - 顯示：只給 `value`（可帶小數，`half` 時四捨五入到 0.5）
 *   - 輸入：再給 `onChange` + `name`，改用 radio（鍵盤可操作，DaisyUI 原生樣式）
 *
 * 星星的放大彈跳動畫由 DaisyUI 內建，且它自己已包在
 * `prefers-reduced-motion: no-preference` 裡；顏色見 styles/fx.css `.fx-rating`。
 */

import React from 'react';

type Size = 'xs' | 'sm' | 'md' | 'lg';

interface StarRatingProps {
  /** 目前分數（0 ~ max） */
  value: number;
  max?: number;
  size?: Size;
  /** 顯示模式是否以半顆星呈現（輸入模式一律整顆） */
  half?: boolean;
  /** 整組的無障礙名稱（例如「評分 4.5 / 5」） */
  label: string;
  /** 有給就變成可點選的輸入模式 */
  onChange?: (value: number) => void;
  /** 輸入模式的 radio name（同頁多組時要唯一） */
  name?: string;
  disabled?: boolean;
  /** 每顆星的 title（例如未登入提示）；預設「n ★」 */
  itemTitle?: (n: number) => string;
  className?: string;
}

const SIZE_CLASS: Record<Size, string> = {
  xs: 'rating-xs',
  sm: 'rating-sm',
  md: 'rating-md',
  lg: 'rating-lg',
};

const StarRating: React.FC<StarRatingProps> = ({
  value,
  max = 5,
  size = 'sm',
  half = false,
  label,
  onChange,
  name,
  disabled = false,
  itemTitle,
  className = '',
}) => {
  const base = `rating fx-rating ${SIZE_CLASS[size]}`;

  // ── 輸入模式 ──
  if (onChange) {
    return (
      <div className={`${base} ${className}`} role="radiogroup" aria-label={label}>
        {Array.from({ length: max }, (_, i) => i + 1).map((n) => (
          <input
            key={n}
            type="radio"
            name={name}
            className={`mask mask-star-2 ${disabled ? 'cursor-not-allowed' : ''}`}
            aria-label={`${n} ★`}
            title={itemTitle ? itemTitle(n) : `${n} ★`}
            checked={Math.round(value) === n}
            disabled={disabled}
            onChange={() => onChange(n)}
          />
        ))}
      </div>
    );
  }

  // ── 顯示模式 ──
  const steps = half ? max * 2 : max;
  const filled = Math.max(
    0,
    Math.min(steps, Math.round(half ? value * 2 : value))
  );
  return (
    <div
      className={`${base} ${half ? 'rating-half' : ''} ${className}`}
      role="img"
      aria-label={label}
    >
      {Array.from({ length: steps }, (_, i) => i + 1).map((n) => (
        <div
          key={n}
          aria-hidden="true"
          className={`mask mask-star-2 ${half ? (n % 2 ? 'mask-half-1' : 'mask-half-2') : ''}`}
          // DaisyUI：aria-current 的那一格與它之前的都會亮
          aria-current={n === filled ? 'true' : undefined}
        />
      ))}
    </div>
  );
};

export default StarRating;
