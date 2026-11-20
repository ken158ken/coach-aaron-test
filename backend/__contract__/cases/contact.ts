/** routes/contact.ts —— 沒有資料庫查詢,只補案例(rate limit 每 IP 15 分鐘 5 次 → 案例最多 5 個) */
import { defineCases } from "../lib/define.js";

export default defineCases("contact", [
  { name: "缺必填 → 400", method: "POST", path: "/api/contact", body: { name: "王小明" }, expectStatus: 400 },
  { name: "Email 格式錯 → 400", method: "POST", path: "/api/contact",
    body: { name: "王小明", email: "not-an-email", subject: "詢問課程", message: "請問課程怎麼報名呢?謝謝" }, expectStatus: 400 },
  { name: "訊息太短 → 400", method: "POST", path: "/api/contact",
    body: { name: "王小明", email: "ming@example.test", subject: "詢問課程", message: "短" }, expectStatus: 400 },
  { name: "合法表單(對照環境沒有 RESEND_API_KEY → 500)", method: "POST", path: "/api/contact",
    body: { name: "王小明", email: "ming@example.test", phone: "0912-345-678", subject: "詢問課程", message: "請問課程怎麼報名呢?謝謝" },
    expectStatus: 500 },
]);
