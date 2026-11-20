/**
 * Vercel Cron Job - Keep Supabase Alive
 * 每天 0:00 和 12:00 (UTC+8) 各執行一次
 * 查詢一筆資料，防止 Supabase 免費方案因不活躍被暫停
 *
 * TODO(W7 移除):這支只為「Supabase 免費方案閒置暫停」存在;改成自架 PostgreSQL 後沒有意義,
 * 規劃書 plans/66 §A.7 是整支刪除(連同 vercel.json 的 cron 設定)。刪除屬 W7,這裡先只把查詢改成
 * 經 db 模組的 SQL,功能(驗證 CRON_SECRET → 查一筆 → 回 ok)維持不變。
 * db 模組載入路徑假設同 api/sitemap.js 檔頭(`../backend/dist/db/index.js`,W7 待確認)。
 */

module.exports = async function handler(req, res) {
  // 驗證是 Vercel Cron 呼叫
  if (req.headers.authorization !== `Bearer ${process.env.CRON_SECRET}`) {
    console.log("⚠️ [Cron] Unauthorized request");
    res.status(401).json({ error: "Unauthorized" });
    return;
  }

  try {
    // 原本 HTTP 非 2xx → 500 `Supabase <status>`;現在資料庫錯誤直接 throw → 下面的 catch → 500 `{ error: 訊息 }`
    const { db } = await import("../backend/dist/db/index.js");
    const data = await db.many(`SELECT user_id FROM users LIMIT 1`);
    const now = new Date().toISOString();
    console.log(`✅ [Cron] Keep-alive ping OK at ${now}, rows: ${data.length}`);
    res.status(200).json({ ok: true, timestamp: now });
  } catch (err) {
    console.error("❌ [Cron] Error:", err.message);
    res.status(500).json({ error: err.message });
  }
};
