-- =====================================================================
-- 34 — G4(notes)補充假資料:只新增列,不改既有列;id 用 4000–4999。
--   * 筆記本 4001:client = user 5(member2),course 1 —— user 5 沒有 course 1 的授權
--     → 「是筆記本的客戶、但課程授權無效」的分支(列表過濾掉、樹 / 頁 404)
--   * 筆記本 1 底下補一棵較深的子樹(搬移時要重寫 ancestors 前綴)+ 一個同層目標頁 + 子樹內一個已刪除頁
-- 只有 routes/notes.ts 讀寫 notebooks / note_pages,不影響他組案例。
-- =====================================================================
INSERT INTO public.notebooks (id, client_user_id, course_id, title, root_page_id, created_at, updated_at, deleted_at, sort_order) VALUES
 (4001, 5, 1, '陳小華 無授權的筆記本', 4010, '2026-11-06 00:00:00+00', '2026-11-06 00:00:00+00', NULL, 3);

INSERT INTO public.note_pages (id, notebook_id, parent_id, ancestors, type, title, icon, content, categories, category_id, sort_order, version, created_by, updated_by, created_at, updated_at, deleted_at) VALUES
 (4010, 4001, NULL, '{}', 'database', '陳小華 無授權的筆記本', NULL, NULL, '[]', NULL, 0, 1, 1, 1, '2026-11-06 00:00:00+00', '2026-11-06 00:00:00+00', NULL),
 (4001, 1, 3, '{1,2,3}', 'page', '子頁 A', NULL, NULL, NULL, NULL, 1.5, 1, 1, 1, '2026-11-18 02:00:00+00', '2026-11-18 02:00:00+00', NULL),
 (4002, 1, 4001, '{1,2,3,4001}', 'page', '孫頁 B', '🌱', '[{"type": "paragraph", "content": []}]', NULL, NULL, 1.75, 4, 3, 3, '2026-11-18 03:00:00+00', '2026-11-18 03:00:00.5+00', NULL),
 (4003, 1, 1, '{1}', 'page', '搬移目標頁', NULL, NULL, NULL, NULL, 5, 1, 1, 1, '2026-11-18 04:00:00+00', '2026-11-18 04:00:00+00', NULL),
 (4004, 1, 4001, '{1,2,3,4001}', 'page', '子樹內已刪除頁', NULL, NULL, NULL, NULL, 1.8, 1, 1, 1, '2026-11-18 05:00:00+00', '2026-11-18 05:00:00+00', '2026-11-19 00:00:00+00');
