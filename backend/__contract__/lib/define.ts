/**
 * 對照測試案例的型別。一個案例 = 一個 HTTP 請求,同時打 OLD(supabase-js → PostgREST → oracle)與
 * NEW(db → cand),比對狀態碼、JSON 本體、關鍵標頭、Storage/Realtime 副作用,寫入類再比整庫差異。
 *
 * 新增案例:在 backend/__contract__/cases/<路由檔名>.ts 加一筆(見 docs/SQL-改寫規範.md §8)。
 */
import jwt from "jsonwebtoken";

/** 測試身分(對應 dev/fixtures/10-fake-users.sql) */
export const IDENTITIES = {
  guest: null,
  /** user 3:一般會員,資料最多 */
  member: { userId: 3, username: "member_amy", email: "amy.member@example.test", displayName: "Amy 林", isAdmin: false },
  /** user 5:另一個會員(社群登入) */
  member2: { userId: 5, username: "陳小華", email: "hua.chen@example.test", displayName: "陳小華 🏋️", isAdmin: false },
  /** user 4:沒有任何資料的會員 */
  empty: { userId: 4, username: "member_bob", email: "bob.member@example.test", displayName: null, isAdmin: false },
  /** user 1:教練本人(coach_profile.user_id = 1,也在 admin_whitelist) */
  coach: { userId: 1, username: "coach_aaron", email: "coach.aaron@example.test", displayName: "Aaron 教練", isAdmin: true },
  /** user 2:網站管理員(admin_whitelist,不是教練) */
  admin: { userId: 2, username: "dev_admin", email: "admin.dev@example.test", displayName: "Dev 小恩", isAdmin: true },
} as const;
export type Identity = keyof typeof IDENTITIES;

/** token 的 payload(與 routes/auth.ts 簽的同形狀) */
export interface IdentityPayload { userId: number; username: string | null; email: string | null; displayName: string | null; isAdmin: boolean }

/**
 * 真資料唯讀對照(`--real`):身分換成資料庫裡實際存在的使用者(realdata/cases.ts 執行時查出,不寫進程式碼)。
 * 沒設定時用上面的假身分。
 */
let identityOverride: Partial<Record<Identity, IdentityPayload | null>> | null = null;
export function setIdentityOverride(m: Partial<Record<Identity, IdentityPayload | null>> | null): void {
  identityOverride = m;
}

export function tokenFor(who: Identity, secret: string): string | null {
  const p = identityOverride && who in identityOverride ? identityOverride[who] : IDENTITIES[who];
  if (!p) return null;
  // 與 routes/auth.ts 簽的 payload 同形狀;runner 每個案例簽一次,同一個 token 送兩邊
  return jwt.sign({ ...p }, secret, { expiresIn: "7d" });
}

export interface ContractCase {
  /** 案例名稱(報表上顯示;同檔內唯一) */
  name: string;
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  /** 含查詢字串,例如 /api/admin/orders?page=2&limit=5 */
  path: string;
  /** 身分,預設 guest */
  as?: Identity;
  /** JSON 本體 */
  body?: unknown;
  /** 額外標頭(例如 cron 的 Authorization) */
  headers?: Record<string, string>;
  /**
   * 會寫資料庫:跑之前兩邊都 _dev.reset(),跑完比整庫差異。
   * 漏標也安全:runner 每個案例後都比對「有沒有任何表變了」,讀取案例若改了資料會被抓出來。
   */
  write?: boolean;
  /**
   * 真正無序的陣列(PostgREST 對無 order 的嵌入 / 查詢不保證順序)→ 比對前排序。
   * 路徑語法:`$` = 本體、`.key`、`[*]` = 陣列每個元素,例如 "$.orders[*].order_items"、"$"(本體就是陣列)。
   * 每一條都要有理由(寫在 reason 欄),審查時看這裡。
   */
  unordered?: Array<{ path: string; reason: string }>;
  /** 忽略的欄位(值因時間 / 隨機而不同,且已確認不是改寫造成的),同樣要寫理由 */
  ignore?: Array<{ path: string; reason: string }>;
  /**
   * 刻意差異:這個案例 OLD 與 NEW **預期不同**(例如修掉既有 bug)。報表列為「刻意差異」而不是失敗。
   * id 對應 docs/SQL-改寫規範.md §9 的清單。
   */
  knownDiff?: { id: string; reason: string };
  /**
   * 預期 OLD 回的狀態碼(選填)。有寫時:OLD 不是這個碼 → 警告(案例沒打到想測的路徑);
   * 兩邊都 5xx 且這裡寫了 5xx → 不再警告(刻意測錯誤路徑)。
   */
  expectStatus?: number;
  /**
   * 要比對寫入差異的表(預設:全部有變動的表)。**不要用來繞過比對**——整表比對已與列順序無關、
   * 單一隨機欄位用 ignoreColumns;只有在真的不該比的表(極少)才縮小,並在案例寫理由。
   */
  tables?: string[];
  /**
   * 資料庫欄位不比對:`"表.欄"`(例如 Date.now() 填的 sort_order、bcrypt 雜湊、Math.random() 的代碼、
   * Promise.all 並行寫入而兩邊各自競態的 serial id)。只刪這一欄,該表其他欄、列數照樣嚴格比對。每條都要寫理由。
   */
  ignoreColumns?: Array<{ column: string; reason: string }>;
  /**
   * Storage / Realtime 副作用的比對選項。
   *   unordered:副作用清單不比順序(依正規化內容排序後再比;例如 Promise.all 並行送的通知廣播)。
   *   ignore:每一筆副作用裡要刪除的路徑($ = 一筆副作用 {kind, method, path, detail}),例如競態的通知 id。
   */
  effects?: { unordered?: { reason: string }; ignore?: Array<{ path: string; reason: string }> };
  /**
   * multipart/form-data 本體(與 body 互斥)。fields = 一般欄位;files = 檔案(data 是 utf8 字串或 { base64 })。
   * runner 用 FormData 送,兩邊的 boundary 各自產生(不影響比對)。
   */
  multipart?: {
    fields?: Record<string, string>;
    files?: Array<{ field: string; filename: string; contentType: string; data: string | { base64: string } }>;
  };
}

export interface CaseFile {
  /** 路由群,例如 "admin"(= routes/admin.ts);`--file admin` 用這個篩選 */
  file: string;
  cases: ContractCase[];
}

export function defineCases(file: string, cases: ContractCase[]): CaseFile {
  return { file, cases };
}

/**
 * 「一次並行寫多筆通知」的比對設定(utils/notifications.ts 的 createNotification 被 Promise.all 同時呼叫多次):
 * notifications 的 serial id 與 Realtime 廣播的先後,在 OLD / NEW 各自是競態(誰先 INSERT 誰拿小號)→
 * 只忽略 notifications.id 這一欄與廣播 payload 裡的 id,其餘(收件人、標題、內容、連結、metadata、列數、廣播的 topic)
 * 照樣嚴格比對,只是不比先後。收件人查詢本身原本沒有 order 時,兩邊列順序也可能不同——同樣被這個設定涵蓋。
 */
export const PARALLEL_NOTIFICATIONS = {
  ignoreColumns: [{ column: "notifications.id", reason: "Promise.all 並行 INSERT 多筆通知,serial id 由誰先寫入決定(兩邊各自競態)" }],
  effects: {
    unordered: { reason: "Promise.all 並行送出的通知廣播,先後不固定" },
    // 即時事件的正規形狀是 { kind: "realtime", topic, event, payload }(lib/notifyTap.ts);Storage 呼叫沒有 payload,不受影響
    ignore: [{ path: "$.payload.id", reason: "即時事件 payload 是剛寫入的通知列,id 同上是競態" }],
  },
} satisfies Pick<ContractCase, "ignoreColumns" | "effects">;
