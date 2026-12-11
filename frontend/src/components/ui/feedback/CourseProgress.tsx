/**
 * CourseProgress - 課程完成度進度條（DaisyUI `progress`）
 * @module components/ui/feedback/CourseProgress
 *
 * - 給 `completed` + `total` → 顯示「已完成 N / M 堂」與百分比
 * - 只給 `percent` → 只顯示百分比（給沒有堂數資料的地方用）
 * - SSR / 首次 render 直接是最終值（不會先輸出 0%）；mount 後若使用者沒有要求
 *   減少動態，才用 rAF 從 0 補一段 0.7s 的填滿動畫（只改 <progress> 的 value，
 *   不觸發 layout）。用 useLayoutEffect 在繪製前歸零，畫面不會閃一下滿格。
 */

import React, { useEffect, useLayoutEffect, useState } from 'react';

/** server 端沒有 layout effect，避免 React SSR 警告 */
const useIsoLayoutEffect = typeof window !== 'undefined' ? useLayoutEffect : useEffect;

interface CourseProgressProps {
  completed?: number;
  total?: number;
  /** 沒有堂數時直接給百分比（0~100） */
  percent?: number;
  /** 「已完成 {done} / {total} 堂」這類字串；{done} {total} 會被替換。沒給就只顯示數字 */
  labelTemplate?: string;
  /** 是否在右側顯示百分比 */
  showPercent?: boolean;
  className?: string;
}

const clamp = (n: number) => Math.max(0, Math.min(100, n));

const CourseProgress: React.FC<CourseProgressProps> = ({
  completed,
  total,
  percent,
  labelTemplate,
  showPercent = true,
  className = '',
}) => {
  const hasCount = typeof completed === 'number' && typeof total === 'number' && total > 0;
  const target = clamp(
    hasCount ? Math.round(((completed as number) / (total as number)) * 100) : percent ?? 0
  );
  const [shown, setShown] = useState(target);

  useIsoLayoutEffect(() => {
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      setShown(target);
      return;
    }
    let raf = 0;
    const start = performance.now();
    const DURATION = 700;
    const tick = (now: number) => {
      const t = Math.min(1, (now - start) / DURATION);
      const eased = 1 - Math.pow(1 - t, 3); // easeOutCubic
      setShown(Math.round(target * eased));
      if (t < 1) raf = requestAnimationFrame(tick);
    };
    setShown(0);
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [target]);

  const label = hasCount
    ? (labelTemplate ?? '{done} / {total}')
        .replace('{done}', String(completed))
        .replace('{total}', String(total))
    : null;

  return (
    <div className={`w-full ${className}`}>
      {(label || showPercent) && (
        <div className="flex items-center justify-between gap-3 mb-1.5 text-xs">
          {label ? <span className="text-white/55">{label}</span> : <span />}
          {showPercent && (
            <span className="text-luxe-gold font-medium tabular-nums">{target}%</span>
          )}
        </div>
      )}
      <progress
        className="progress fx-progress h-1.5 w-full"
        value={shown}
        max={100}
        aria-label={label ?? `${target}%`}
      />
    </div>
  );
};

export default CourseProgress;
