-- =====================================================================
-- 33 — G3(認證 / OAuth / 教學影片)對照案例用的假資料。全部虛構,email 一律 @example.test。
-- 明確 id 一律 3000–3999(分工表 §2 規矩)。密碼雜湊 = bcrypt("g3-fake-password-1"),只用在對照環境。
-- =====================================================================
INSERT INTO public.users (user_id, username, email, password_hash, phone_number, display_name, avatar_url, avatar_base64,
                          email_verified, is_active, last_login_at, created_at, updated_at, deleted_at, auth_provider) VALUES
 (3001, 'g3_login', 'g3.login@example.test', '$2a$10$R25gNUoS7eX1sLbSm8kHceEFj.1zrXAgUSH7tqC8g8AWKB6t5dO1m', '0911300001', 'G3 登入測試',
  'https://cdn.example.test/avatar/g3.webp', NULL, true, true, '2026-11-01 01:02:03.456789', '2026-10-01 00:00:00', '2026-11-01 01:02:03.456789', NULL, 'local'),
 (3002, 'g3_admin', 'g3.admin@example.test', '$2a$10$R25gNUoS7eX1sLbSm8kHceEFj.1zrXAgUSH7tqC8g8AWKB6t5dO1m', NULL, NULL,
  NULL, 'data:image/png;base64,AAAA', false, true, NULL, '2026-10-02 00:00:00', '2026-10-02 00:00:00', NULL, 'local'),
 (3003, 'g3_inactive', 'g3.inactive@example.test', '$2a$10$R25gNUoS7eX1sLbSm8kHceEFj.1zrXAgUSH7tqC8g8AWKB6t5dO1m', NULL, '停用',
  NULL, NULL, false, false, NULL, '2026-10-03 00:00:00', '2026-10-03 00:00:00', NULL, 'local'),
 (3004, 'g3_deleted', 'g3.deleted@example.test', '$2a$10$R25gNUoS7eX1sLbSm8kHceEFj.1zrXAgUSH7tqC8g8AWKB6t5dO1m', NULL, '已刪',
  NULL, NULL, false, true, NULL, '2026-10-04 00:00:00', '2026-10-04 00:00:00', '2026-11-04 00:00:00', 'local'),
 (3005, 'g3_social_only', 'g3.social@example.test', '', NULL, '只有 Google',
  NULL, NULL, true, true, NULL, '2026-10-05 00:00:00', '2026-10-05 00:00:00', NULL, 'google'),
 (3006, 'g3_two_social', 'g3.two@example.test', '', NULL, '兩個社群',
  NULL, NULL, true, true, NULL, '2026-10-06 00:00:00', '2026-10-06 00:00:00', NULL, 'multiple'),
 (3007, 'g3_wl_inactive', 'g3.wl.inactive@example.test', '$2a$10$R25gNUoS7eX1sLbSm8kHceEFj.1zrXAgUSH7tqC8g8AWKB6t5dO1m', NULL, '白名單停用',
  NULL, NULL, true, true, NULL, '2026-10-07 00:00:00', '2026-10-07 00:00:00', NULL, 'local');

INSERT INTO public.admin_whitelist (whitelist_id, email, phone_number, added_by, note, is_active, created_at, updated_at, display_name) VALUES
 (3001, 'g3.admin@example.test', NULL, NULL, 'G3 測試管理員', true, '2026-10-02 00:00:00', '2026-10-02 00:00:00', 'G3 管理員'),
 (3002, 'g3.wl.inactive@example.test', NULL, NULL, 'G3 停用白名單', false, '2026-10-07 00:00:00', '2026-10-07 00:00:00', ''),
 (3003, 'g3.future.admin@example.test', NULL, NULL, 'G3 還沒註冊的管理員', true, '2026-10-08 00:00:00', '2026-10-08 00:00:00', '');

INSERT INTO public.user_social_accounts (social_account_id, user_id, provider, provider_user_id, provider_email, provider_display_name,
                                         provider_avatar_url, google_email_verified, access_token, raw_profile, last_login_at, created_at, updated_at) VALUES
 (3001, 3005, 'google', 'g3-google-sub-5', 'g3.social@example.test', '只有 Google', NULL, true, 'fake-access-token-3001',
  '{"sub": "g3-google-sub-5", "name": "只有 Google"}'::jsonb, '2026-11-05 00:00:00', '2026-10-05 00:00:00', '2026-11-05 00:00:00'),
 (3002, 3006, 'google', 'g3-google-sub-6', 'g3.two@example.test', '兩個社群', NULL, true, NULL, NULL, NULL, '2026-10-06 00:00:00', '2026-10-06 00:00:00'),
 (3003, 3006, 'line', 'Ug3line0000006', NULL, '兩個社群 LINE', 'https://profile.line-scdn.example.test/x', NULL, NULL, NULL, NULL, '2026-10-06 00:00:00', '2026-10-06 00:00:00'),
 (3004, 3003, 'google', 'g3-google-sub-inactive', 'g3.inactive@example.test', '停用', NULL, true, NULL, NULL, NULL, '2026-10-03 00:00:00', '2026-10-03 00:00:00');

-- 教學影片:32 碼 hex 的 loom_id(測唯一索引 uniq_lesson_loom_id_active)
INSERT INTO public.lesson_videos (id, title, provider, loom_id, loom_url, thumbnail_url, is_published, sort_order, view_count, created_at, updated_at)
VALUES (3001, 'G3 唯一索引測試', 'loom', 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', 'https://www.loom.com/share/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
        'https://cdn.loom.com/sessions/thumbnails/g3.jpg', true, 50, 0, '2026-10-01 00:00:00+00', '2026-10-01 00:00:00+00');

-- 圖片清理 cron(imageCron 步驟 2:軟刪除超過 30 天、仍留著圖片欄位 / 內文含 storage 網址的實體)
INSERT INTO public.courses (course_id, course_title, course_slug, price, status, course_thumbnail_url, course_banner_url, course_content, course_content_en,
                            created_at, updated_at, deleted_at) VALUES
 (3001, 'G3 已刪除課程(有圖)', 'g3-deleted-with-images', 100, 'draft', 'https://res.cloudinary.com/demo/g3.jpg', NULL,
  '<p><img src="https://cdn.example.test/storage/v1/object/public/course-images/3001/a.webp"></p>', NULL,
  '2025-12-01 00:00:00', '2026-01-01 00:00:00', '2026-01-01 00:00:00'),
 (3002, 'G3 已刪除課程(無圖)', 'g3-deleted-no-images', 100, 'draft', NULL, NULL, '<p>純文字</p>', NULL,
  '2025-12-01 00:00:00', '2026-01-01 00:00:00', '2026-01-01 00:00:00'),
 (3003, 'G3 剛刪除課程', 'g3-deleted-recently', 100, 'draft', 'https://res.cloudinary.com/demo/g3b.jpg', NULL, NULL, NULL,
  '2025-12-01 00:00:00', '2026-11-15 00:00:00', '2026-11-15 00:00:00');

INSERT INTO public.lesson_videos (id, title, provider, loom_id, loom_url, thumbnail_url, is_published, sort_order, view_count, created_at, updated_at, deleted_at)
VALUES (3002, 'G3 已刪除影片', 'loom', 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb', 'https://www.loom.com/share/bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
        'https://cdn.loom.com/sessions/thumbnails/g3del.jpg', false, 51, 0, '2025-12-01 00:00:00+00', '2026-01-01 00:00:00+00', '2026-01-01 00:00:00+00');

INSERT INTO public.articles (article_id, article_title, article_slug, status, article_thumbnail_url, article_banner_url, article_content, article_content_en,
                             created_at, updated_at, deleted_at) VALUES
 (3001, 'G3 已刪除文章', 'g3-deleted-article', 'draft', NULL, 'https://res.cloudinary.com/demo/g3art.jpg', '<p>x</p>',
  '<img src="https://cdn.example.test/storage/v1/object/public/article-images/3001/b.webp">',
  '2025-12-01 00:00:00', '2026-01-01 00:00:00', '2026-01-01 00:00:00');
