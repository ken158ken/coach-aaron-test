/** routes/bookings.ts —— 起始案例 */
import { defineCases } from "../lib/define.js";

export default defineCases("bookings", [
  { name: "我的預約(嵌入課程)", as: "member", method: "GET", path: "/api/bookings/mine" },
  {
    name: "教練 全部預約(嵌入 users / courses)", as: "coach", method: "GET", path: "/api/bookings/coach/all",
    knownDiff: { id: "KD-04", reason: "bookings.ts:432 嵌入 users(…, name, …),雲端 users 沒有 name 欄 → 舊程式永遠 500;改寫改成 username AS name" },
  },
  {
    name: "教練 待審", as: "coach", method: "GET", path: "/api/bookings/coach/pending",
    knownDiff: { id: "KD-04", reason: "bookings.ts:465 同上(users.name 不存在)" },
  },
  { name: "會員取消預約", as: "member", method: "POST", path: "/api/bookings/1/cancel", write: true },
]);
