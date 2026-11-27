-- 0001 — testimonial_config:移除舊的互斥 CHECK(既有問題 P-12,刻意差異 KD-21)
--
-- 雲端結構同時有兩條 CHECK 管同一欄 card_layout:
--   testimonial_config_card_layout_check  允許 portrait / landscape / quote-grid(migration 029 加的,新)
--   testimonial_config_layout_check       只允許 portrait / landscape(舊的,029 漏了刪)
-- → 後台把見證版型設成 quote-grid 永遠違反舊的那條(23514)→ 500。只刪舊的那條,新的那條照樣擋不合法的值。
--
-- 向後相容:只放寬約束(舊版程式本來就送不出 quote-grid 以外的新值),藍綠換版時新舊版同時在線也安全。
ALTER TABLE public.testimonial_config DROP CONSTRAINT IF EXISTS testimonial_config_layout_check;
