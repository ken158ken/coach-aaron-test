-- =====================================================================
-- 20 — 其餘各表的假資料(全部虛構,不含任何真實個資)
--
-- 目的:讓每一種查詢型態都拿得到「非空、有代表性」的結果:
--   * 關聯嵌入(多對一 / 一對多 / 兩層巢狀 / !inner 過濾 / 子表 count)
--   * count:'exact' + range 分頁(某些表 > 25 列)
--   * null 值(可為 null 的時間、文字、jsonb、外鍵)
--   * 時區:timestamptz 有 UTC 午夜前後、微秒精度;timestamp(無時區)有微秒
--   * bigint / numeric:lp_* 的 bigint id、價格 numeric(10,2) 含 .50 / .00、rating_average numeric(3,2)
--   * 陣列:text[](lp_templates.category_tags、lp_projects.seo_keywords)、bigint[](note_pages.ancestors)
--   * jsonb:巢狀物件、陣列、空物件、null
--   * double precision:notebooks / note_pages.sort_order(含 0.5、1e-7)
-- 課程 1–9、文章 1–4 由 database/seed.sql + test_data_rich.sql 提供;這裡補其餘。
-- =====================================================================

-- ---------- 教練與預約 ----------
INSERT INTO public.coach_profile (id, user_id, display_name, google_calendar_id, google_refresh_token, timezone,
  default_slot_minutes, buffer_minutes, booking_notice_hours, booking_window_days, cancellation_hours, is_active, created_at, updated_at)
VALUES (1, 1, 'Aaron 教練', 'primary', NULL, 'Asia/Taipei', 30, 10, 24, 30, 24, true, '2025-06-01 08:00:00+00', '2026-08-31 10:00:00.5+00');
SELECT setval('public.coach_profile_id_seq', 1, true);

-- migration 038 的內容(7 天 × 24 小時全開)
INSERT INTO public.coach_availability_rules (coach_id, weekday, start_time, end_time, is_active, created_at)
SELECT 1, wd, '00:00:00'::time, '23:59:59'::time, true, '2026-08-31 00:00:00+00' FROM generate_series(0, 6) AS wd;
INSERT INTO public.coach_availability_rules (coach_id, weekday, start_time, end_time, is_active, created_at)
VALUES (1, 3, '14:00:00', '18:00:00', false, '2026-01-01 00:00:00+00');

INSERT INTO public.coach_time_off (coach_id, start_at, end_at, reason, created_at) VALUES
 (1, '2026-12-24 16:00:00+00', '2026-12-26 16:00:00+00', '聖誕假期', '2026-11-01 00:00:00+00'),
 (1, '2026-11-30 23:30:00+00', '2026-12-01 00:30:00+00', '', '2026-11-02 00:00:00+00');

INSERT INTO public.bookings (coach_id, user_id, course_id, start_at, end_at, status, user_note, coach_note, contact_email, contact_phone,
  google_event_id, confirmed_at, cancelled_at, rejected_at, cancelled_by, created_at, updated_at) VALUES
 (1, 3, 1,    '2026-11-25 06:00:00+00', '2026-11-25 06:30:00+00', 'pending',   '想問深蹲', '', 'amy.member@example.test', '0911000003', NULL, NULL, NULL, NULL, NULL, '2026-11-20 10:00:00.123456+00', '2026-11-20 10:00:00.123456+00'),
 (1, 3, 2,    '2026-11-26 15:59:59+00', '2026-11-26 16:29:59+00', 'confirmed', '', '已確認', 'amy.member@example.test', '', 'gcal_evt_fake_1', '2026-11-20 11:00:00+00', NULL, NULL, NULL, '2026-11-20 10:30:00+00', '2026-11-20 11:00:00+00'),
 (1, 4, NULL, '2026-11-27 00:00:00+00', '2026-11-27 00:30:00+00', 'rejected',  '', '時段不便', '', '', NULL, NULL, NULL, '2026-11-21 00:00:00+00', NULL, '2026-11-20 12:00:00+00', '2026-11-21 00:00:00+00'),
 (1, 5, 3,    '2026-11-10 02:00:00+00', '2026-11-10 02:30:00+00', 'completed', '第一次上課', '表現很好', 'hua.chen@example.test', '0911000005', 'gcal_evt_fake_2', '2026-11-05 00:00:00+00', NULL, NULL, NULL, '2026-11-04 00:00:00+00', '2026-11-10 03:00:00+00'),
 (1, 9, NULL, '2026-11-28 08:00:00+00', '2026-11-28 08:30:00+00', 'cancelled', '', '', 'kai.member@example.test', '', NULL, NULL, '2026-11-21 01:00:00+00', NULL, 'user', '2026-11-19 00:00:00+00', '2026-11-21 01:00:00+00'),
 (1, 10, 1,   '2026-12-01 01:00:00+00', '2026-12-01 01:30:00+00', 'pending',   '', '', 'lee.member@example.test', '', NULL, NULL, NULL, NULL, NULL, '2026-11-21 02:00:00+00', '2026-11-21 02:00:00+00'),
 (1, 3, NULL, '2026-12-02 01:00:00+00', '2026-12-02 01:30:00+00', 'confirmed', '', '', '', '', NULL, '2026-11-21 03:00:00+00', NULL, NULL, NULL, '2026-11-21 02:30:00+00', '2026-11-21 03:00:00+00');

-- ---------- 訂單 / 購課 / 評論 ----------
INSERT INTO public.orders (order_id, user_id, order_number, total_amount, currency, status, payment_method, notes, created_at, paid_at, cancelled_at, updated_at) VALUES
 (1, 3, 'ORD-20261101-0001', 3980.00, 'TWD', 'paid',      'credit_card', NULL,       '2026-11-01 10:00:00.111111', '2026-11-01 10:05:00', NULL, '2026-11-01 10:05:00'),
 (2, 3, 'ORD-20261102-0002', 1590.50, 'TWD', 'pending',   NULL,          '備註 "引號"', '2026-11-02 23:59:59.999999', NULL, NULL, '2026-11-02 23:59:59.999999'),
 (3, 5, 'ORD-20261103-0003', 990.00,  'TWD', 'cancelled', 'atm',         NULL,       '2026-11-03 00:00:00', NULL, '2026-11-04 00:00:00', '2026-11-04 00:00:00'),
 (4, 9, 'ORD-20261104-0004', 0.00,    'TWD', 'refunded',  'credit_card', '全額退款', '2026-11-04 12:00:00', '2026-11-04 12:01:00', NULL, '2026-11-05 00:00:00'),
 (5, 10, 'ORD-20261105-0005', 2990.00, 'USD', 'paid',     'credit_card', NULL,       '2026-11-05 08:00:00', '2026-11-05 08:00:30', NULL, '2026-11-05 08:00:30');
SELECT setval('public.orders_order_id_seq', 5, true);
-- 30 筆小訂單,讓 /api/admin/orders 的分頁(range)與 count 有意義
INSERT INTO public.orders (user_id, order_number, total_amount, currency, status, payment_method, created_at, updated_at)
SELECT (ARRAY[3,4,5,9,10,11])[1 + (g % 6)], 'ORD-BULK-' || lpad(g::text, 4, '0'), (100 + g * 10.25)::numeric(10,2), 'TWD',
       (ARRAY['pending','paid','cancelled','refunded'])[1 + (g % 4)], CASE WHEN g % 3 = 0 THEN NULL ELSE 'credit_card' END,
       timestamp '2026-10-01 00:00:00' + (g || ' hours')::interval, timestamp '2026-10-01 00:00:00' + (g || ' hours')::interval
FROM generate_series(1, 30) g;

INSERT INTO public.order_items (order_id, course_id, unit_price, quantity, subtotal) VALUES
 (1, 1, 1990.00, 1, 1990.00), (1, 2, 1990.00, 1, 1990.00),
 (2, 3, 1590.50, 1, 1590.50),
 (3, 5, 990.00, 1, 990.00),
 (5, 6, 2990.00, 1, 2990.00);
-- 訂單 4 刻意沒有 order_items(一對多嵌入要回 [])
INSERT INTO public.order_items (order_id, course_id, unit_price, quantity, subtotal)
SELECT o.order_id, 1 + (o.order_id % 8), o.total_amount, 1, o.total_amount FROM public.orders o WHERE o.order_number LIKE 'ORD-BULK-%' AND o.order_id % 2 = 0;

INSERT INTO public.payments (order_id, payment_provider, provider_payment_id, payment_method, amount, currency, status, paid_at, raw_response, created_at, updated_at) VALUES
 (1, 'fakepay', 'pay_fake_0001', 'credit_card', 3980.00, 'TWD', 'success', '2026-11-01 10:05:00', '{"ok": true, "card": {"last4": "4242"}, "n": 1.50}', '2026-11-01 10:04:00', '2026-11-01 10:05:00'),
 (4, 'fakepay', 'pay_fake_0004', 'credit_card', 0.00, 'TWD', 'refunded', '2026-11-04 12:01:00', NULL, '2026-11-04 12:00:30', '2026-11-05 00:00:00');

INSERT INTO public.user_courses (user_id, course_id, order_id, access_granted_at, access_expires_at, is_active, last_accessed_at) VALUES
 (3, 1, 1, '2026-11-01 10:05:00', NULL, true, '2026-11-20 08:00:00.5'),
 (3, 2, 1, '2026-11-01 10:05:00', '2027-11-01 10:05:00', true, NULL),
 (5, 3, NULL, '2026-10-01 00:00:00', NULL, true, NULL),
 (9, 1, 4, '2026-11-04 12:01:00', NULL, false, NULL),
 (10, 6, 5, '2026-11-05 08:00:30', NULL, true, '2026-11-18 18:00:00');

INSERT INTO public.course_reviews (user_id, course_id, user_course_id, rating, comment, is_visible, created_at, updated_at, deleted_at) VALUES
 (3, 1, 1, 5, '很棒的入門課', true, '2026-11-10 00:00:00', '2026-11-10 00:00:00', NULL),
 (5, 3, 3, 4, NULL, true, '2026-11-11 00:00:00', '2026-11-11 00:00:00', NULL),
 (10, 6, 5, 2, '隱藏的評論', false, '2026-11-12 00:00:00', '2026-11-12 00:00:00', NULL),
 (9, 1, 4, 3, '已刪除', true, '2026-11-13 00:00:00', '2026-11-13 00:00:00', '2026-11-14 00:00:00');

INSERT INTO public.user_course_price_visibility (user_id, course_id, show_price)
SELECT u, c, (u + c) % 3 = 0 FROM generate_series(3, 6) u, generate_series(1, 9) c;

-- ---------- 文章互動 ----------
UPDATE public.articles SET article_banner_url = NULL, answer_summary = '重點摘要', key_points = '["第一點", "第二點"]'::jsonb,
  faq = '[{"q": "多久練一次?", "a": "每週 3 次"}]'::jsonb, related_article_ids = '[2, 3]'::jsonb, related_course_id = 1 WHERE article_id = 1;
UPDATE public.articles SET key_points = '[]'::jsonb, faq = NULL, related_course_id = NULL WHERE article_id = 2;
INSERT INTO public.articles (author_id, article_title, article_slug, article_description, article_content, status, view_count, rating_average, rating_count, is_featured, published_at, created_at, updated_at, deleted_at)
VALUES
 (2, '草稿:尚未發布', 'draft-unpublished', '草稿', '<p>草稿內容</p>', 'draft', 0, 0, 0, false, NULL, '2026-11-15 00:00:00', '2026-11-15 00:00:00', NULL),
 (1, '已軟刪除的文章', 'soft-deleted-article', '刪除', '<p>x</p>', 'published', 10, 4.50, 2, false, '2026-10-01 00:00:00', '2026-10-01 00:00:00', '2026-10-02 00:00:00', '2026-10-02 00:00:00'),
 (NULL, '沒有作者的文章', 'no-author-article', NULL, '<p>無作者</p>', 'published', 3, 3.33, 3, true, '2026-11-18 16:00:00.000001', '2026-11-18 16:00:00', '2026-11-18 16:00:00', NULL);

INSERT INTO public.article_ratings (article_id, user_id, rating, created_at, updated_at) VALUES
 (1, 3, 5, '2026-11-10 00:00:00', '2026-11-10 00:00:00'), (1, 4, 4, '2026-11-10 01:00:00', '2026-11-10 01:00:00'),
 (2, 3, 3, '2026-11-11 00:00:00', '2026-11-11 00:00:00'), (3, 5, 1, '2026-11-12 00:00:00', '2026-11-12 00:00:00');
INSERT INTO public.article_comments (comment_id, article_id, user_id, parent_comment_id, content, is_visible, created_at, updated_at, deleted_at) VALUES
 (1, 1, 3, NULL, '好文!', true, '2026-11-10 00:00:00', '2026-11-10 00:00:00', NULL),
 (2, 1, 1, 1, '謝謝支持', true, '2026-11-10 02:00:00', '2026-11-10 02:00:00', NULL),
 (3, 1, 4, NULL, '被隱藏的留言', false, '2026-11-10 03:00:00', '2026-11-10 03:00:00', NULL),
 (4, 2, 5, NULL, '已刪除留言', true, '2026-11-11 00:00:00', '2026-11-11 00:00:00', '2026-11-12 00:00:00');
SELECT setval('public.article_comments_comment_id_seq', 4, true);

-- ---------- 課程內容 / 影片 ----------
UPDATE public.courses SET course_banner_url = 'https://cdn.example.test/storage/v1/object/public/course-images/1/banner_1.webp',
  key_points = '["入門", "安全"]'::jsonb, faq = '[]'::jsonb, rating_average = 4.75, rating_count = 4 WHERE course_id = 1;
UPDATE public.courses SET deleted_at = '2026-11-01 00:00:00' WHERE course_id = 9;

INSERT INTO public.lesson_videos (title, title_en, description, provider, loom_id, loom_url, thumbnail_url, category, keywords, duration_seconds,
  transcript, transcript_lang, is_published, sort_order, view_count, created_at, updated_at, deleted_at)
SELECT '課程影片 ' || g, CASE WHEN g % 2 = 0 THEN 'Lesson ' || g END, CASE WHEN g % 3 = 0 THEN NULL ELSE '說明 ' || g END, 'loom',
       'loomfake' || lpad(g::text, 6, '0'), 'https://www.loom.com/share/loomfake' || lpad(g::text, 6, '0'),
       CASE WHEN g % 4 = 0 THEN NULL ELSE 'https://cdn.example.test/lesson-thumbnails/' || g || '.webp' END,
       (ARRAY['深蹲', '硬舉', '核心', NULL])[1 + g % 4], '關鍵字' || g, 60 * g,
       CASE WHEN g = 1 THEN '[{"t": 0.0, "text": "大家好"}, {"t": 1.25, "text": "今天練腿"}]'::jsonb END, 'zh-TW',
       g % 7 <> 0, g, g * 13, timestamptz '2026-09-01 00:00:00+00' + (g || ' days')::interval, timestamptz '2026-09-01 00:00:00+00' + (g || ' days')::interval,
       CASE WHEN g = 12 THEN timestamptz '2026-11-01 00:00:00+00' END
FROM generate_series(1, 14) g;

INSERT INTO public.marquee_items (type, icon, label, sub, sort_order, is_active, label_en, sub_en) VALUES
 ('cert', '🏅', 'NSCA-CPT', '美國國家肌力與體能協會', 1, true, 'NSCA-CPT', NULL),
 ('stat', '', '500+', '學員', 2, true, NULL, 'students'),
 ('stat', '📈', '已停用', '', 3, false, NULL, NULL);
INSERT INTO public.podcast_episodes (title, description, full_description, duration, episode_date, category, sort_order, is_active, title_en) VALUES
 ('EP1 開始訓練', '短描述', '完整描述', '32:10', '2026-10-01', 'training', 1, true, 'EP1'),
 ('EP2 飲食', '', '', '', '', 'nutrition', 2, true, NULL),
 ('EP3 心態(下架)', 'x', 'x', '10:00', '2026-10-15', 'mindset', 3, false, NULL);

-- ---------- 網站內容 ----------
INSERT INTO public.site_content (content_key, content_name, content_value, content_type, sort_order, is_active, content_value_en) VALUES
 ('hero_title', '首頁標題', '和 Aaron 一起變強', 'text', 1, true, 'Get stronger with Aaron'),
 ('hero_html', '首頁 HTML', '<p><img src="https://cdn.example.test/storage/v1/object/public/content-images/site/hero_1.webp"></p>', 'html', 2, true, NULL),
 ('hidden_block', '停用區塊', '不顯示', 'text', 3, false, NULL)
ON CONFLICT (content_key) DO NOTHING;
INSERT INTO public.site_popups (popup_title, popup_content, is_active, show_once, start_date, end_date, popup_title_en) VALUES
 ('雙 11 活動', '<p>限時優惠</p>', true, true, '2026-11-01 00:00:00+00', '2026-12-31 15:59:59+00', 'Sale'),
 ('過期活動', '<p>舊</p>', false, false, NULL, NULL, NULL);
INSERT INTO public.content_templates (content_key, template_name, template_value, sort_order) VALUES
 ('hero_title', '範本 A', '範本內容 A', 1), ('hero_title', '範本 B', '', 2);
INSERT INTO public.testimonial_config (id, interval_ms, is_published, card_layout) VALUES (1, 4000, true, 'portrait') ON CONFLICT (id) DO NOTHING;
INSERT INTO public.testimonial_slides (image_url, name, achievement, quote, sort_order, is_active, name_en) VALUES
 ('https://cdn.example.test/t1.webp', '學員 A', '減脂 10kg', '推薦!', 1, true, 'Student A'),
 ('https://cdn.example.test/t2.webp', '學員 B', '', '', 2, false, NULL);
INSERT INTO public.gallery_config (id, is_published) VALUES (1, true) ON CONFLICT (id) DO NOTHING;
INSERT INTO public.gallery_slides (image_url, caption, sort_order, is_active, caption_en) VALUES
 ('https://cdn.example.test/g1.webp', '訓練日常', 1, true, NULL), ('https://cdn.example.test/g2.webp', '', 2, true, 'Gym');
INSERT INTO public.homepage_banners (banner_type, sort_order, is_active, title_config, subtitle_config, slides, background_url, admin_note) VALUES
 ('title_subtitle', 1, true, '{"text": "標題", "size": 48}', NULL, '[]', 'https://cdn.example.test/banner.webp', '');

-- ---------- 聊天 ----------
INSERT INTO public.chat_conversations (id, type, title, created_by, last_message_at, created_at) VALUES
 ('00000000-0000-4000-8000-000000000001', 'dm', '', 3, '2026-11-21 01:00:00+00', '2026-11-01 00:00:00+00'),
 ('00000000-0000-4000-8000-000000000002', 'group', '週末訓練群', 1, '2026-11-20 12:00:00.654321+00', '2026-11-02 00:00:00+00'),
 ('00000000-0000-4000-8000-000000000003', 'dm', '', 5, '2026-11-03 00:00:00+00', '2026-11-03 00:00:00+00'),
 ('00000000-0000-4000-8000-000000000004', 'group', '沒有訊息的群', 2, '2026-11-04 00:00:00+00', '2026-11-04 00:00:00+00');
INSERT INTO public.chat_participants (conversation_id, user_id, role, joined_at, last_read_at, left_at) VALUES
 ('00000000-0000-4000-8000-000000000001', 3, 'member', '2026-11-01 00:00:00+00', '2026-11-20 00:00:00+00', NULL),
 ('00000000-0000-4000-8000-000000000001', 1, 'admin',  '2026-11-01 00:00:00+00', '2026-11-21 01:00:00+00', NULL),
 ('00000000-0000-4000-8000-000000000002', 1, 'admin',  '2026-11-02 00:00:00+00', '2026-11-20 12:00:00+00', NULL),
 ('00000000-0000-4000-8000-000000000002', 3, 'member', '2026-11-02 00:00:00+00', '2026-11-19 00:00:00+00', NULL),
 ('00000000-0000-4000-8000-000000000002', 5, 'member', '2026-11-02 00:00:00+00', '2026-11-02 00:00:00+00', NULL),
 ('00000000-0000-4000-8000-000000000002', 9, 'member', '2026-11-02 00:00:00+00', '2026-11-10 00:00:00+00', '2026-11-10 00:00:00+00'),
 ('00000000-0000-4000-8000-000000000003', 5, 'member', '2026-11-03 00:00:00+00', '2026-11-03 00:00:00+00', NULL),
 ('00000000-0000-4000-8000-000000000003', 2, 'admin',  '2026-11-03 00:00:00+00', '2026-11-03 00:00:00+00', NULL),
 ('00000000-0000-4000-8000-000000000004', 2, 'admin',  '2026-11-04 00:00:00+00', '2026-11-04 00:00:00+00', NULL),
 ('00000000-0000-4000-8000-000000000004', 3, 'member', '2026-11-04 00:00:00+00', '2026-11-04 00:00:00+00', NULL);
-- trigger touch_conversation_last_message 會改 last_message_at → 先關 trigger 載入,保留上面的值
ALTER TABLE public.chat_messages DISABLE TRIGGER USER;
INSERT INTO public.chat_messages (conversation_id, sender_id, content, image_url, image_path, expires_at, created_at, message_type)
SELECT '00000000-0000-4000-8000-000000000001', CASE WHEN g % 2 = 0 THEN 1 ELSE 3 END, '私訊 #' || g,
       CASE WHEN g = 5 THEN 'https://cdn.example.test/storage/v1/object/public/chat-images/00000000-0000-4000-8000-000000000001/fake.webp' END,
       CASE WHEN g = 5 THEN '00000000-0000-4000-8000-000000000001/fake.webp' END,
       timestamptz '2026-11-28 00:00:00+00', timestamptz '2026-11-20 00:00:00+00' + (g || ' minutes')::interval, 'user'
FROM generate_series(1, 35) g;
INSERT INTO public.chat_messages (conversation_id, sender_id, content, expires_at, created_at, message_type) VALUES
 ('00000000-0000-4000-8000-000000000002', 1, 'Aaron 教練 建立了群組', '2026-11-27 00:00:00+00', '2026-11-20 11:00:00+00', 'system'),
 ('00000000-0000-4000-8000-000000000002', 3, '大家好 👋', '2026-11-27 00:00:00+00', '2026-11-20 11:30:00.000001+00', 'user'),
 ('00000000-0000-4000-8000-000000000002', 5, '週六見', '2026-11-27 00:00:00+00', '2026-11-20 12:00:00.654321+00', 'user'),
 ('00000000-0000-4000-8000-000000000003', 5, '請問教練在嗎', '2026-11-10 00:00:00+00', '2026-11-03 00:00:00+00', 'user');
ALTER TABLE public.chat_messages ENABLE TRIGGER USER;
INSERT INTO public.user_presence (user_id, last_seen_at, status) VALUES
 (1, '2026-11-21 01:00:00+00', 'online'), (3, '2026-11-21 00:59:00+00', 'away'), (5, '2026-11-01 00:00:00+00', 'offline');

-- ---------- 通知 / 推播 ----------
INSERT INTO public.notifications (user_id, type, title, body, link, icon_url, metadata, is_read, read_at, created_at, expires_at)
SELECT (ARRAY[3, 3, 3, 1, 5])[1 + g % 5], (ARRAY['booking', 'chat', 'system'])[1 + g % 3], '通知 ' || g, CASE WHEN g % 4 = 0 THEN '' ELSE '內容 ' || g END,
       CASE WHEN g % 2 = 0 THEN '/bookings' END, NULL,
       CASE WHEN g % 3 = 0 THEN jsonb_build_object('booking_id', g, 'big', 9007199254740991, 'nested', jsonb_build_object('a', 1.5)) END,
       g % 5 = 0, CASE WHEN g % 5 = 0 THEN timestamptz '2026-11-20 00:00:00+00' END,
       timestamptz '2026-11-15 00:00:00+00' + (g || ' hours')::interval, timestamptz '2026-11-29 00:00:00+00'
FROM generate_series(1, 28) g;
INSERT INTO public.push_subscriptions (user_id, endpoint, p256dh, auth, user_agent, provider) VALUES
 (3, 'https://push.example.test/sub/amy-1', 'p256dh-fake', 'auth-fake', 'Mozilla/5.0 (fake)', 'web'),
 (3, 'fcm-token-fake-amy', NULL, NULL, 'aaron_app/1.0', 'fcm');

-- ---------- 社群帳號 / token ----------
INSERT INTO public.user_social_accounts (user_id, provider, provider_user_id, provider_email, provider_display_name, provider_avatar_url,
  google_email_verified, raw_profile, last_login_at, created_at, updated_at) VALUES
 (5, 'google', 'google-sub-fake-5', 'hua.chen@example.test', '陳小華', 'https://profile.example.test/g5.jpg', true, '{"sub": "google-sub-fake-5"}', '2026-11-01 13:00:00', '2025-11-11 11:11:11', '2026-11-01 13:00:00'),
 (6, 'line', 'U0000006', NULL, 'LINE 使用者', 'https://profile.example.test/line6.jpg', NULL, NULL, '2026-10-30 07:07:07', '2026-01-05 07:07:07', '2026-10-30 07:07:07'),
 (3, 'google', 'google-sub-fake-3', 'amy.member@example.test', 'Amy', NULL, true, '{}', NULL, '2026-05-05 05:05:05', '2026-05-05 05:05:05');
INSERT INTO public.user_auth_tokens (user_id, token_type, token_value, provider, expires_at, created_at) VALUES
 (5, 'oauth_exchange', 'fake-exchange-token-1', 'google', '2026-11-21 00:05:00', '2026-11-21 00:00:00');

-- ---------- 意見回饋 ----------
INSERT INTO public.feedback_threads (id, user_id, title, status, created_at, updated_at) VALUES
 ('10000000-0000-4000-8000-000000000001', 1, '首頁圖片跑版', 'waiting_developer', '2026-11-10 00:00:00+00', '2026-11-12 00:00:00+00'),
 ('10000000-0000-4000-8000-000000000002', 1, '想加新功能', 'resolved', '2026-11-01 00:00:00+00', '2026-11-05 00:00:00+00'),
 ('10000000-0000-4000-8000-000000000003', 2, '開發者開的單', 'in_progress', '2026-11-15 00:00:00+00', '2026-11-15 00:00:00.5+00');
INSERT INTO public.feedback_messages (id, thread_id, author_role, author_user_id, content, created_at, updated_at) VALUES
 ('11000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000001', 'coach', 1, '手機版首頁圖片被切掉', '2026-11-10 00:00:00+00', '2026-11-10 00:00:00+00'),
 ('11000000-0000-4000-8000-000000000002', '10000000-0000-4000-8000-000000000001', 'developer', 2, '收到,處理中', '2026-11-11 00:00:00+00', '2026-11-11 00:00:00+00'),
 ('11000000-0000-4000-8000-000000000003', '10000000-0000-4000-8000-000000000001', 'coach', NULL, '(作者帳號已刪除)', '2026-11-12 00:00:00+00', '2026-11-12 00:00:00+00'),
 ('11000000-0000-4000-8000-000000000004', '10000000-0000-4000-8000-000000000002', 'coach', 1, '', '2026-11-01 00:00:00+00', '2026-11-01 00:00:00+00'),
 ('11000000-0000-4000-8000-000000000005', '10000000-0000-4000-8000-000000000003', 'developer', 2, '測試', '2026-11-15 00:00:00+00', '2026-11-15 00:00:00+00');
INSERT INTO public.feedback_images (id, message_id, file_path, original_name, mime_type, size, created_at) VALUES
 ('12000000-0000-4000-8000-000000000001', '11000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000001/a.webp', '截圖.png', 'image/webp', 12345, '2026-11-10 00:00:01+00'),
 ('12000000-0000-4000-8000-000000000002', '11000000-0000-4000-8000-000000000004', '10000000-0000-4000-8000-000000000002/b.webp', '', 'image/webp', 0, '2026-11-01 00:00:01+00');

-- ---------- 客戶筆記本 ----------
INSERT INTO public.notebooks (id, client_user_id, course_id, title, root_page_id, created_at, updated_at, deleted_at, sort_order) VALUES
 (1, 3, 1, 'Amy 的訓練筆記', 1, '2026-11-01 00:00:00+00', '2026-11-20 00:00:00+00', NULL, 0),
 (2, 3, 2, '', NULL, '2026-11-02 00:00:00+00', '2026-11-02 00:00:00+00', NULL, 0.5),
 (3, 5, 3, '陳小華 筆記', NULL, '2026-11-03 00:00:00+00', '2026-11-03 00:00:00+00', NULL, 1e-7),
 (4, 3, 5, '已刪除的筆記本', NULL, '2026-11-04 00:00:00+00', '2026-11-05 00:00:00+00', '2026-11-05 00:00:00+00', 2);
SELECT setval('public.notebooks_id_seq', 4, true);
INSERT INTO public.note_pages (id, notebook_id, parent_id, ancestors, type, title, icon, content, categories, category_id, sort_order, version, created_by, updated_by, created_at, updated_at, deleted_at) VALUES
 (1, 1, NULL, '{}', 'page', '首頁', '📒', '{"type": "doc", "content": [{"type": "paragraph", "content": [{"type": "text", "text": "第一週"}]}]}', NULL, NULL, 0, 3, 1, 3, '2026-11-01 00:00:00+00', '2026-11-20 00:00:00+00', NULL),
 (2, 1, 1, '{1}', 'database', '訓練紀錄', NULL, NULL, '[{"id": "c1", "name": "腿", "color": "red"}, {"id": "c2", "name": "背", "color": "blue"}]', NULL, 1, 1, 1, 1, '2026-11-02 00:00:00+00', '2026-11-02 00:00:00+00', NULL),
 (3, 1, 2, '{1,2}', 'page', '11/18 腿日', '🦵', '{"type": "doc", "content": []}', NULL, 'c1', 0.25, 2, 3, 1, '2026-11-18 00:00:00+00', '2026-11-18 01:00:00.123456+00', NULL),
 (4, 1, 2, '{1,2}', 'page', '已刪除頁', NULL, NULL, NULL, 'c2', 2, 1, 1, 1, '2026-11-19 00:00:00+00', '2026-11-19 00:00:00+00', '2026-11-20 00:00:00+00'),
 (5, 3, NULL, '{}', 'page', '', NULL, NULL, NULL, NULL, 0, 1, 1, NULL, '2026-11-03 00:00:00+00', '2026-11-03 00:00:00+00', NULL);
SELECT setval('public.note_pages_id_seq', 5, true);

-- ---------- 悄悄話 / 流量 ----------
INSERT INTO public.whispers (name, contact, message, ip_hash, created_at, expires_at) VALUES
 ('匿名', 'line: fake_id', '教練好帥', 'hash-fake-1', '2026-11-20 00:00:00+00', '2026-12-20 00:00:00+00'),
 ('小明', 'xm@example.test', '可以開晚班嗎', NULL, '2026-11-21 00:00:00+00', '2026-12-21 00:00:00+00');
INSERT INTO public.traffic_events (occurred_at, day, path, referrer_host, source_class, lang)
SELECT timestamptz '2026-11-14 15:30:00+00' + (g * 37 || ' minutes')::interval,
       ((timestamptz '2026-11-14 15:30:00+00' + (g * 37 || ' minutes')::interval) AT TIME ZONE 'Asia/Taipei')::date,
       (ARRAY['/', '/courses', '/articles/test-fat-loss-guide', '/llms.txt'])[1 + g % 4],
       (ARRAY['chatgpt.com', 'www.google.com', NULL, 'instagram.com', 'example.org'])[1 + g % 5],
       (ARRAY['ai', 'search', 'direct', 'social', 'other'])[1 + g % 5], CASE WHEN g % 3 = 0 THEN 'en' ELSE 'zh-TW' END
FROM generate_series(1, 260) g;

-- ---------- 一頁式銷售頁(lp_*,bigint id) ----------
INSERT INTO public.lp_templates (id, template_code, source_file_name, template_slug, page_kind, category_tags, page_layout, animation_type, brand_name,
  html_title, meta_description, thumbnail_url, preview_url, jsx_component_key, jsx_prop_schema, color_vars, analysis_generated_at, is_active, is_featured, sort_order) VALUES
 (1, 'T01', 't01.html', 'brand-story', 'brand_narrative', '{fitness,"品牌",coach}', 'standard', 'aos', '品牌 A', '品牌故事', '描述', 'https://cdn.example.test/lp/t01.webp', NULL, 'BrandStory', '{"hero": {"type": "string"}}', '{"--primary": "#ff0055", "--bg": "#000"}', '2026-01-01 00:00:00+00', true, true, 1),
 (2, 'T02', NULL, 'editorial', 'editorial', '{}', 'wide', 'none', NULL, NULL, NULL, NULL, NULL, NULL, '{}', '{}', NULL, true, false, 2),
 (3, 'T03', 't03.html', 'inactive-template', 'brand_narrative', '{old}', 'standard', 'aos', NULL, NULL, NULL, NULL, NULL, 'Old', '{}', '{}', NULL, false, false, 3);
SELECT setval('public.lp_templates_id_seq', 3, true);
INSERT INTO public.lp_template_sections (id, template_id, section_key, section_name, section_type, layout_cols, sort_order) VALUES
 (1, 1, 'hero', '主視覺', 'hero', 1, 1), (2, 1, 'faq', '常見問題', 'faq', 2, 2), (3, 2, 'body', '內文', 'body', 1, 1);
SELECT setval('public.lp_template_sections_id_seq', 3, true);
INSERT INTO public.lp_template_fields (id, template_id, section_id, field_key, field_label, field_kind, data_type, content_group, default_value, validation_rules, jsx_prop_path, sort_order, is_required, is_repeatable) VALUES
 (1, 1, 1, 'hero_title', '主標', 'text', 'string', 'copy', '預設主標', '{"max": 40}', 'hero.title', 1, true, false),
 (2, 1, 1, 'hero_image', '主圖', 'image', 'string', 'media', NULL, '{}', 'hero.image', 2, false, false),
 (3, 1, 2, 'faq_items', 'FAQ', 'list', 'json', 'copy', NULL, '{}', 'faq.items', 3, false, true),
 (4, 2, NULL, 'body_html', '內文', 'richtext', 'string', 'copy', '', '{}', NULL, 1, false, false);
SELECT setval('public.lp_template_fields_id_seq', 4, true);
INSERT INTO public.lp_template_field_options (field_id, option_key, option_label, price_delta_text, option_value_json, sort_order, is_default) VALUES
 (1, 'short', '短版', NULL, '{}', 1, true), (1, 'long', '長版', '+NT$500', '{"len": 80}', 2, false);
INSERT INTO public.lp_template_variants (id, template_id, variant_key, label, label_en, color_vars, preview_thumbnail, is_default, sort_order) VALUES
 (1, 1, 'dark', '深色', 'Dark', '{"--bg": "#000"}', NULL, true, 1), (2, 1, 'light', '淺色', NULL, '{"--bg": "#fff"}', 'https://cdn.example.test/lp/v2.webp', false, 2);
SELECT setval('public.lp_template_variants_id_seq', 2, true);
INSERT INTO public.lp_projects (id, template_id, project_code, project_name, customer_name, course_id, locale, hero_image_url, custom_slug, seo_title, seo_keywords, status, published_at, expires_at, settings_json, created_at, updated_at, variant_id) VALUES
 (1, 1, 'P001', '健身入門銷售頁', '客戶甲', 1, 'zh-Hant', 'https://cdn.example.test/storage/v1/object/public/lp-images/p1/hero.webp', 'fitness-start', 'SEO 標題', '{健身,入門}', 'published', '2026-11-01 00:00:00+00', NULL, '{"form": {"enabled": true, "fields": ["name", "phone"]}}', '2026-10-01 00:00:00+00', '2026-11-01 00:00:00+00', 1),
 (2, 2, 'P002', '草稿頁', NULL, NULL, 'en', NULL, NULL, NULL, NULL, 'draft', NULL, NULL, '{}', '2026-10-02 00:00:00+00', '2026-10-02 00:00:00+00', NULL),
 (3, 1, 'P003', '過期頁', '客戶乙', 2, 'zh-Hant', NULL, 'expired-page', NULL, '{}', 'published', '2026-01-01 00:00:00+00', '2026-06-30 15:59:59+00', '{}', '2026-01-01 00:00:00+00', '2026-01-01 00:00:00+00', 2);
SELECT setval('public.lp_projects_id_seq', 3, true);
INSERT INTO public.lp_project_field_values (project_id, field_id, value_text, value_json, cloudinary_url, sort_order, updated_by) VALUES
 (1, 1, '30 天練出核心', '{}', NULL, 0, 'admin.dev@example.test'),
 (1, 2, NULL, '{}', 'https://res.cloudinary.example.test/fake/hero.jpg', 0, NULL),
 (1, 3, NULL, '[{"q": "適合新手嗎?", "a": "適合"}]', NULL, 0, NULL),
 (1, 3, NULL, '[{"q": "第二組", "a": "可重複欄位"}]', NULL, 1, NULL),
 (3, 1, '舊主標', '{}', NULL, 0, NULL);
INSERT INTO public.lp_leads (project_id, project_slug, project_name, name, phone, email, line_id, instagram, answers, summary, status, coach_note, created_at, updated_at)
SELECT CASE WHEN g % 5 = 0 THEN NULL ELSE 1 END, 'fitness-start', '健身入門銷售頁', '名單 ' || g, '0900' || lpad(g::text, 6, '0'),
       CASE WHEN g % 2 = 0 THEN 'lead' || g || '@example.test' END, NULL, NULL,
       jsonb_build_object('goal', (ARRAY['減脂', '增肌', '體態'])[1 + g % 3], 'age', 20 + g), '摘要 ' || g,
       (ARRAY['new', 'contacted', 'booked', 'closed', 'spam'])[1 + g % 5], NULL,
       timestamptz '2026-11-01 00:00:00+00' + (g || ' hours')::interval, timestamptz '2026-11-01 00:00:00+00' + (g || ' hours')::interval
FROM generate_series(1, 27) g;
