-- =====================================================================
-- 31 — G1(聊天 / 通知 / 清理 cron)補充假資料。全部虛構。
-- 規矩:明寫的 uuid 用 10000000-… 開頭;int 主鍵交給序列(不寫死,避免與別組撞)。
-- =====================================================================

-- ---------- chatCron:過期訊息(含圖片)、會被清成空對話的舊群組、7 天內的空對話 ----------
INSERT INTO public.chat_conversations (id, type, title, created_by, last_message_at, created_at) VALUES
 ('10000000-0000-4000-8000-000000000001', 'group', '十月舊群(訊息都過期)', 1, '2026-10-02 00:00:00+00', '2026-10-01 00:00:00+00'),
 ('10000000-0000-4000-8000-000000000002', 'dm', '', 10, '2026-11-19 00:00:00+00', '2026-11-19 00:00:00+00');
INSERT INTO public.chat_participants (conversation_id, user_id, role, joined_at, last_read_at, left_at) VALUES
 ('10000000-0000-4000-8000-000000000001', 1, 'admin',  '2026-10-01 00:00:00+00', '2026-10-02 00:00:00+00', NULL),
 ('10000000-0000-4000-8000-000000000001', 10, 'member', '2026-10-01 00:00:00+00', '2026-10-01 00:00:00+00', NULL),
 ('10000000-0000-4000-8000-000000000002', 10, 'member', '2026-11-19 00:00:00+00', '2026-11-19 00:00:00+00', NULL),
 ('10000000-0000-4000-8000-000000000002', 2, 'admin',  '2026-11-19 00:00:00+00', '2026-11-19 00:00:00+00', NULL);
ALTER TABLE public.chat_messages DISABLE TRIGGER USER;
INSERT INTO public.chat_messages (conversation_id, sender_id, content, image_url, image_path, expires_at, created_at, message_type) VALUES
 ('10000000-0000-4000-8000-000000000001', 1, '', 'https://cdn.example.test/storage/v1/object/public/chat-images/10000000-0000-4000-8000-000000000001/old-a.webp',
  '10000000-0000-4000-8000-000000000001/old-a.webp', '2026-10-08 00:00:00+00', '2026-10-01 00:00:00+00', 'user'),
 ('10000000-0000-4000-8000-000000000001', 10, '舊照片', 'https://cdn.example.test/storage/v1/object/public/chat-images/10000000-0000-4000-8000-000000000001/old-b.png',
  '10000000-0000-4000-8000-000000000001/old-b.png', '2026-10-09 00:00:00+00', '2026-10-02 00:00:00+00', 'user'),
 ('10000000-0000-4000-8000-000000000001', 10, '過期文字', NULL, NULL, '2026-10-09 00:00:00+00', '2026-10-02 00:00:00+00', 'user');
ALTER TABLE public.chat_messages ENABLE TRIGGER USER;

-- ---------- 過期通知 / 過期悄悄話 ----------
INSERT INTO public.notifications (user_id, type, title, body, link, metadata, is_read, created_at, expires_at) VALUES
 (10, 'system', '過期通知', '', NULL, NULL, false, '2026-10-01 00:00:00+00', '2026-10-08 00:00:00+00');
INSERT INTO public.whispers (name, contact, message, ip_hash, created_at, expires_at) VALUES
 ('過期', '0912000111', '三十天前的悄悄話', NULL, '2026-09-01 00:00:00+00', '2026-10-01 00:00:00+00');

-- ---------- chat:曾離開群組的成員(member2 = user 5)、同一對人的第二個 DM(user 5 ↔ 2)----------
INSERT INTO public.chat_conversations (id, type, title, created_by, last_message_at, created_at) VALUES
 ('10000000-0000-4000-8000-000000000003', 'group', '離開過的群', 1, '2026-11-19 09:00:00+00', '2026-11-15 00:00:00+00'),
 ('10000000-0000-4000-8000-000000000004', 'dm', '', 2, '2026-11-16 00:00:00+00', '2026-11-16 00:00:00+00');
INSERT INTO public.chat_participants (conversation_id, user_id, role, joined_at, last_read_at, left_at) VALUES
 ('10000000-0000-4000-8000-000000000003', 1, 'admin',  '2026-11-15 00:00:00+00', '2026-11-15 00:00:00+00', NULL),
 ('10000000-0000-4000-8000-000000000003', 5, 'member', '2026-11-15 00:00:00+00', '2026-11-15 00:00:00+00', '2026-11-18 00:00:00+00'),
 ('10000000-0000-4000-8000-000000000003', 3, 'member', '2026-11-15 00:00:00+00', '2026-11-15 00:00:00+00', NULL),
 ('10000000-0000-4000-8000-000000000004', 5, 'member', '2026-11-16 00:00:00+00', '2026-11-16 00:00:00+00', NULL),
 ('10000000-0000-4000-8000-000000000004', 2, 'member', '2026-11-16 00:00:00+00', '2026-11-16 00:00:00+00', NULL);
ALTER TABLE public.chat_messages DISABLE TRIGGER USER;
INSERT INTO public.chat_messages (conversation_id, sender_id, content, image_url, image_path, expires_at, created_at, message_type) VALUES
 ('10000000-0000-4000-8000-000000000003', 1, '離開前的訊息', NULL, NULL, '2026-11-24 00:00:00+00', '2026-11-17 00:00:00+00', 'user'),
 ('10000000-0000-4000-8000-000000000003', 5, '', 'https://cdn.example.test/storage/v1/object/public/chat-images/10000000-0000-4000-8000-000000000003/pic.webp',
  '10000000-0000-4000-8000-000000000003/pic.webp', '2026-11-24 00:00:00+00', '2026-11-17 12:00:00+00', 'user'),
 ('10000000-0000-4000-8000-000000000003', 1, '陳小華 離開了群組', NULL, NULL, '2026-11-25 00:00:00+00', '2026-11-18 00:00:00+00', 'system'),
 ('10000000-0000-4000-8000-000000000003', 3, '離開後的訊息', NULL, NULL, '2026-11-26 00:00:00+00', '2026-11-19 09:00:00+00', 'user');
ALTER TABLE public.chat_messages ENABLE TRIGGER USER;
