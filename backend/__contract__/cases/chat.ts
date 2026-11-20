/**
 * routes/chat.ts(G1 改寫:34 條查詢 / 11 端點)。含規劃書點名最難的 chat.ts:212(users!inner + 欄位改名 + 未讀數)。
 * 對話 / 身分(dev/fixtures/20-fake-data.sql + 31-g1-chat.sql):
 *   C1 = 00…01 DM(member ↔ coach)、C2 = 00…02 群組(coach 管理員、member、member2,user 9 已離開)、
 *   C3 = 00…03 DM(member2 ↔ admin)、C4 = 00…04 群組(admin 管理員、member,沒訊息)、
 *   L  = 10…03 群組(member2 在 11-18 離開)、D2 = 10…04 第二個 member2 ↔ admin DM
 * 圖片上傳(multipart)runner 送不了 → 沒有案例;那條路徑的 SQL 與文字訊息同一條 INSERT(見 G1 回報)。
 */
import { defineCases } from "../lib/define.js";

const C1 = "00000000-0000-4000-8000-000000000001";
const C2 = "00000000-0000-4000-8000-000000000002";
const C4 = "00000000-0000-4000-8000-000000000004";
const L = "10000000-0000-4000-8000-000000000003";

/**
 * 會新增 chat_conversations 列的案例:只比對 chat_participants 的整表差異。
 * 理由:dump_table 依主鍵排序,chat_conversations 的主鍵是 gen_random_uuid() → 新列在兩邊排到不同位置
 * (新 uuid 開頭是 0 的機率 1/16 → 排在固定資料中間),整表比對會隨機失敗。新對話那一列的內容已經由
 * 回應本體(RETURNING *)逐欄比對;「寫入的表」清單(含 chat_conversations)runner 仍照常比對。
 * 失敗路徑(留下空對話)沒有回應本體可比,只靠「寫入的表」清單確認兩邊都留下了一列(見 G1 回報)。
 */
const NEW_CONV_TABLES = ["chat_participants"];

/** chat.ts:212 / :466 的成員查詢原本沒有 order(PostgREST 實體順序);改寫後 ORDER BY cp.id(§3.5) */
const LIST_PARTS_UNORDERED = [{ path: "$[*].participants", reason: "原成員查詢沒有 order,PostgREST 回實體順序,順序未定義" }];
const USERS_UNORDERED = [{ path: "$", reason: "原 users 查詢沒有 order(PostgREST 實體順序;全量跑時 no-op UPDATE 會改變實體順序),順序未定義;改寫後 ORDER BY user_id" }];
const DETAIL_PARTS_UNORDERED = [{ path: "$.participants", reason: "原成員查詢沒有 order,PostgREST 回實體順序,順序未定義" }];

export default defineCases("chat", [
  // ---- 對話列表(chat.ts:212)----
  { name: "對話列表(會員)— !inner + 欄位改名 + 未讀數", as: "member", method: "GET", path: "/api/chat/conversations", unordered: LIST_PARTS_UNORDERED },
  { name: "對話列表(教練)", as: "coach", method: "GET", path: "/api/chat/conversations", unordered: LIST_PARTS_UNORDERED },
  { name: "對話列表 管理員", as: "admin", method: "GET", path: "/api/chat/conversations", unordered: LIST_PARTS_UNORDERED },
  { name: "對話列表 曾離開群組的會員(my_left_at、未讀 0)", as: "member2", method: "GET", path: "/api/chat/conversations", unordered: LIST_PARTS_UNORDERED },
  { name: "對話列表 沒有對話", as: "empty", method: "GET", path: "/api/chat/conversations", unordered: LIST_PARTS_UNORDERED },
  { name: "對話列表 未登入 → 401", method: "GET", path: "/api/chat/conversations", expectStatus: 401 },

  // ---- 建立 / 取得 DM ----
  { name: "DM 已存在 → _existing", as: "member", method: "POST", path: "/api/chat/conversations", body: { partnerId: 1 }, write: true },
  { name: "DM 只有共同群組 → 建新 DM", as: "member", method: "POST", path: "/api/chat/conversations", body: { partnerId: "5" }, write: true, tables: NEW_CONV_TABLES },
  { name: "DM 自己沒有任何對話 → 建新 DM", as: "empty", method: "POST", path: "/api/chat/conversations", body: { partnerId: 1 }, write: true, tables: NEW_CONV_TABLES },
  { name: "DM 同一對人已有兩個 DM(maybeSingle 多列 → 再建一個,既有行為)", as: "member2", method: "POST", path: "/api/chat/conversations", body: { partnerId: 2 }, write: true, tables: NEW_CONV_TABLES },
  { name: "DM 缺 partnerId → 400", as: "member", method: "POST", path: "/api/chat/conversations", body: {}, write: true, expectStatus: 400 },
  { name: "DM 對象是自己 → 400", as: "member", method: "POST", path: "/api/chat/conversations", body: { partnerId: 3 }, write: true, expectStatus: 400 },
  { name: "DM 對象不存在 → 500(留下空對話,既有行為)", as: "member", method: "POST", path: "/api/chat/conversations", body: { partnerId: 9999 }, write: true, tables: NEW_CONV_TABLES, expectStatus: 500 },
  { name: "DM partnerId 非數字 → 500(留下空對話,既有行為)", as: "member", method: "POST", path: "/api/chat/conversations", body: { partnerId: "abc" }, write: true, tables: NEW_CONV_TABLES, expectStatus: 500 },
  { name: "DM 未登入 → 401", method: "POST", path: "/api/chat/conversations", body: { partnerId: 1 }, write: true, expectStatus: 401 },

  // ---- 建群組(白名單)----
  { name: "建群組(成員去重、自己是 admin)", as: "coach", method: "POST", path: "/api/chat/conversations/group", body: { title: "新群組", memberIds: [3, 5, "5", 1] }, write: true, tables: NEW_CONV_TABLES },
  { name: "建群組 管理員", as: "admin", method: "POST", path: "/api/chat/conversations/group", body: { title: "小恩的群", memberIds: [4] }, write: true, tables: NEW_CONV_TABLES },
  { name: "建群組 會員 → 403", as: "member", method: "POST", path: "/api/chat/conversations/group", body: { title: "x", memberIds: [5] }, write: true, expectStatus: 403 },
  { name: "建群組 缺 title → 400", as: "coach", method: "POST", path: "/api/chat/conversations/group", body: { memberIds: [3] }, write: true, expectStatus: 400 },
  { name: "建群組 memberIds 空 → 400", as: "coach", method: "POST", path: "/api/chat/conversations/group", body: { title: "x", memberIds: [] }, write: true, expectStatus: 400 },
  { name: "建群組 成員不存在 → 500(留下空對話,既有行為)", as: "coach", method: "POST", path: "/api/chat/conversations/group", body: { title: "x", memberIds: [9999] }, write: true, tables: NEW_CONV_TABLES, expectStatus: 500 },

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
  { name: "訊息 before 格式錯 → 500", as: "member", method: "GET", path: `/api/chat/conversations/${C1}/messages?before=not-a-date`, expectStatus: 500 },
  { name: "訊息 非成員 → 403", as: "empty", method: "GET", path: `/api/chat/conversations/${C1}/messages`, expectStatus: 403 },
  { name: "訊息 對話 id 格式錯", as: "member", method: "GET", path: "/api/chat/conversations/not-a-uuid/messages", expectStatus: 403 },

  // ---- 送訊息(Realtime 廣播 + 通知其他成員)----
  { name: "傳訊息(含 Realtime 廣播)", as: "member", method: "POST", path: `/api/chat/conversations/${C1}/messages`, body: { content: "hi" }, write: true },
  // 群組選 L(只有一位 active 收件人):收件人 ≥ 2 時 createNotification 以 Promise.all 並行寫入,
  // 通知列的 id 與 Realtime 呼叫順序在 OLD / NEW 各自是競態(OLD 實測固定 5→3、NEW 3→5),runner 無法無序比對副作用
  { name: "傳訊息 群組(標題含群名、長內容截斷)", as: "coach", method: "POST", path: `/api/chat/conversations/${L}/messages`,
    body: { content: `  ${"週六早上八點集合,".repeat(12)}  ` }, write: true },
  { name: "傳訊息 空內容 → 400", as: "member", method: "POST", path: `/api/chat/conversations/${C1}/messages`, body: { content: "   " }, write: true, expectStatus: 400 },
  { name: "傳訊息 已離開 → 403", as: "member2", method: "POST", path: `/api/chat/conversations/${L}/messages`, body: { content: "我回來了" }, write: true, expectStatus: 403 },
  { name: "傳訊息 非成員 → 403", as: "empty", method: "POST", path: `/api/chat/conversations/${C1}/messages`, body: { content: "x" }, write: true, expectStatus: 403 },

  // ---- 已讀 ----
  { name: "標記已讀", as: "member", method: "POST", path: `/api/chat/conversations/${C2}/read`, write: true },
  { name: "標記已讀 非成員(0 列,仍 success)", as: "empty", method: "POST", path: `/api/chat/conversations/${C2}/read`, write: true },
  { name: "標記已讀 id 格式錯 → 500", as: "member", method: "POST", path: "/api/chat/conversations/not-a-uuid/read", write: true, expectStatus: 500 },

  // ---- 加成員(upsert;被移除的人重新加入 left_at 設回 null)----
  { name: "加成員 新人 + 曾離開的人(系統訊息、通知、廣播)", as: "coach", method: "POST", path: `/api/chat/conversations/${C2}/members`, body: { userIds: [10, 9] }, write: true },
  { name: "加成員 管理員加到自己的群", as: "admin", method: "POST", path: `/api/chat/conversations/${C4}/members`, body: { userIds: [5] }, write: true },
  { name: "加成員 已在群裡的人(role 被設回 member,既有行為)", as: "coach", method: "POST", path: `/api/chat/conversations/${L}/members`, body: { userIds: [3, 5] }, write: true },
  { name: "加成員 會員 → 403", as: "member", method: "POST", path: `/api/chat/conversations/${C2}/members`, body: { userIds: [10] }, write: true, expectStatus: 403 },
  { name: "加成員 管理員但不在群裡 → 403", as: "admin", method: "POST", path: `/api/chat/conversations/${C2}/members`, body: { userIds: [10] }, write: true, expectStatus: 403 },
  { name: "加成員 DM → 400", as: "coach", method: "POST", path: `/api/chat/conversations/${C1}/members`, body: { userIds: [10] }, write: true, expectStatus: 400 },
  { name: "加成員 id 格式錯 → 400", as: "coach", method: "POST", path: "/api/chat/conversations/not-a-uuid/members", body: { userIds: [10] }, write: true, expectStatus: 400 },
  { name: "加成員 userIds 空 → 400", as: "coach", method: "POST", path: `/api/chat/conversations/${C2}/members`, body: { userIds: [] }, write: true, expectStatus: 400 },
  { name: "加成員 同一人兩次 → 500(ON CONFLICT 同列兩次)", as: "coach", method: "POST", path: `/api/chat/conversations/${C2}/members`, body: { userIds: [10, 10] }, write: true, expectStatus: 500 },

  // ---- 移成員(軟刪除 left_at)----
  { name: "移成員 管理員踢人(系統訊息 + 通知)", as: "coach", method: "DELETE", path: `/api/chat/conversations/${C2}/members/5`, write: true },
  { name: "移成員 自己離開(不通知)", as: "member", method: "DELETE", path: `/api/chat/conversations/${C2}/members/3`, write: true },
  { name: "移成員 已離開的人(0 列,仍寫系統訊息,既有行為)", as: "coach", method: "DELETE", path: `/api/chat/conversations/${C2}/members/9`, write: true },
  { name: "移成員 會員踢別人 → 403", as: "member", method: "DELETE", path: `/api/chat/conversations/${C2}/members/5`, write: true, expectStatus: 403 },
  { name: "移成員 userId 非數字 → 500", as: "coach", method: "DELETE", path: `/api/chat/conversations/${C2}/members/abc`, write: true, expectStatus: 500 },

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
]);
