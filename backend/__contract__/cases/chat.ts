/**
 * routes/chat.ts(G1 改寫:34 條查詢 / 11 端點)。含規劃書點名最難的 chat.ts:212(users!inner + 欄位改名 + 未讀數)。
 * 對話 / 身分(dev/fixtures/20-fake-data.sql + 31-g1-chat.sql):
 *   C1 = 00…01 DM(member ↔ coach)、C2 = 00…02 群組(coach 管理員、member、member2,user 9 已離開)、
 *   C3 = 00…03 DM(member2 ↔ admin)、C4 = 00…04 群組(admin 管理員、member,沒訊息)、
 *   L  = 10…03 群組(member2 在 11-18 離開)、D2 = 10…04 第二個 member2 ↔ admin DM
 * 圖片上傳(multipart):W6 補了案例(檔案系統最終狀態 + chat_messages 的 image_url / image_path 逐欄比)。
 */
import { defineCases, PARALLEL_NOTIFICATIONS } from "../lib/define.js";
import { PNG_A, PNG_B, PNG_C, PNG_D, png, dataUrl, SEED } from "../lib/mediaFixtures.js";

const C1 = "00000000-0000-4000-8000-000000000001";
const C2 = "00000000-0000-4000-8000-000000000002";
const C4 = "00000000-0000-4000-8000-000000000004";
const L = "10000000-0000-4000-8000-000000000003";

// 會新增 chat_conversations 列(主鍵 gen_random_uuid())的案例:整合時 runner 改成與列順序無關的整表比對,
// 原本縮小成只比 chat_participants 的 8 個案例已恢復完整比對(含失敗路徑留下的空對話那一列)。

/** chat.ts:212 / :466 的成員查詢原本沒有 order(PostgREST 實體順序);改寫後 ORDER BY cp.id(§3.5) */
const LIST_PARTS_UNORDERED = [{ path: "$[*].participants", reason: "原成員查詢沒有 order,PostgREST 回實體順序,順序未定義" }];
const USERS_UNORDERED = [{ path: "$", reason: "原 users 查詢沒有 order(PostgREST 實體順序;全量跑時 no-op UPDATE 會改變實體順序),順序未定義;改寫後 ORDER BY user_id" }];
const DETAIL_PARTS_UNORDERED = [{ path: "$.participants", reason: "原成員查詢沒有 order,PostgREST 回實體順序,順序未定義" }];

export default defineCases("chat", [
  // ---- 對話列表(chat.ts:212)----
  { name: "對話列表(會員)— !inner + 欄位改名 + 未讀數", as: "member", method: "GET", path: "/api/chat/conversations", unordered: LIST_PARTS_UNORDERED },
  { name: "對話列表(教練)", knownDiff: { id: "KD-16", reason: "P-14:每個對話各取最後一則(DISTINCT ON);假資料此對話兩則訊息 created_at 相同,新程式平手取 id 較大者,舊程式未定義" }, as: "coach", method: "GET", path: "/api/chat/conversations", unordered: LIST_PARTS_UNORDERED },
  { name: "對話列表 管理員", as: "admin", method: "GET", path: "/api/chat/conversations", unordered: LIST_PARTS_UNORDERED },
  { name: "對話列表 曾離開群組的會員(my_left_at、未讀 0)", as: "member2", method: "GET", path: "/api/chat/conversations", unordered: LIST_PARTS_UNORDERED },
  { name: "對話列表 沒有對話", as: "empty", method: "GET", path: "/api/chat/conversations", unordered: LIST_PARTS_UNORDERED },
  { name: "對話列表 未登入 → 401", method: "GET", path: "/api/chat/conversations", expectStatus: 401 },

  // ---- 建立 / 取得 DM ----
  { name: "DM 已存在 → _existing", as: "member", method: "POST", path: "/api/chat/conversations", body: { partnerId: 1 }, write: true },
  { name: "DM 只有共同群組 → 建新 DM", as: "member", method: "POST", path: "/api/chat/conversations", body: { partnerId: "5" }, write: true },
  { name: "DM 自己沒有任何對話 → 建新 DM", as: "empty", method: "POST", path: "/api/chat/conversations", body: { partnerId: 1 }, write: true },
  { name: "DM 同一對人已有兩個 DM(maybeSingle 多列 → 再建一個,既有行為)", knownDiff: { id: "KD-18", reason: "P-16:已有多個 DM → 回最早建立的那個(舊:maybeSingle 多列 → 再建一個新的)" }, as: "member2", method: "POST", path: "/api/chat/conversations", body: { partnerId: 2 }, write: true },
  { name: "DM 缺 partnerId → 400", as: "member", method: "POST", path: "/api/chat/conversations", body: {}, write: true, expectStatus: 400 },
  { name: "DM 對象是自己 → 400", as: "member", method: "POST", path: "/api/chat/conversations", body: { partnerId: 3 }, write: true, expectStatus: 400 },
  { name: "DM 對象不存在 → 500(留下空對話,既有行為)", knownDiff: { id: "KD-17", reason: "P-15:對象不存在 → 400(舊:插成員 FK 失敗 → 500 且留下空對話);建 DM 包交易" }, as: "member", method: "POST", path: "/api/chat/conversations", body: { partnerId: 9999 }, write: true, expectStatus: 500 },
  { name: "DM partnerId 非數字 → 500(留下空對話,既有行為)", knownDiff: { id: "KD-17", reason: "P-15:partnerId 非正整數 → 400(舊:22P02 → 500 且留下空對話)" }, as: "member", method: "POST", path: "/api/chat/conversations", body: { partnerId: "abc" }, write: true, expectStatus: 500 },
  { name: "DM 未登入 → 401", method: "POST", path: "/api/chat/conversations", body: { partnerId: 1 }, write: true, expectStatus: 401 },

  // ---- 建群組(白名單)----
  { name: "建群組(成員去重、自己是 admin)", as: "coach", method: "POST", path: "/api/chat/conversations/group", body: { title: "新群組", memberIds: [3, 5, "5", 1] }, write: true },
  { name: "建群組 管理員", as: "admin", method: "POST", path: "/api/chat/conversations/group", body: { title: "小恩的群", memberIds: [4] }, write: true },
  { name: "建群組 會員 → 403", as: "member", method: "POST", path: "/api/chat/conversations/group", body: { title: "x", memberIds: [5] }, write: true, expectStatus: 403 },
  { name: "建群組 缺 title → 400", as: "coach", method: "POST", path: "/api/chat/conversations/group", body: { memberIds: [3] }, write: true, expectStatus: 400 },
  { name: "建群組 memberIds 空 → 400", as: "coach", method: "POST", path: "/api/chat/conversations/group", body: { title: "x", memberIds: [] }, write: true, expectStatus: 400 },
  { name: "建群組 成員不存在 → 500(留下空對話,既有行為)", knownDiff: { id: "KD-17", reason: "P-15:成員不存在 → 400(舊:FK 失敗 → 500 且留下空群組);建群組包交易" }, as: "coach", method: "POST", path: "/api/chat/conversations/group", body: { title: "x", memberIds: [9999] }, write: true, expectStatus: 500 },

  // ---- 對話詳情(chat.ts:466)----
  { name: "對話詳情(群組,含成員)", as: "member", method: "GET", path: `/api/chat/conversations/${C2}`, unordered: DETAIL_PARTS_UNORDERED },
  { name: "對話詳情 DM 教練端", as: "coach", method: "GET", path: `/api/chat/conversations/${C1}`, unordered: DETAIL_PARTS_UNORDERED },
  { name: "對話詳情 已離開的成員(my_left_at)", as: "member2", method: "GET", path: `/api/chat/conversations/${L}`, unordered: DETAIL_PARTS_UNORDERED },
  { name: "對話詳情 非成員 → 403", as: "empty", method: "GET", path: `/api/chat/conversations/${C2}`, expectStatus: 403 },
  { name: "對話詳情 id 格式錯 → 403", as: "member", method: "GET", path: "/api/chat/conversations/not-a-uuid", expectStatus: 403 },

  // ---- 訊息列表 ----
  { name: "訊息 分頁 limit=10", as: "member", method: "GET", path: `/api/chat/conversations/${C1}/messages?limit=10` },
  { name: "訊息 預設 limit 50", as: "coach", method: "GET", path: `/api/chat/conversations/${C1}/messages` },
  { name: "訊息 before(往前翻頁)", as: "member", method: "GET", path: `/api/chat/conversations/${C1}/messages?limit=5&before=2026-11-20T00:20:00Z` },
  { name: "訊息 limit 超過 100 被夾住", as: "member", method: "GET", path: `/api/chat/conversations/${C1}/messages?limit=500` },
  { name: "訊息 已離開的成員只看到離開前", as: "member2", method: "GET", path: `/api/chat/conversations/${L}/messages` },
  { name: "訊息 已離開的成員 + before", as: "member2", method: "GET", path: `/api/chat/conversations/${L}/messages?before=2026-11-17T06:00:00Z` },
  { name: "訊息 before=yesterday(PG 特殊時間值,兩邊都接受)", as: "member", method: "GET", path: `/api/chat/conversations/${C1}/messages?before=yesterday` },
  { name: "訊息 before 格式錯 → 500", knownDiff: { id: "KD-20", reason: "P-22:壞輸入 → 400(舊:一律 500;utils/httpStatus.ts dbErrorStatus)" }, as: "member", method: "GET", path: `/api/chat/conversations/${C1}/messages?before=not-a-date`, expectStatus: 500 },
  { name: "訊息 非成員 → 403", as: "empty", method: "GET", path: `/api/chat/conversations/${C1}/messages`, expectStatus: 403 },
  { name: "訊息 對話 id 格式錯", as: "member", method: "GET", path: "/api/chat/conversations/not-a-uuid/messages", expectStatus: 403 },

  // ---- 送訊息(Realtime 廣播 + 通知其他成員)----
  { name: "傳訊息(含 Realtime 廣播)", as: "member", method: "POST", path: `/api/chat/conversations/${C1}/messages`, body: { content: "hi" }, write: true },
  // 群組選 L(只有一位 active 收件人):單一收件人,副作用順序固定 → 嚴格比對
  { name: "傳訊息 群組(標題含群名、長內容截斷)", as: "coach", method: "POST", path: `/api/chat/conversations/${L}/messages`,
    body: { content: `  ${"週六早上八點集合,".repeat(12)}  ` }, write: true },
  // C2(member、member2 兩位 active 收件人):createNotification 以 Promise.all 並行寫入 → 通知 id 與廣播先後是競態,
  // 用 PARALLEL_NOTIFICATIONS 只忽略通知 id、副作用不比先後(收件人 / 內容 / 列數照樣比)
  { name: "傳訊息 群組 多位收件人(並行通知)", as: "coach", method: "POST", path: `/api/chat/conversations/${C2}/messages`,
    body: { content: "大家好" }, write: true, ...PARALLEL_NOTIFICATIONS },
  { name: "傳訊息 空內容 → 400", as: "member", method: "POST", path: `/api/chat/conversations/${C1}/messages`, body: { content: "   " }, write: true, expectStatus: 400 },
  { name: "傳訊息 已離開 → 403", as: "member2", method: "POST", path: `/api/chat/conversations/${L}/messages`, body: { content: "我回來了" }, write: true, expectStatus: 403 },
  { name: "傳訊息 非成員 → 403", as: "empty", method: "POST", path: `/api/chat/conversations/${C1}/messages`, body: { content: "x" }, write: true, expectStatus: 403 },

  // ---- 已讀 ----
  { name: "標記已讀", as: "member", method: "POST", path: `/api/chat/conversations/${C2}/read`, write: true },
  { name: "標記已讀 非成員(0 列,仍 success)", as: "empty", method: "POST", path: `/api/chat/conversations/${C2}/read`, write: true },
  { name: "標記已讀 id 格式錯 → 500", knownDiff: { id: "KD-20", reason: "P-22:壞輸入 → 400(舊:一律 500;utils/httpStatus.ts dbErrorStatus)" }, as: "member", method: "POST", path: "/api/chat/conversations/not-a-uuid/read", write: true, expectStatus: 500 },

  // ---- 加成員(upsert;被移除的人重新加入 left_at 設回 null)----
  { name: "加成員 新人 + 曾離開的人(系統訊息、通知、廣播)", as: "coach", method: "POST", path: `/api/chat/conversations/${C2}/members`, body: { userIds: [10, 9] }, write: true },
  { name: "加成員 管理員加到自己的群", as: "admin", method: "POST", path: `/api/chat/conversations/${C4}/members`, body: { userIds: [5] }, write: true },
  { name: "加成員 已在群裡的人(role 被設回 member,既有行為)", knownDiff: { id: "KD-19", reason: "P-17:已在群裡的人不動 role / last_read_at(舊:一律覆寫成 member → 群管理員被降級)" }, as: "coach", method: "POST", path: `/api/chat/conversations/${L}/members`, body: { userIds: [3, 5] }, write: true },
  { name: "加成員 會員 → 403", as: "member", method: "POST", path: `/api/chat/conversations/${C2}/members`, body: { userIds: [10] }, write: true, expectStatus: 403 },
  { name: "加成員 管理員但不在群裡 → 403", as: "admin", method: "POST", path: `/api/chat/conversations/${C2}/members`, body: { userIds: [10] }, write: true, expectStatus: 403 },
  { name: "加成員 DM → 400", as: "coach", method: "POST", path: `/api/chat/conversations/${C1}/members`, body: { userIds: [10] }, write: true, expectStatus: 400 },
  { name: "加成員 id 格式錯 → 400", as: "coach", method: "POST", path: "/api/chat/conversations/not-a-uuid/members", body: { userIds: [10] }, write: true, expectStatus: 400 },
  { name: "加成員 userIds 空 → 400", as: "coach", method: "POST", path: `/api/chat/conversations/${C2}/members`, body: { userIds: [] }, write: true, expectStatus: 400 },
  { name: "加成員 同一人兩次 → 500(ON CONFLICT 同列兩次)", knownDiff: { id: "KD-20", reason: "P-22:同一人重複出現 → 去重後成功(舊:一律 500;utils/httpStatus.ts dbErrorStatus)" }, as: "coach", method: "POST", path: `/api/chat/conversations/${C2}/members`, body: { userIds: [10, 10] }, write: true, expectStatus: 500 },

  // ---- 移成員(軟刪除 left_at)----
  { name: "移成員 管理員踢人(系統訊息 + 通知)", as: "coach", method: "DELETE", path: `/api/chat/conversations/${C2}/members/5`, write: true },
  { name: "移成員 自己離開(不通知)", as: "member", method: "DELETE", path: `/api/chat/conversations/${C2}/members/3`, write: true },
  { name: "移成員 已離開的人(0 列,仍寫系統訊息,既有行為)", as: "coach", method: "DELETE", path: `/api/chat/conversations/${C2}/members/9`, write: true },
  { name: "移成員 會員踢別人 → 403", as: "member", method: "DELETE", path: `/api/chat/conversations/${C2}/members/5`, write: true, expectStatus: 403 },
  { name: "移成員 userId 非數字 → 500", knownDiff: { id: "KD-20", reason: "P-22:壞輸入 → 400(舊:一律 500;utils/httpStatus.ts dbErrorStatus)" }, as: "coach", method: "DELETE", path: `/api/chat/conversations/${C2}/members/abc`, write: true, expectStatus: 500 },

  // ---- 找用戶 ----
  { name: "搜尋使用者", as: "member", method: "GET", path: "/api/chat/users/search?q=member", unordered: USERS_UNORDERED },
  { name: "搜尋使用者 沒給 q(前 20 位,不含自己)", as: "coach", method: "GET", path: "/api/chat/users/search", unordered: USERS_UNORDERED },
  { name: "搜尋使用者 中文 display_name", as: "member", method: "GET", path: "/api/chat/users/search?q=%E9%99%B3", unordered: USERS_UNORDERED },
  { name: "搜尋使用者 只有被移除的字元(%)→ 全部", as: "member", method: "GET", path: "/api/chat/users/search?q=%25", unordered: USERS_UNORDERED },
  { name: "搜尋使用者 無結果", as: "member", method: "GET", path: "/api/chat/users/search?q=zzz-nobody", unordered: USERS_UNORDERED },
  {
    name: "搜尋使用者 含 *", as: "coach", method: "GET", path: "/api/chat/users/search?q=member*amy", unordered: USERS_UNORDERED,
    knownDiff: { id: "KD-02", reason: "PostgREST ilike 的 * 是萬用字元;新程式參數化 ILIKE,* 是字面" },
  },
  { name: "搜尋使用者 未登入 → 401", method: "GET", path: "/api/chat/users/search?q=a", expectStatus: 401 },

  // ---- 管理員清單 ----
  { name: "管理員清單", as: "member", method: "GET", path: "/api/chat/admins", unordered: USERS_UNORDERED },
  { name: "管理員清單 未登入 → 401", method: "GET", path: "/api/chat/admins", expectStatus: 401 },

  // ── W6:圖片訊息(multipart;原檔不經 sharp,存 chat-images/{convId}/{ts}-{rand}.{ext})──
  { name: "W6 傳圖片訊息(png,無文字)", as: "member", method: "POST", path: `/api/chat/conversations/${C1}/messages`, write: true,
    multipart: { files: [png("image", PNG_A)] } },
  { name: "W6 傳圖片 + 文字(群組,多位收件人)", as: "coach", method: "POST", path: `/api/chat/conversations/${C2}/messages`, write: true,
    multipart: { fields: { content: "看這張" }, files: [png("image", PNG_B, "照片.png")] }, ...PARALLEL_NOTIFICATIONS },
  { name: "W6 傳圖片 不支援的格式(fileFilter 略過檔案)+ 沒文字 → 400", as: "member", method: "POST", path: `/api/chat/conversations/${C1}/messages`, write: true, expectStatus: 400,
    multipart: { files: [{ field: "image", filename: "a.svg", contentType: "image/svg+xml", data: "<svg xmlns=\"http://www.w3.org/2000/svg\"/>" }] } },
  { name: "W6 傳圖片 超過 5 MB(multer LIMIT_FILE_SIZE 走全域錯誤處理 → 500,既有行為)→ 不落檔", as: "member", method: "POST", path: `/api/chat/conversations/${C1}/messages`, write: true, expectStatus: 500,
    multipart: { fields: { content: "大圖" }, files: [{ field: "image", filename: "big.png", contentType: "image/png", data: "x".repeat(5 * 1024 * 1024 + 1) }] } },
  { name: "W6 傳圖片 非成員 → 403(不落檔)", as: "empty", method: "POST", path: `/api/chat/conversations/${C1}/messages`, write: true, expectStatus: 403,
    multipart: { files: [png("image", PNG_C)] } },
]);
