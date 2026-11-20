-- =====================================================================
-- 36 — W6(檔案儲存)補充假資料:只新增列,不改既有列。
--   自家檔案網址一律寫成「舊 Supabase 形狀」https://contractref.supabase.co/storage/v1/object/public/…(= OLD 的公開網址);
--   build-db 建 cand 時用 backend/scripts/media-url-rewrite.ts 改寫成 https://aaron-coach.example.test/media/…(= 切換日步驟)。
--   對應的檔案在 dev/fixtures/media/(種子;lib/media.ts 每個寫入案例前還原)。
--
--   content_templates / homepage_banners 只有 routes/imageCron.ts 讀(孤兒掃描的引用來源)→ 不影響他組案例。
--   * content_templates 'w6_refs':HTML + Markdown 內嵌 3 個自家網址
--       → course-images/9101/cover_keep.webp、article-images/9101/content_ref.webp(正式路徑,被引用 → 不可刪)
--       → course-images/temp/cover_old_ref.webp(過期的 temp 檔但仍被引用 → temp 清理也不可刪)
--   * homepage_banners:background_url(varchar)= 縮圖 7.webp?v=…(破快取參數要保留);slides(jsonb 巢狀字串)
--     → 網址改寫工具的 jsonb / 查詢字串型態(imageCron 不掃 slides,只掃 background_url)
--   其餘種子檔(9101/orphan_old.webp、temp/cover_old_temp.webp、thumbnails/temp_1700000000000_old001.webp …)
--   沒人引用且很舊 → cron 該刪;檔名以 recent 開頭的 = 剛上傳 → 不可刪。
-- =====================================================================
INSERT INTO public.content_templates (content_key, template_name, template_value, sort_order) VALUES
 ('w6_refs', 'W6 引用(假資料)',
  '<p>封面 <img src="https://contractref.supabase.co/storage/v1/object/public/course-images/9101/cover_keep.webp" alt="a"></p>'
  || '<p><img src="https://contractref.supabase.co/storage/v1/object/public/article-images/9101/content_ref.webp">。</p>'
  || E'\n![暫存](https://contractref.supabase.co/storage/v1/object/public/course-images/temp/cover_old_ref.webp)', 90);

INSERT INTO public.homepage_banners (banner_type, sort_order, is_active, title_config, slides, background_url, admin_note) VALUES
 ('title_subtitle', 90, false, '{"text": "W6 假資料"}',
  '[{"image": "https://contractref.supabase.co/storage/v1/object/public/content-images/site_w6/photo_1.webp", "nested": {"list": ["https://contractref.supabase.co/storage/v1/object/public/thumbnails/7.webp?v=1700000000000"]}}]',
  'https://contractref.supabase.co/storage/v1/object/public/thumbnails/7.webp?v=1700000000000', 'W6');
