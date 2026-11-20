/**
 * KD-12(P-21)與 KD-13(P-13)的證明:資料量超過一頁(1000 列)時的行為。對照環境的 cand 庫(dev 對照環境要先起來),
 * 測試前後都 _dev.reset();檔案根目錄是 worktree 內的拋棄式目錄 dev/out/storage-tests/cron。
 *
 *   P-21:imageCron 孤兒掃描的引用集合。舊程式每頁一條 `LIMIT 1000 OFFSET n`、沒有 ORDER BY → 頁與頁之間有刪除 / 更新時
 *         後面的頁整體位移、漏讀列 → 漏掉的引用 = 圖被當孤兒刪掉。新程式單一查詢一次讀完(同一快照)。
 *   P-13:chatCron 只對前 1000 則過期訊息刪檔、卻刪掉全部過期列 → 其餘訊息的圖檔永遠留著。新程式每批 1000 則反覆做完。
 */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import http from "node:http";
import net from "node:net";
import { fileURLToPath } from "node:url";
import pg from "pg";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "dev", "out", "storage-tests", "cron");
process.env.MEDIA_ROOT = ROOT;
process.env.SITE_URL = "https://aaron-coach.example.test";
process.env.CRON_SECRET = "storage-test-cron-secret-0123456789";

const { devEnv } = await import("../../__contract__/lib/devenv.js");
const env = devEnv(); // 設定 DATABASE_URL = cand(aaron_app_dev,只有 DML)
const express = (await import("express")).default;
const imageCron = (await import("../../routes/imageCron.js")).default;
const chatCron = (await import("../../routes/chatCron.js")).default;
const { db } = await import("../../db/index.js");

const su = new pg.Pool({ connectionString: env.SUPER_CAND_URL, max: 2 });
let server: http.Server;
let base = "";
const MEDIA = "https://aaron-coach.example.test/media/";
const OLD = new Date("2026-01-01T00:00:00Z");

function put(rel: string): void {
  const p = path.join(ROOT, ...rel.split("/"));
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, rel);
  fs.utimesSync(p, OLD, OLD);
}
const exists = (rel: string) => fs.existsSync(path.join(ROOT, ...rel.split("/")));
const cron = async (p: string) => (await fetch(base + p, { headers: { authorization: `Bearer ${process.env.CRON_SECRET}` } })).json() as Promise<Record<string, unknown>>;

before(async () => {
  await su.query("SELECT _dev.reset()");
  const app = express();
  app.use("/api/cron", chatCron);
  app.use("/api/cron", imageCron);
  server = http.createServer(app);
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", () => ok()));
  base = `http://127.0.0.1:${(server.address() as net.AddressInfo).port}`;
});
after(async () => {
  await su.query("SELECT _dev.reset()");
  await new Promise<void>((ok) => server.close(() => ok()));
  await su.end();
  await db.close();
  fs.rmSync(ROOT, { recursive: true, force: true });
});

/** 一張全新的 content_templates:前 1000 列是填充、第 1001 列起引用 9300/ref_*.webp(全部在第一頁之後) */
async function seedTemplates(refCount: number, fillerTotal = 2500): Promise<void> {
  await su.query("DELETE FROM content_templates");
  await su.query("VACUUM FULL content_templates"); // 實體順序 = 插入順序(示範舊分頁的位移要可重現)
  await su.query(
    `INSERT INTO content_templates (content_key, template_name, template_value, sort_order)
     SELECT 'p21', 'n' || g, CASE WHEN g > 1000 AND g <= 1000 + $1 THEN '<img src="' || $2 || 'course-images/9300/ref_' || g || '.webp">' ELSE 'filler' END, g
       FROM generate_series(1, $3) g`,
    [refCount, MEDIA, fillerTotal],
  );
}

test("P-21 示範:舊的無 ORDER BY 分頁,在兩頁之間刪一列 → 第二頁第一列(引用)被漏讀", async () => {
  await seedTemplates(1);
  const c = await su.connect();
  try {
    const p1 = (await c.query(`SELECT template_value FROM content_templates LIMIT 1000 OFFSET 0`)).rows;
    assert.equal(p1.length, 1000);
    await c.query(`DELETE FROM content_templates WHERE template_name = 'n1'`); // 掃描中有人刪了第一頁的一列
    const p2 = (await c.query(`SELECT template_value FROM content_templates LIMIT 1000 OFFSET 1000`)).rows;
    const oldSeen = [...p1, ...p2].some((r) => String(r.template_value).includes("ref_1001"));
    assert.equal(oldSeen, false, "舊分頁應該漏掉 ref_1001(證明 P-21 是真的)");
    const single = (await c.query(`SELECT template_value FROM content_templates LIMIT 10001`)).rows;
    assert.ok(single.some((r) => String(r.template_value).includes("ref_1001")), "單一查詢一次讀完不會漏");
  } finally {
    c.release();
  }
});

test("P-21 修正(KD-12):引用在第 1000 列之後 + 掃描期間有人刪列 → 被引用的檔一個都不刪,孤兒照刪", async () => {
  fs.rmSync(ROOT, { recursive: true, force: true });
  const REFS = 60;
  await seedTemplates(REFS);
  for (let g = 1001; g <= 1000 + REFS; g++) put(`public/course-images/9300/ref_${g}.webp`);
  put("public/course-images/9300/orphan.webp");
  // 掃描期間不停刪第一頁的填充列(舊程式在這種情況會位移漏讀)
  let stop = false;
  const churn = (async () => {
    let i = 2;
    while (!stop && i < 900) {
      await su.query(`DELETE FROM content_templates WHERE template_name = $1`, [`n${i}`]);
      i += 1;
    }
  })();
  const res = await cron("/api/cron/cleanup-images");
  stop = true;
  await churn;
  assert.equal(res.orphanScanSkipped, false, JSON.stringify(res));
  for (let g = 1001; g <= 1000 + REFS; g++) assert.ok(exists(`public/course-images/9300/ref_${g}.webp`), `ref_${g} 被誤刪`);
  assert.equal(exists("public/course-images/9300/orphan.webp"), false, "孤兒要刪");
  assert.equal(res.orphanFilesDeleted, 1);
  await su.query("SELECT _dev.reset()");
});

test("P-21:單表超過上限(10000 列)→ 放棄孤兒掃描(安全閥保留)", async () => {
  fs.rmSync(ROOT, { recursive: true, force: true });
  await seedTemplates(1, 10_001);
  put("public/course-images/9300/ref_1001.webp");
  put("public/course-images/9300/orphan.webp");
  const res = await cron("/api/cron/cleanup-images");
  assert.equal(res.orphanScanSkipped, true, JSON.stringify(res));
  assert.ok(exists("public/course-images/9300/orphan.webp"), "引用集合不完整時一個都不刪");
  await su.query("SELECT _dev.reset()");
});

test("P-13 修正(KD-13):過期訊息 1500 則(超過 1000)→ 1500 個圖檔全部刪掉、列也全刪", async () => {
  fs.rmSync(ROOT, { recursive: true, force: true });
  const CONV = "00000000-0000-4000-8000-000000000002";
  const N = 1500;
  await su.query(
    `INSERT INTO chat_messages (conversation_id, sender_id, content, image_url, image_path, expires_at, created_at, message_type)
     SELECT $1::uuid, 1, '', $2 || 'chat-images/' || $1::text || '/p13-' || g || '.webp', $1::text || '/p13-' || g || '.webp',
            timestamptz '2026-10-01 00:00:00+00', timestamptz '2026-09-24 00:00:00+00', 'user'
       FROM generate_series(1, $3) g`,
    [CONV, MEDIA, N],
  );
  for (let g = 1; g <= N; g++) put(`public/chat-images/${CONV}/p13-${g}.webp`);
  put(`public/chat-images/${CONV}/not-expired.webp`);
  const before = await su.query(`SELECT count(*)::int AS n, count(image_path)::int AS imgs FROM chat_messages WHERE expires_at < now()`);
  const res = await cron("/api/cron/cleanup-chat");
  assert.equal(res.ok, true);
  assert.equal(res.messagesDeleted, before.rows[0].n);
  assert.equal(res.filesDeleted, before.rows[0].imgs);
  assert.ok(Number(res.filesDeleted) > 1000, "舊程式最多只刪 1000 則的檔");
  const left = fs.readdirSync(path.join(ROOT, "public/chat-images", CONV));
  assert.deepEqual(left, ["not-expired.webp"], `剩下 ${left.length} 個檔`);
  const after = await su.query(`SELECT count(*)::int AS n FROM chat_messages WHERE expires_at < now()`);
  assert.equal(after.rows[0].n, 0);
  await su.query("SELECT _dev.reset()");
});
