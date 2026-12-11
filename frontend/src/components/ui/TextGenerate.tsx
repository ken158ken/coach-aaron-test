/**
 * TextGenerate - 逐字浮現標題（Aceternity Text Generate Effect 的輕量 CSS 版）
 * @module components/ui/TextGenerate
 *
 * SEO / 效能守則：
 *   - SSR 與 hydration 首次 render 一律輸出「完整純文字」，不拆字、不透明度 0，
 *     爬蟲與無 JS 環境看到的就是最終內容，也不會 hydration mismatch。
 *   - mount 後才用 IntersectionObserver 等元素「從視窗外捲進來」時拆字播一次；
 *     一開始就在視窗內的（首屏）不播，避免「已看到的字消失再浮現」的閃爍，
 *     也不影響 LCP。
 *   - 動畫只動 opacity / transform / filter（styles/fx.css 的 .fx-tg-char），
 *     播完自動還原成純文字節點。
 *   - prefers-reduced-motion、爬蟲、沒有 IntersectionObserver → 永遠不播。
 */

import React, { useEffect, useRef, useState } from 'react';
import { isCrawler } from '@/utils/crawler';

interface TextGenerateProps {
  /** 要顯示的文字（原樣輸出，不改文案） */
  text: string;
  /** 外層標籤，預設 span（放進既有的 h2 裡用） */
  as?: 'span' | 'h1' | 'h2' | 'h3' | 'p';
  className?: string;
  /** 每個字的間隔（ms），預設 35 */
  stagger?: number;
}

const TextGenerate: React.FC<TextGenerateProps> = ({
  text,
  as: Tag = 'span',
  className = '',
  stagger = 35,
}) => {
  const ref = useRef<HTMLElement>(null);
  /** idle：純文字；playing：拆字播放中；done：播完（純文字） */
  const [phase, setPhase] = useState<'idle' | 'playing' | 'done'>('idle');

  useEffect(() => {
    const el = ref.current;
    if (!el || phase !== 'idle') return;
    if (
      isCrawler() ||
      typeof IntersectionObserver === 'undefined' ||
      window.matchMedia('(prefers-reduced-motion: reduce)').matches
    ) {
      return;
    }
    let first = true;
    const io = new IntersectionObserver(
      ([entry]) => {
        if (first) {
          first = false;
          // 一開始就在視窗內：使用者已經看到字了，不再播
          if (entry.isIntersecting) {
            io.disconnect();
            setPhase('done');
          }
          return;
        }
        if (entry.isIntersecting) {
          io.disconnect();
          setPhase('playing');
        }
      },
      { threshold: 0.2 }
    );
    io.observe(el);
    return () => io.disconnect();
  }, [phase]);

  // 播完還原成純文字
  useEffect(() => {
    if (phase !== 'playing') return;
    const total = Array.from(text).length * stagger + 600;
    const id = window.setTimeout(() => setPhase('done'), total);
    return () => window.clearTimeout(id);
  }, [phase, text, stagger]);

  return (
    <Tag ref={ref as React.Ref<never>} className={className}>
      {phase === 'playing' ? (
        <>
          {/* 拆字期間給螢幕報讀一份完整文字，拆開的字一律 aria-hidden */}
          <span className="sr-only">{text}</span>
          <span aria-hidden="true">{renderChars(text, stagger)}</span>
        </>
      ) : (
        text
      )}
    </Tag>
  );
};

/** CJK 字元：每個字可各自斷行；拉丁單字則包成不斷行的一組，避免英文單字被拆到兩行 */
const CJK = /[\u3000-\u9fff\uac00-\ud7af\uf900-\ufaff\uff00-\uffef]/;

function renderChars(text: string, stagger: number): React.ReactNode[] {
  let i = 0;
  const charSpan = (ch: string) => {
    const idx = i++;
    return (
      <span
        key={idx}
        className="fx-tg-char"
        style={{ animationDelay: `${idx * stagger}ms` }}
      >
        {ch}
      </span>
    );
  };
  return text.split(/(\s+)/).map((token, t) => {
    if (token === '') return null;
    if (/^\s+$/.test(token)) return <React.Fragment key={`s${t}`}>{token}</React.Fragment>;
    const chars = Array.from(token); // 以 code point 拆，emoji 不會被切壞
    if (chars.some((c) => CJK.test(c))) {
      return <React.Fragment key={`w${t}`}>{chars.map(charSpan)}</React.Fragment>;
    }
    return (
      <span key={`w${t}`} className="inline-block whitespace-nowrap">
        {chars.map(charSpan)}
      </span>
    );
  });
}

export default TextGenerate;
