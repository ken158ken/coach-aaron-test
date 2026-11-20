/**
 * 切換日工具測試:scripts/media-url-rewrite.ts(全庫網址改寫)、scripts/media-import.ts(檔案搬移 + 缺漏報表)。
 * 純函式部分不需要資料庫;整合部分用對照環境的 cand 庫(自己造含各種型態的假資料列 → 改寫 → 驗證 → _dev.reset())。
 */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";

const OUT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "dev", "out", "storage-tests", "tools");
process.env.MEDIA_ROOT = path.join(OUT, "media");
process.env.SITE_URL = "https://aaron-coach.example.test";

const { rewriteText } = await import("../../scripts/lib/mediaUrlRewrite.js");
const TO = "https://aaron-coach.example.test/media/";
const REF = "abcdefghijklmnopqrst";
const O = `https://${REF}.supabase.co/storage/v1`;

test("rewriteText:各種舊網址型態", () => {
  const cases: Array<[string, string]> = [
    [`${O}/object/public/course-images/12/cover_1.webp`, `${TO}course-images/12/cover_1.webp`],
    [`${O}/object/public/thumbnails/7.webp?v=1732000000000`, `${TO}thumbnails/7.webp?v=1732000000000`],
    [`${O}/render/image/public/article-images/3/a.webp?width=300&quality=80`, `${TO}article-images/3/a.webp`],
    [`${O}/render/image/public/article-images/3/a.webp?width=300&v=9`, `${TO}article-images/3/a.webp?v=9`],
    [`${O}/object/sign/lp-images/1/2.webp?token=eyJabc.def`, `${TO}lp-images/1/2.webp`],
    [`${O}/object/authenticated/content-images/site_x/a.png`, `${TO}content-images/site_x/a.png`],
    [`${O}/object/public/chat-images/c/1.png?download=`, `${TO}chat-images/c/1.png`],
    [`${O}/object/public/course-images/temp/%E5%B0%81%E9%9D%A2%20(1).png`, `${TO}course-images/temp/%E5%B0%81%E9%9D%A2%20(1).png`],
    [`HTTPS://${REF.toUpperCase()}.SUPABASE.CO/storage/v1/object/public/course-images/1/a.webp`, `${TO}course-images/1/a.webp`],
    [`${O}/object/public/course-images/1/a.webp#frag`, `${TO}course-images/1/a.webp#frag`],
  ];
  for (const [from, to] of cases) {
    const { out, hits } = rewriteText(from, { ref: REF, to: TO });
    assert.equal(out, to, from);
    assert.equal(hits.length, 1);
  }
  // HTML / Markdown 內嵌、尾端標點不算網址、同一段多個
  const html = `<p><img src="${O}/object/public/course-images/1/a.webp">看 ${O}/object/public/article-images/2/b.webp。, ![x](${O}/object/public/content-images/c.png)</p>`;
  const r = rewriteText(html, { ref: REF, to: TO });
  assert.equal(r.out, `<p><img src="${TO}course-images/1/a.webp">看 ${TO}article-images/2/b.webp。, ![x](${TO}content-images/c.png)</p>`);
  // 不改的:私有 bucket、不認得的 bucket、別的專案代號、非 Storage 網址
  for (const keep of [`${O}/object/public/feedback-images/t/a.png`, `${O}/object/public/avatars/a.png`,
    `https://otherref.supabase.co/storage/v1/object/public/course-images/1/a.webp`, `https://${REF}.supabase.co/rest/v1/courses`]) {
    const x = rewriteText(keep, { ref: REF, to: TO });
    assert.equal(x.out, keep, keep);
  }
  assert.equal(rewriteText(`${O}/object/public/feedback-images/t/a.png`, { ref: REF, to: TO }).hits[0].to, null);
  // 冪等 + 反向
  assert.equal(rewriteText(r.out, { ref: REF, to: TO }).out, r.out);
  assert.equal(rewriteText(`${TO}course-images/1/a.webp`, { ref: REF, to: TO, reverse: true }).out, `${O}/object/public/course-images/1/a.webp`);
});

// ───────────── 資料庫整合(cand)─────────────
const { devEnv } = await import("../../__contract__/lib/devenv.js");
const env = devEnv();
process.env.DATABASE_URL = env.SUPER_CAND_URL; // 改寫工具在切換日以 DB 擁有者執行(關 trigger 需要)
const { runRewrite } = await import("../../scripts/media-url-rewrite.js");
const { runImport, runCheck } = await import("../../scripts/media-import.js");
const { db } = await import("../../db/index.js");
const su = new pg.Pool({ connectionString: env.SUPER_CAND_URL, max: 2 });
const quiet = () => undefined;

before(async () => {
  await su.query("SELECT _dev.reset()");
  fs.rmSync(OUT, { recursive: true, force: true });
  fs.mkdirSync(OUT, { recursive: true });
});
after(async () => {
  await su.query("SELECT _dev.reset()");
  await su.end();
  await db.close();
  fs.rmSync(OUT, { recursive: true, force: true });
});

test("網址改寫工具:dry-run 不寫、apply 全庫改寫(text / varchar / jsonb 巢狀 / text[])、保留 updated_at、殘留列出、可重複執行", async () => {
  await su.query(`INSERT INTO content_templates (content_key, template_name, template_value) VALUES
    ('t1', 'html', $1), ('t2', 'private', $2), ('t3', 'other', $3)`, [
    `<img src="${O}/object/public/course-images/1/a.webp"><img src="${O}/render/image/public/article-images/2/b.webp?width=10">`,
    `${O}/object/public/feedback-images/t/a.png`,
    `see https://otherref.supabase.co/storage/v1/object/public/course-images/1/a.webp`,
  ]);
  const { rows: [banner] } = await su.query(`INSERT INTO homepage_banners (banner_type, slides, background_url, updated_at) VALUES
    ('title_subtitle', $1::jsonb, $2, '2026-01-02 00:00:00+00') RETURNING banner_id, updated_at`, [
    JSON.stringify([{ image: `${O}/object/public/content-images/x.png`, deep: { list: [`${O}/object/sign/thumbnails/3.webp?token=abc`, "plain"] } }]),
    `${O}/object/public/thumbnails/3.webp?v=1700000000000`,
  ]);
  await su.query(`UPDATE lp_projects SET seo_keywords = ARRAY[$1, 'kw'] WHERE id = 1`, [`${O}/object/public/lp-images/1/k.webp`]);

  const dry = await runRewrite({ ref: REF, to: TO, schema: "public", apply: false, reverse: false, sample: 2, log: quiet });
  assert.equal(dry.totals.rowsChanged, 4);
  assert.equal((await su.query(`SELECT count(*)::int AS n FROM content_templates WHERE template_value ILIKE '%supabase.co%'`)).rows[0].n, 3, "dry-run 不寫");

  const res = await runRewrite({ ref: REF, to: TO, schema: "public", apply: true, reverse: false, sample: 2, log: quiet });
  assert.equal(res.totals.urlsRewritten, 6); // t1 兩個、slides 兩個(含 sign)、background_url、seo_keywords 陣列
  const t1 = (await su.query(`SELECT template_value FROM content_templates WHERE content_key = 't1'`)).rows[0].template_value;
  assert.equal(t1, `<img src="${TO}course-images/1/a.webp"><img src="${TO}article-images/2/b.webp">`);
  const b = (await su.query(`SELECT slides, background_url, updated_at FROM homepage_banners WHERE banner_id = $1`, [banner.banner_id])).rows[0];
  assert.deepEqual(b.slides, [{ image: `${TO}content-images/x.png`, deep: { list: [`${TO}thumbnails/3.webp`, "plain"] } }]);
  assert.equal(b.background_url, `${TO}thumbnails/3.webp?v=1700000000000`);
  assert.equal(b.updated_at.toISOString(), banner.updated_at.toISOString(), "trigger 關掉,updated_at 不變");
  assert.deepEqual((await su.query(`SELECT seo_keywords FROM lp_projects WHERE id = 1`)).rows[0].seo_keywords, [`${TO}lp-images/1/k.webp`, "kw"]);
  // 殘留:私有 bucket 與別的專案代號 → 列出,結束碼會是 2
  assert.deepEqual(res.finalResidual.map((r) => r.column), ["content_templates.template_value"]);
  assert.equal(res.totals.residualRows, 2);
  // 第二次跑:0 筆改寫
  const again = await runRewrite({ ref: REF, to: TO, schema: "public", apply: true, reverse: false, sample: 0, log: quiet });
  assert.equal(again.totals.rowsChanged, 0);
  await su.query("SELECT _dev.reset()");
});

test("搬移工具:下載樹 → MEDIA_ROOT(public / private 分開);佔位檔 / 不合法 / 符號連結不搬;已存在相同略過、不同算衝突;清單核對與 mtime", async () => {
  const from = path.join(OUT, "download");
  const w = (rel: string, data: string) => { const p = path.join(from, ...rel.split("/")); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, data); };
  w("course-images/1/a.webp", "A");
  w("course-images/1/.emptyFolderPlaceholder", "");
  w("course-images/temp/封面 (1).png", "B");
  w("feedback-images/t/s.png", "S");
  w("thumbnails/x.svg", "<svg/>");
  w("unknown-bucket/a.png", "U");
  fs.symlinkSync("/etc/passwd", path.join(from, "course-images", "1", "evil.png"));
  const manifest = path.join(OUT, "objects.jsonl");
  fs.writeFileSync(manifest, [
    { bucket_id: "course-images", name: "1/a.webp", created_at: "2025-05-05T05:05:05Z", metadata: { size: 1 } },
    { bucket_id: "course-images", name: "temp/封面 (1).png", created_at: "2025-06-06T00:00:00Z", metadata: { size: 99 } },
    { bucket_id: "feedback-images", name: "t/s.png", created_at: "2025-07-07T00:00:00Z", metadata: { size: 1 } },
    { bucket_id: "lp-images", name: "9/missing.webp", created_at: "2025-07-07T00:00:00Z", metadata: { size: 1 } },
  ].map((r) => JSON.stringify(r)).join("\n"));

  const dry = await runImport({ from, manifest, apply: false, move: false, log: quiet });
  assert.equal(dry.placed.length, 4);
  assert.equal(fs.existsSync(process.env.MEDIA_ROOT!), false, "dry-run 不寫");

  const r = await runImport({ from, manifest, apply: true, move: false, log: quiet });
  const root = process.env.MEDIA_ROOT!;
  assert.equal(fs.readFileSync(path.join(root, "public/course-images/1/a.webp"), "utf8"), "A");
  assert.equal(fs.statSync(path.join(root, "public/course-images/1/a.webp")).mtime.toISOString(), "2025-05-05T05:05:05.000Z");
  assert.equal(fs.readFileSync(path.join(root, "public/course-images/temp/封面 (1).png"), "utf8"), "B");
  assert.equal(fs.readFileSync(path.join(root, "private/feedback-images/t/s.png"), "utf8"), "S");
  assert.equal(fs.existsSync(path.join(root, "public/course-images/1/.emptyFolderPlaceholder")), false);
  assert.equal(fs.existsSync(path.join(root, "public/course-images/1/evil.png")), false);
  assert.equal(r.placeholders, 1);
  assert.deepEqual(r.extWarnings, ["thumbnails/x.svg"]);
  assert.deepEqual(r.invalid.map((x) => x.path).sort(), ["course-images/1/evil.png", "unknown-bucket/a.png"]);
  assert.deepEqual(r.missingFromDownload, ["lp-images/9/missing.webp"]);
  assert.deepEqual(r.sizeMismatch.map((x) => x.path), ["course-images/temp/封面 (1).png"]);
  // 再跑一次:全部「已存在且相同」;改一個來源檔 → 衝突、不覆寫
  fs.writeFileSync(path.join(from, "course-images/1/a.webp"), "CHANGED");
  const again = await runImport({ from, manifest, apply: true, move: false, log: quiet });
  assert.equal(again.placed.length, 0);
  assert.deepEqual(again.conflicts, ["course-images/1/a.webp"]);
  assert.equal(fs.readFileSync(path.join(root, "public/course-images/1/a.webp"), "utf8"), "A");
});

test("缺漏報表:資料庫引用了但磁碟沒有 = 缺;磁碟有但沒人引用 = 孤兒(新網址 + --legacy-ref 舊網址 + image_path / file_path)", async () => {
  const root = path.join(OUT, "check-media");
  process.env.MEDIA_ROOT = root;
  const put = (rel: string) => { const p = path.join(root, ...rel.split("/")); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, rel); };
  // cand 假資料:w6_refs 引用 course-images/9101/cover_keep.webp、article-images/9101/content_ref.webp、course-images/temp/cover_old_ref.webp;
  // homepage_banners.background_url → thumbnails/7.webp;slides(jsonb)→ content-images/site_w6/photo_1.webp、thumbnails/7.webp
  put("public/course-images/9101/cover_keep.webp");
  put("public/thumbnails/7.webp");
  put("public/course-images/9101/orphan.webp");
  put("private/feedback-images/10000000-0000-4000-8000-000000000001/a.webp");
  await su.query(`INSERT INTO content_templates (content_key, template_name, template_value) VALUES ('legacy', 'legacy', $1)`,
    [`<img src="https://${REF}.supabase.co/storage/v1/object/public/lp-images/77/legacy.webp">`]);
  const r = await runCheck({ legacyRef: REF, log: quiet });
  const missing = r.missing.map((m) => m.key);
  for (const k of ["article-images/9101/content_ref.webp", "course-images/temp/cover_old_ref.webp", "content-images/site_w6/photo_1.webp",
    "lp-images/77/legacy.webp", "feedback-images/10000000-0000-4000-8000-000000000002/b.webp"]) assert.ok(missing.includes(k), `應列為缺:${k}`);
  for (const k of ["course-images/9101/cover_keep.webp", "thumbnails/7.webp", "feedback-images/10000000-0000-4000-8000-000000000001/a.webp"]) assert.ok(!missing.includes(k), `不該缺:${k}`);
  assert.ok(missing.some((k) => k.startsWith("chat-images/")), "chat_messages.image_path 也算引用");
  assert.deepEqual(r.orphans, { "course-images": 1 });
  assert.deepEqual(r.orphanSamples, ["course-images/9101/orphan.webp"]);
  await su.query("SELECT _dev.reset()");
});
