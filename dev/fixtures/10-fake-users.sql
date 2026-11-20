-- =====================================================================
-- 10 — 假使用者 / 管理員白名單(全部虛構;email 一律 @example.test,電話 09xx000xxx)
-- 不含任何真實個資。身分對照(tests 用同一組 id 簽 JWT,見 backend/__contract__/identities.ts):
--   1 coach   —— coach_profile.user_id = 1,且在 admin_whitelist(教練本人 = 管理員)
--   2 admin   —— admin_whitelist(開發者 / 網站管理員),不是教練
--   3 member  —— 一般會員(資料最多:訂單、預約、聊天、筆記本、回饋單…)
--   4..12     —— 各種邊界:無 display_name、Unicode、社群登入、軟刪除、停用、微秒時間、null 時間
-- =====================================================================
INSERT INTO public.users (user_id, auth_id, username, email, password_hash, phone_number, display_name, avatar_url,
                          email_verified, is_active, last_login_at, created_at, updated_at, deleted_at, avatar_base64, auth_provider) VALUES
 (1, NULL, 'coach_aaron', 'coach.aaron@example.test', '$2a$10$abcdefghijklmnopqrstuuJ0d1fake0hash0coach000000000000', '0911000001', 'Aaron 教練', 'https://cdn.example.test/avatar/coach.webp', true, true, '2026-11-20 09:15:30.123456', '2025-06-01 08:00:00', '2026-11-20 09:15:30.123456', NULL, NULL, 'local'),
 (2, NULL, 'dev_admin', 'admin.dev@example.test', '$2a$10$abcdefghijklmnopqrstuuJ0d1fake0hash0admin000000000000', NULL, 'Dev 小恩', NULL, true, true, '2026-11-19 22:00:01', '2025-06-02 10:00:00', '2026-11-19 22:00:01', NULL, NULL, 'local'),
 (3, NULL, 'member_amy', 'amy.member@example.test', '$2a$10$abcdefghijklmnopqrstuuJ0d1fake0hash0amy00000000000000', '0911000003', 'Amy 林', 'https://cdn.example.test/avatar/amy.webp', true, true, '2026-11-21 01:02:03.000001', '2025-09-10 12:34:56.789', '2026-11-21 01:02:03.000001', NULL, 'data:image/webp;base64,UklGRhYAAABXRUJQVlA4IAoAAAAwAQCdASoBAAEAAUAmJaQAA3AA/v89WAAAAA==', 'local'),
 (4, NULL, 'member_bob', 'bob.member@example.test', '$2a$10$abcdefghijklmnopqrstuuJ0d1fake0hash0bob00000000000000', NULL, NULL, NULL, false, true, NULL, '2025-10-01 00:00:00', '2025-10-01 00:00:00', NULL, NULL, 'local'),
 (5, NULL, '陳小華', 'hua.chen@example.test', '', '0911000005', '陳小華 🏋️', 'https://cdn.example.test/avatar/hua.webp', true, true, '2026-11-01 13:00:00', '2025-11-11 11:11:11', '2026-11-01 13:00:00', NULL, NULL, 'google'),
 (6, NULL, 'line_user_6', 'line_U0000006@oauth.local', '', NULL, 'LINE 使用者', 'https://profile.example.test/line6.jpg', false, true, '2026-10-30 07:07:07', '2026-01-05 07:07:07', '2026-10-30 07:07:07', NULL, NULL, 'line'),
 (7, NULL, 'deleted_dan', 'dan.deleted@example.test', '$2a$10$abcdefghijklmnopqrstuuJ0d1fake0hash0dan00000000000000', NULL, 'Dan(已刪除)', NULL, true, false, '2026-02-02 02:02:02', '2025-12-12 12:12:12', '2026-03-01 00:00:00', '2026-03-01 00:00:00', NULL, 'local'),
 (8, NULL, 'inactive_ivy', 'ivy.inactive@example.test', '$2a$10$abcdefghijklmnopqrstuuJ0d1fake0hash0ivy00000000000000', '0911000008', 'Ivy', NULL, true, false, NULL, '2026-02-14 14:14:14', '2026-02-14 14:14:14', NULL, NULL, 'local'),
 (9, NULL, 'member_kai', 'kai.member@example.test', '$2a$10$abcdefghijklmnopqrstuuJ0d1fake0hash0kai00000000000000', NULL, 'Kai', NULL, true, true, '2026-11-15 15:15:15.5', '2026-11-02 03:04:05.678901', '2026-11-15 15:15:15.5', NULL, NULL, 'local'),
 (10, NULL, 'member_lee', 'lee.member@example.test', '$2a$10$abcdefghijklmnopqrstuuJ0d1fake0hash0lee00000000000000', NULL, 'Lee', NULL, true, true, '2026-11-18 18:18:18', '2026-11-05 05:05:05', '2026-11-18 18:18:18', NULL, NULL, 'local'),
 (11, NULL, 'member_mia', 'mia.member@example.test', '$2a$10$abcdefghijklmnopqrstuuJ0d1fake0hash0mia00000000000000', '0911000011', 'Mia', NULL, true, true, NULL, '2026-11-20 20:20:20', '2026-11-20 20:20:20', NULL, NULL, 'local'),
 (12, NULL, 'O''Brien_quote', 'obrien@example.test', '$2a$10$abcdefghijklmnopqrstuuJ0d1fake0hash0obr00000000000000', NULL, 'O''Brien "引號" \ 反斜線', NULL, true, true, NULL, '2026-11-21 00:00:00', '2026-11-21 00:00:00', NULL, NULL, 'local');
SELECT setval('public.users_user_id_seq', 12, true);

INSERT INTO public.admin_whitelist (whitelist_id, email, phone_number, added_by, note, is_active, created_at, updated_at, display_name) VALUES
 (1, 'coach.aaron@example.test', NULL, NULL, '教練本人', true, '2025-06-01 08:00:00', '2025-06-01 08:00:00', 'Aaron 教練'),
 (2, 'admin.dev@example.test', NULL, 1, '網站管理員', true, '2025-06-02 10:00:00', '2025-06-02 10:00:00', '小恩・網站管理員'),
 (3, NULL, '0911999001', 1, '只有手機的白名單', true, '2026-01-01 00:00:00', '2026-01-01 00:00:00', ''),
 (4, 'former.admin@example.test', NULL, 2, NULL, false, '2026-02-01 00:00:00', '2026-05-01 00:00:00', '前管理員');
SELECT setval('public.admin_whitelist_whitelist_id_seq', 4, true);
