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

export function tokenFor(who: Identity, secret: string): string | null {
  const p = IDENTITIES[who];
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
  /** 要比對寫入差異的表(預設:全部表) */
  tables?: string[];
}

export interface CaseFile {
  /** 路由群,例如 "admin"(= routes/admin.ts);`--file admin` 用這個篩選 */
  file: string;
  cases: ContractCase[];
}

export function defineCases(file: string, cases: ContractCase[]): CaseFile {
  return { file, cases };
}
