/** routes/landing.ts —— 模板 / 專案 / 欄位值 / 名單。含規劃書點名的 landing.ts:181 / :397(lp_templates 多對一嵌入)與 view 查詢 */
import { defineCases } from "../lib/define.js";
import { PNG_A, PNG_B, PNG_C, PNG_D, png, dataUrl, SEED } from "../lib/mediaFixtures.js";

const KD03 = { id: "KD-03", reason: "offset 超過總數:舊 PostgREST 416 → 500;新回空清單" };

export default defineCases("landing", [
  // GET /templates
  { name: "模板列表(text[] contains 篩選)", method: "GET", path: "/api/landing/templates?tag=fitness" },
  { name: "模板列表 預設", method: "GET", path: "/api/landing/templates" },
  { name: "模板列表 page_kind + animation + featured", method: "GET", path: "/api/landing/templates?page_kind=brand_narrative&animation=aos&featured=1" },
  { name: "模板列表 重複 tag(陣列)", method: "GET", path: "/api/landing/templates?tag=fitness&tag=coach" },
  { name: "模板列表 tag 不存在", method: "GET", path: "/api/landing/templates?tag=%E5%93%81%E7%89%8C2" },
  { name: "模板列表 分頁 limit=1 page=2", method: "GET", path: "/api/landing/templates?page=2&limit=1" },
  { name: "模板列表 超過最後一頁", method: "GET", path: "/api/landing/templates?page=9&limit=1", knownDiff: KD03 },
  // GET /templates/:id
  { name: "模板詳情 含選項", method: "GET", path: "/api/landing/templates/1?include_options=1" },
  { name: "模板詳情 不含選項", method: "GET", path: "/api/landing/templates/2" },
  { name: "模板詳情 停用 → 404", method: "GET", path: "/api/landing/templates/3" },
  { name: "模板詳情 id 錯 → 400", method: "GET", path: "/api/landing/templates/abc", expectStatus: 400 },
  // GET /templates/:id/variants
  { name: "樣式方案", method: "GET", path: "/api/landing/templates/1/variants" },
  { name: "樣式方案 沒有", method: "GET", path: "/api/landing/templates/2/variants" },
  { name: "樣式方案 id 錯 → 400", method: "GET", path: "/api/landing/templates/0/variants", expectStatus: 400 },
  // GET /projects/slug/:slug
  { name: "依 slug 取銷售頁(嵌入 lp_templates)", method: "GET", path: "/api/landing/projects/slug/fitness-start" },
  { name: "依 slug 另一頁(variant 2 合併 color_vars)", method: "GET", path: "/api/landing/projects/slug/expired-page" },
  { name: "依 slug 不存在 → 404", method: "GET", path: "/api/landing/projects/slug/no-such-page" },
  // GET /projects/published
  { name: "已發布清單", method: "GET", path: "/api/landing/projects/published" },
  // GET /projects
  { name: "專案列表", as: "admin", method: "GET", path: "/api/landing/projects" },
  { name: "專案列表 status=draft", as: "admin", method: "GET", path: "/api/landing/projects?status=draft" },
  { name: "專案列表 分頁", as: "coach", method: "GET", path: "/api/landing/projects?page=2&limit=2" },
  { name: "專案列表 超過最後一頁", as: "admin", method: "GET", path: "/api/landing/projects?page=5&limit=2", knownDiff: KD03 },
  { name: "專案列表 會員 → 403", as: "member", method: "GET", path: "/api/landing/projects", expectStatus: 403 },
  // GET /projects/:id
  { name: "銷售頁詳情(嵌入 lp_templates(*))", as: "admin", method: "GET", path: "/api/landing/projects/1" },
  { name: "銷售頁詳情 草稿", as: "admin", method: "GET", path: "/api/landing/projects/2" },
  { name: "銷售頁詳情 不存在 → 404", as: "admin", method: "GET", path: "/api/landing/projects/999" },
  // POST /projects
  {
    name: "建立專案", as: "admin", method: "POST", path: "/api/landing/projects",
    body: { template_id: "1", project_name: "  新頁面  ", customer_name: "客戶 A", course_id: "1", custom_slug: " New-Page ",
      seo_keywords: ["健身", "教練"], settings_json: { theme: "dark", n: 1 } },
    write: true,
    ignore: [{ path: "$.project_code", reason: "project_code 含 Math.random() 亂數(LP_日期_XXXX),兩邊必然不同" }],
    ignoreColumns: [{ column: "lp_projects.project_code", reason: "project_code 含 Math.random() 亂數,兩邊必然不同;其他欄照樣比" }],
  },
  {
    name: "建立專案 最少欄位(course_id 非數字 → null)", as: "admin", method: "POST", path: "/api/landing/projects",
    body: { template_id: 2, project_name: "最少", course_id: "abc", seo_keywords: "not-array" },
    write: true,
    ignore: [{ path: "$.project_code", reason: "project_code 含 Math.random() 亂數,兩邊必然不同" }],
    ignoreColumns: [{ column: "lp_projects.project_code", reason: "project_code 含 Math.random() 亂數,兩邊必然不同;其他欄照樣比" }],
  },
  { name: "建立專案 缺必填 → 400", as: "admin", method: "POST", path: "/api/landing/projects", body: { project_name: "x" }, write: true, expectStatus: 400 },
  { name: "建立專案 模板停用 → 404", as: "admin", method: "POST", path: "/api/landing/projects", body: { template_id: 3, project_name: "x" }, write: true, expectStatus: 404 },
  { name: "建立專案 模板 id 非數字 → 404", as: "admin", method: "POST", path: "/api/landing/projects", body: { template_id: "abc", project_name: "x" }, write: true, expectStatus: 404 },
  { name: "建立專案 slug 重複 → 500", knownDiff: { id: "KD-20", reason: "P-22:唯一值重複 → 409(舊:一律 500;utils/httpStatus.ts dbErrorStatus)" }, as: "admin", method: "POST", path: "/api/landing/projects", body: { template_id: 1, project_name: "x", custom_slug: "fitness-start" }, write: true, expectStatus: 500 },
  // PUT /projects/:id
  { name: "更新專案 發布(自動 published_at)", as: "admin", method: "PUT", path: "/api/landing/projects/2",
    body: { status: "published", custom_slug: "p2", seo_keywords: ["a"], settings_json: { x: [1, 2] }, variant_id: 1, unknown_key: 1 }, write: true },
  { name: "更新專案 欄位設 null", as: "admin", method: "PUT", path: "/api/landing/projects/1", body: { customer_name: null, course_id: null, expires_at: "2027-01-01T00:00:00Z" }, write: true },
  { name: "更新專案 settings_json null → 500(NOT NULL)", knownDiff: { id: "KD-20", reason: "P-22:壞輸入 → 400(舊:一律 500;utils/httpStatus.ts dbErrorStatus)" }, as: "admin", method: "PUT", path: "/api/landing/projects/1", body: { settings_json: null }, write: true, expectStatus: 500 },
  { name: "更新專案 status 無效 → 400", as: "admin", method: "PUT", path: "/api/landing/projects/1", body: { status: "x" }, write: true, expectStatus: 400 },
  { name: "更新專案 沒有可更新欄位 → 400", as: "admin", method: "PUT", path: "/api/landing/projects/1", body: { foo: 1 }, write: true, expectStatus: 400 },
  { name: "更新專案 不存在 → 500", knownDiff: { id: "KD-20", reason: "P-22:要更新 / 刪除的列不存在 → 404(舊:一律 500;utils/httpStatus.ts dbErrorStatus)" }, as: "admin", method: "PUT", path: "/api/landing/projects/999", body: { project_name: "x" }, write: true, expectStatus: 500 },
  // PUT /projects/:id/fields
  { name: "欄位值 upsert(覆蓋 + 新增)", as: "admin", method: "PUT", path: "/api/landing/projects/1/fields",
    body: { values: [
      { field_id: 1, value_text: "新標題" },
      { field_id: 3, sort_order: 1, value_json: { items: [1, 2] }, cloudinary_url: "https://res.cloudinary.com/x/y.jpg" },
      { field_id: 2, sort_order: 5, value_text: 123 },
      "not-an-object",
    ] }, write: true },
  { name: "欄位值 value_json 是字串", as: "coach", method: "PUT", path: "/api/landing/projects/3/fields",
    body: { values: [{ field_id: 2, value_json: "plain" }] }, write: true },
  { name: "欄位值 field_id 不存在 → 500", knownDiff: { id: "KD-20", reason: "P-22:壞輸入 → 400(舊:一律 500;utils/httpStatus.ts dbErrorStatus)" }, as: "admin", method: "PUT", path: "/api/landing/projects/1/fields", body: { values: [{ field_id: 999 }] }, write: true, expectStatus: 500 },
  { name: "欄位值 field_id 非數字 → 500", knownDiff: { id: "KD-20", reason: "P-22:壞輸入 → 400(舊:一律 500;utils/httpStatus.ts dbErrorStatus)" }, as: "admin", method: "PUT", path: "/api/landing/projects/1/fields", body: { values: [{ field_id: "abc" }] }, write: true, expectStatus: 500 },
  { name: "欄位值 同一批重複鍵 → 500", knownDiff: { id: "KD-20", reason: "P-22:壞輸入 → 400(舊:一律 500;utils/httpStatus.ts dbErrorStatus)" }, as: "admin", method: "PUT", path: "/api/landing/projects/1/fields",
    body: { values: [{ field_id: 1 }, { field_id: 1 }] }, write: true, expectStatus: 500 },
  { name: "欄位值 空陣列 → 400", as: "admin", method: "PUT", path: "/api/landing/projects/1/fields", body: { values: [] }, write: true, expectStatus: 400 },
  { name: "欄位值 沒有有效列 → 400", as: "admin", method: "PUT", path: "/api/landing/projects/1/fields", body: { values: [{ x: 1 }] }, write: true, expectStatus: 400 },
  { name: "欄位值 專案不存在 → 404", as: "admin", method: "PUT", path: "/api/landing/projects/999/fields", body: { values: [{ field_id: 1 }] }, write: true, expectStatus: 404 },
  // DELETE /projects/:id
  { name: "刪除專案(CASCADE 欄位值 + 清 lp-images)", as: "admin", method: "DELETE", path: "/api/landing/projects/3", write: true },
  { name: "刪除專案 不存在(仍 success)", as: "admin", method: "DELETE", path: "/api/landing/projects/999", write: true },
  { name: "刪除專案 id 錯 → 400", as: "admin", method: "DELETE", path: "/api/landing/projects/abc", write: true, expectStatus: 400 },
  // 圖片(只有 Storage)
  { name: "上傳圖片 沒附檔 → 400", as: "admin", method: "POST", path: "/api/landing/projects/1/images", body: {}, write: true, expectStatus: 400 },
  { name: "刪除圖片", as: "admin", method: "DELETE", path: "/api/landing/projects/1/images", body: { path: "1/1700000000000.webp" }, write: true },
  { name: "刪除圖片 path 格式錯 → 400", as: "admin", method: "DELETE", path: "/api/landing/projects/1/images", body: { path: "../x" }, write: true, expectStatus: 400 },
  // POST /leads
  { name: "報名 寫入", method: "POST", path: "/api/landing/leads",
    body: { name: " 王<b>小明</b> ", phone: "0912345678", email: "ming@example.test", summary: "第一題:A\n第二題:B",
      project_id: 1, project_slug: "fitness-start", project_name: "健身入門", line_id: "ming", answers: { q1: "A", q2: ["B", "C"] } }, write: true },
  { name: "報名 最少欄位(answers 不是物件 → {})", method: "POST", path: "/api/landing/leads",
    body: { name: "小華", phone: "0911", project_id: "abc", answers: [1, 2] }, write: true },
  { name: "報名 project_id 不存在(FK)→ 寫入失敗也沒寄信 → 500", method: "POST", path: "/api/landing/leads",
    body: { name: "小華", phone: "0911", project_id: 999 }, write: true, expectStatus: 500 },
  { name: "報名 蜜罐 → 靜默成功", method: "POST", path: "/api/landing/leads", body: { name: "bot", phone: "1", website: "x" }, write: true },
  { name: "報名 缺電話 → 400", method: "POST", path: "/api/landing/leads", body: { name: "x" }, write: true, expectStatus: 400 },
  { name: "報名 email 錯 → 400", method: "POST", path: "/api/landing/leads", body: { name: "x", phone: "1", email: "bad" }, write: true, expectStatus: 400 },
  // GET /leads
  { name: "名單列表 分頁 + count", as: "admin", method: "GET", path: "/api/landing/leads?page=2&limit=10" },
  { name: "名單列表 預設", as: "admin", method: "GET", path: "/api/landing/leads" },
  { name: "名單列表 status 篩選", as: "admin", method: "GET", path: "/api/landing/leads?status=booked" },
  { name: "名單列表 status 不在白名單 → 不篩", as: "admin", method: "GET", path: "/api/landing/leads?status=xxx&limit=3" },
  { name: "名單列表 搜尋電話", as: "admin", method: "GET", path: "/api/landing/leads?search=000000001" },
  { name: "名單列表 搜尋 email + status", as: "coach", method: "GET", path: "/api/landing/leads?search=example&status=spam" },
  { name: "名單列表 超過最後一頁", as: "admin", method: "GET", path: "/api/landing/leads?page=10&limit=10", knownDiff: KD03 },
  { name: "名單列表 未登入 → 401", method: "GET", path: "/api/landing/leads", expectStatus: 401 },
  // GET /leads/stats
  { name: "名單統計", as: "admin", method: "GET", path: "/api/landing/leads/stats" },
  // GET /leads/:id
  { name: "名單詳情", as: "admin", method: "GET", path: "/api/landing/leads/2" },
  { name: "名單詳情 不存在 → 404", as: "admin", method: "GET", path: "/api/landing/leads/999" },
  { name: "名單詳情 id 錯 → 400", as: "admin", method: "GET", path: "/api/landing/leads/x", expectStatus: 400 },
  // PUT /leads/:id/status
  { name: "名單狀態", as: "admin", method: "PUT", path: "/api/landing/leads/5/status", body: { status: "contacted" }, write: true },
  { name: "名單狀態 無效 → 400", as: "admin", method: "PUT", path: "/api/landing/leads/5/status", body: { status: "x" }, write: true, expectStatus: 400 },
  { name: "名單狀態 不存在 → 404", as: "admin", method: "PUT", path: "/api/landing/leads/999/status", body: { status: "new" }, write: true, expectStatus: 404 },
  // PUT /leads/:id/note
  { name: "名單備註", as: "admin", method: "PUT", path: "/api/landing/leads/5/note", body: { coach_note: "已打電話" }, write: true },
  { name: "名單備註 清空 → null", as: "admin", method: "PUT", path: "/api/landing/leads/5/note", body: {}, write: true },
  { name: "名單備註 不存在 → 404", as: "admin", method: "PUT", path: "/api/landing/leads/999/note", body: { coach_note: "x" }, write: true, expectStatus: 404 },
  // DELETE /leads/:id
  { name: "名單刪除", as: "admin", method: "DELETE", path: "/api/landing/leads/1", write: true },
  { name: "名單刪除 不存在 → 404", as: "admin", method: "DELETE", path: "/api/landing/leads/999", write: true, expectStatus: 404 },
  { name: "名單刪除 會員 → 403", as: "member", method: "DELETE", path: "/api/landing/leads/1", write: true, expectStatus: 403 },

  // ── W6:lp-images 上傳 / 刪除 ──
  { name: "W6 上傳圖片 成功(sharp → webp,{projectId}/{ts}.webp)", as: "admin", method: "POST", path: "/api/landing/projects/1/images", write: true,
    multipart: { files: [png("image", PNG_A)] } },
  { name: "W6 上傳圖片 會員 → 403", as: "member", method: "POST", path: "/api/landing/projects/1/images", write: true, expectStatus: 403,
    multipart: { files: [png("image", PNG_A)] } },
  { name: "W6 上傳圖片 壞圖 → 500", as: "admin", method: "POST", path: "/api/landing/projects/1/images", write: true, expectStatus: 500,
    multipart: { files: [{ field: "image", filename: "x.png", contentType: "image/png", data: "not an image" }] } },
  { name: "W6 刪除圖片 不存在的檔 → 仍成功", as: "admin", method: "DELETE", path: "/api/landing/projects/1/images", body: { path: "1/1799999999999.webp" }, write: true },
]);
