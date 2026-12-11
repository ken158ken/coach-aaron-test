/**
 * ThemeSwapIcon - 日夜切換圖示（DaisyUI `swap swap-rotate`）
 * @module components/ui/ThemeSwapIcon
 *
 * 只負責圖示：太陽 / 月亮疊在同一格，`isDark` 變動時旋轉交換。
 * 外層按鈕（onClick、aria-label）仍由呼叫端負責，所以不影響既有的
 * data-tour 錨點與點擊行為。
 *
 * - 深色模式顯示太陽（= 按下去切到淺色），淺色模式顯示月亮，與原本一致
 * - SSR：ThemeContext 初值固定 dark → server/client 首次 render 相同，不會 mismatch
 * - DaisyUI 的 swap transition 已包在 prefers-reduced-motion: no-preference 裡，
 *   減少動態時直接瞬間切換
 */

import React from 'react';

const SUN_PATH =
  'M12 3v1m0 16v1m9-9h-1M4 12H3m15.364 6.364l-.707-.707M6.343 6.343l-.707-.707m12.728 0l-.707.707M6.343 17.657l-.707.707M16 12a4 4 0 11-8 0 4 4 0 018 0z';
const MOON_PATH =
  'M20.354 15.354A9 9 0 018.646 3.646 9.003 9.003 0 0012 21a9.003 9.003 0 008.354-5.646z';

interface ThemeSwapIconProps {
  isDark: boolean;
  /** 套在兩個 svg 上的尺寸 class */
  iconClassName?: string;
  className?: string;
}

const ThemeSwapIcon: React.FC<ThemeSwapIconProps> = ({
  isDark,
  iconClassName = 'w-4 h-4',
  className = '',
}) => (
  <span
    aria-hidden="true"
    className={`swap swap-rotate ${isDark ? 'swap-active' : ''} ${className}`}
  >
    {/* swap-on：isDark 時顯示太陽 */}
    <svg className={`swap-on ${iconClassName}`} fill="none" stroke="currentColor" viewBox="0 0 24 24">
      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d={SUN_PATH} />
    </svg>
    {/* swap-off：淺色時顯示月亮 */}
    <svg className={`swap-off ${iconClassName}`} fill="none" stroke="currentColor" viewBox="0 0 24 24">
      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d={MOON_PATH} />
    </svg>
  </span>
);

export default ThemeSwapIcon;
