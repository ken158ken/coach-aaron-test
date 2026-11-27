/**
 * 反向搬回(自家 → Supabase Storage)的檔案部分:scripts/media-reverse.ts
 * 對「照 Supabase Storage API 語意寫的假 Storage」(__contract__/lib/fakeStorage.ts,對照測試 OLD 端同一支)實際上傳,
 * 驗證:只傳切換後新增 / 改過的檔;傳上去的內容逐位元相同;改過的用 upsert;被刪的只列報表;金鑰有帶、沒有出現在輸出。
 */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import http from "node:http";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";

const OUT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "dev", "out", "storage-tests", "reverse");
const SELF = path.join(OUT, "self"), CLOUD = path.join(OUT, "cloud");
process.env.MEDIA_ROOT = SELF;
const { planReverse, pushReverse } = await import("../../scripts/media-reverse.js");
const { FakeStorage } = await import("../../__contract__/lib/fakeStorage.js");

const KEY = "test-service-key-not-real";
const md5 = (b: Buffer) => createHash("md5").update(b).digest("hex");
const put = (root: string, vis: string, bucket: string, p: string, data: Buffer) => {
  const f = path.join(root, vis, bucket, ...p.split("/")); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, data);
};
const A = Buffer.from("RIFF....WEBPVP8 a"), B = Buffer.from("RIFF....WEBPVP8 b"), C = Buffer.from("RIFF....WEBPVP8 c-new");
const B2 = Buffer.from("RIFF....WEBPVP8 b-overwritten"), F = Buffer.from("\x89PNG feedback");
let server: http.Server, endpoint = "", seenAuth: string[] = [], upserts: Record<string, string> = {};
let manifestFile = "";

before(async () => {
  fs.rmSync(OUT, { recursive: true, force: true });
  // 切換日當時雲端有的(= storage.objects 清單):a、b、d(d 切換後被刪)
  const rows = [
    { bucket_id: "thumbnails", name: "a.webp", metadata: { size: A.length, eTag: `"${md5(A)}"` } },
    { bucket_id: "thumbnails", name: "v/b.webp", metadata: { size: B.length, eTag: `"${md5(B)}"` } },
    { bucket_id: "course-images", name: "d.webp", metadata: { size: 3, eTag: `"${md5(Buffer.from("ddd"))}"` } },
  ];
  manifestFile = path.join(OUT, "objects.jsonl"); fs.mkdirSync(OUT, { recursive: true });
  fs.writeFileSync(manifestFile, rows.map((r) => JSON.stringify(r)).join("\n"));
  // 雲端現況 = 清單
  put(CLOUD, "public", "thumbnails", "a.webp", A); put(CLOUD, "public", "thumbnails", "v/b.webp", B); put(CLOUD, "public", "course-images", "d.webp", Buffer.from("ddd"));
  // 自家現況:a 不變、b 被同名覆寫、c 新增、私有回饋圖新增、d 被刪、一個白名單外副檔名
  put(SELF, "public", "thumbnails", "a.webp", A); put(SELF, "public", "thumbnails", "v/b.webp", B2);
  put(SELF, "public", "chat-images", "conv1/1700000000000-abc.webp", C); put(SELF, "private", "feedback-images", "t1/1-x.png", F);
  put(SELF, "public", "lp-images", "x.svg", Buffer.from("<svg/>"));
  const fake = new FakeStorage(CLOUD);
  server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c) => chunks.push(c)).on("end", () => {
      seenAuth.push(String(req.headers.authorization));
      const u = req.url ?? "";
      if (req.method === "POST") upserts[decodeURI(u)] = String(req.headers["x-upsert"]);
      if (!u.startsWith("/storage/v1") || !fake.handle(req, res, u.slice("/storage/v1".length), Buffer.concat(chunks))) res.writeHead(404).end();
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  endpoint = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});
after(() => { server.close(); fs.rmSync(OUT, { recursive: true, force: true }); });

test("plan:只列切換後新增 / 改過的;被刪的只報告;白名單外副檔名略過", async () => {
  const plan = await planReverse(SELF, manifestFile);
  assert.deepEqual(plan.upload.map((u) => `${u.reason} ${u.bucket}/${u.path}`).sort(),
    ["changed thumbnails/v/b.webp", "new chat-images/conv1/1700000000000-abc.webp", "new feedback-images/t1/1-x.png"]);
  assert.equal(plan.same, 1);
  assert.deepEqual(plan.deletedSinceCutover, ["course-images/d.webp"]);
  assert.deepEqual(plan.skipped.map((s) => s.key), ["lp-images/x.svg"]);
});

test("push:dry-run 不傳;--apply 後雲端內容 = 自家(逐位元),改過的用 upsert,金鑰有帶且不出現在輸出", async () => {
  const logs: string[] = [];
  const plan = await planReverse(SELF, manifestFile);
  const dry = await pushReverse({ mediaRoot: SELF, plan, endpoint, key: KEY, apply: false, log: (s) => logs.push(s) });
  assert.equal(dry.done.length, 3); assert.equal(seenAuth.length, 0);
  const r = await pushReverse({ mediaRoot: SELF, plan, endpoint, key: KEY, apply: true, log: (s) => logs.push(s) });
  assert.equal(r.failed.length, 0, JSON.stringify(r.failed));
  assert.ok(seenAuth.every((a) => a === `Bearer ${KEY}`));
  assert.equal(upserts["/storage/v1/object/thumbnails/v/b.webp"], "true");
  assert.equal(upserts["/storage/v1/object/chat-images/conv1/1700000000000-abc.webp"], "false");
  const rd = (root: string, vis: string, b: string, p: string) => fs.readFileSync(path.join(root, vis, b, ...p.split("/")));
  assert.ok(rd(CLOUD, "public", "thumbnails", "v/b.webp").equals(B2));
  assert.ok(rd(CLOUD, "public", "chat-images", "conv1/1700000000000-abc.webp").equals(C));
  assert.ok(rd(CLOUD, "private", "feedback-images", "t1/1-x.png").equals(F));
  assert.ok(rd(CLOUD, "public", "course-images", "d.webp").equals(Buffer.from("ddd")), "切換後刪掉的不在雲端刪");
  assert.ok(!logs.join("\n").includes(KEY));
  // 再跑一次:新檔已在雲端 → 不覆寫(非 upsert 的會 Duplicate)
  const again = await pushReverse({ mediaRoot: SELF, plan: { ...plan, upload: plan.upload.filter((u) => u.reason === "new") }, endpoint, key: KEY, apply: true, log: () => undefined });
  assert.equal(again.failed.length, 2);
});
