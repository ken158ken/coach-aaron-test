/**
 * storage/mediaStore.ts 單元測試(npm run test:storage;不需要資料庫)。
 * 檔案根目錄:worktree 內的拋棄式目錄 dev/out/storage-tests/(每個測試前重建)。
 * 重點:路徑安全(穿越 / 絕對路徑 / NUL / 反斜線 / 隱藏檔 / 過長 / 符號連結逃逸)、upsert 語意、原子寫入、與 storage-js 相同的網址編碼。
 */
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { importLegacy } from "../../__contract__/lib/apps.js";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "dev", "out", "storage-tests", "store");
process.env.MEDIA_ROOT = ROOT;
process.env.SITE_URL = "https://aaron-coach.example.test";
delete process.env.PUBLIC_MEDIA_BASE;

const ms = await import("../mediaStore.js");
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAMAAAADCAIAAADZSiLoAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAEElEQVQImWOIVF8JQQxYWACZ7QpybHnIYwAAAABJRU5ErkJggg==", "base64");

beforeEach(() => {
  fs.rmSync(ROOT, { recursive: true, force: true });
  fs.mkdirSync(ROOT, { recursive: true });
});

const BAD_PATHS: Array<[string, string]> = [
  ["../x.png", ".."],
  ["a/../../x.png", ".. 在中間"],
  ["a/./x.png", "."],
  ["/etc/passwd.png", "絕對路徑"],
  ["a//x.png", "空段"],
  ["a/x.png/", "結尾斜線"],
  ["a\\..\\x.png", "反斜線"],
  ["a/x\u0000.png", "NUL"],
  ["a/x\n.png", "換行"],
  [".hidden.png", "隱藏檔"],
  ["a/.emptyFolderPlaceholder", "Supabase 佔位檔"],
  ["x‮gnp.exe", "RLO 假副檔名"],
  ["a".repeat(256) + ".png", "單段 > 255 位元組"],
  [("ab/").repeat(400) + "x.png", "總長 > 1024 位元組"],
  ["", "空字串"],
];

test("路徑檢查:各種穿越 / 怪字元一律拒絕,上傳也不會落檔", async () => {
  for (const [p, why] of BAD_PATHS) {
    assert.ok(ms.objectPathProblem(p), `應拒絕:${why} ${JSON.stringify(p)}`);
    await assert.rejects(ms.upload("course-images", p, PNG, { contentType: "image/png" }), (e: unknown) => ms.isMediaError(e), why);
  }
  // 什麼都沒寫出 bucket 目錄之外
  const all = fs.readdirSync(ROOT, { recursive: true }) as string[];
  assert.ok(all.every((f) => f.startsWith("public") || f.startsWith(".staging")), JSON.stringify(all));
  assert.equal(fs.existsSync(path.join(ROOT, "..", "x.png")), false);
  // 合法:中文、空白、括號(Supabase 物件名常見)
  for (const p of ["12/cover_1.webp", "temp/封面 (1).png", "a/b/c/d.JPG"]) assert.equal(ms.objectPathProblem(p), null, p);
});

test("bucket 白名單", async () => {
  await assert.rejects(ms.upload("nope", "a.png", PNG, { contentType: "image/png" }), /bucket/);
  await assert.rejects(ms.upload("../public", "a.png", PNG, { contentType: "image/png" }), /bucket/);
  assert.throws(() => ms.publicUrl("feedback-images", "a.png"), /公開/);
});

test("型別:副檔名白名單 + 宣稱型別必須與副檔名一致;大小上限", async () => {
  await assert.rejects(ms.upload("chat-images", "a.html", PNG, { contentType: "text/html" }), (e: unknown) => ms.isMediaError(e, "bad_type"));
  await assert.rejects(ms.upload("chat-images", "a.svg", PNG, { contentType: "image/svg+xml" }), (e: unknown) => ms.isMediaError(e, "bad_type"));
  await assert.rejects(ms.upload("chat-images", "a.png", PNG, { contentType: "image/jpeg" }), (e: unknown) => ms.isMediaError(e, "bad_type"));
  await assert.rejects(ms.upload("chat-images", "noext", PNG, { contentType: "image/png" }), (e: unknown) => ms.isMediaError(e, "bad_type"));
  await ms.upload("chat-images", "c/a.jpeg", PNG, { contentType: "image/jpeg" });
  await ms.upload("chat-images", "c/b.JPG", PNG, { contentType: "image/jpeg; charset=binary" });
  await assert.rejects(ms.upload("chat-images", "big.png", Buffer.alloc(5 * 1024 * 1024 + 1), { contentType: "image/png" }), (e: unknown) => ms.isMediaError(e, "too_large"));
  await ms.upload("feedback-images", "t/big.png", Buffer.alloc(6 * 1024 * 1024), { contentType: "image/png" }); // 回饋圖上限 10 MB
  await assert.rejects(ms.upload("feedback-images", "t/huge.png", Buffer.alloc(10 * 1024 * 1024 + 1), { contentType: "image/png" }), (e: unknown) => ms.isMediaError(e, "too_large"));
});

test("upsert:false 已存在 → exists(= Supabase 409 Duplicate);upsert:true 原子取代;暫存目錄不殘留", async () => {
  await ms.upload("lp-images", "1/1.webp", Buffer.from("one"), { contentType: "image/webp" });
  await assert.rejects(ms.upload("lp-images", "1/1.webp", Buffer.from("two"), { contentType: "image/webp", upsert: false }), (e: unknown) => ms.isMediaError(e, "exists"));
  assert.equal(fs.readFileSync(path.join(ROOT, "public/lp-images/1/1.webp"), "utf8"), "one");
  await ms.upload("lp-images", "1/1.webp", Buffer.from("three"), { contentType: "image/webp", upsert: true });
  assert.equal(fs.readFileSync(path.join(ROOT, "public/lp-images/1/1.webp"), "utf8"), "three");
  assert.deepEqual(fs.readdirSync(path.join(ROOT, ".staging")), []);
  // 並行搶同一個名字:只有一個成功
  const results = await Promise.allSettled(Array.from({ length: 8 }, (_, i) => ms.upload("lp-images", "1/race.webp", Buffer.from(`v${i}`), { contentType: "image/webp" })));
  assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
  assert.deepEqual(fs.readdirSync(path.join(ROOT, ".staging")), []);
});

test("remove:不存在 / 不合法略過;刪完收掉空目錄;list 位元組序 + limit/offset + 資料夾", async () => {
  for (const n of ["b.webp", "a.webp", "B.webp", "中.webp"]) await ms.upload("course-images", `9/${n}`, PNG, { contentType: "image/webp" });
  await ms.upload("course-images", "9/sub/x.webp", PNG, { contentType: "image/webp" });
  const names = (await ms.list("course-images", "9")).map((i) => `${i.name}${i.isFolder ? "/" : ""}`);
  assert.deepEqual(names, ["B.webp", "a.webp", "b.webp", "sub/", "中.webp"]);
  assert.deepEqual((await ms.list("course-images", "9", { limit: 2, offset: 1 })).map((i) => i.name), ["a.webp", "b.webp"]);
  assert.deepEqual(await ms.list("course-images", "nope"), []);
  assert.equal((await ms.list("course-images", "")).length, 1);
  const removed = await ms.remove("course-images", ["9/a.webp", "9/none.webp", "../9/b.webp", "9/sub/x.webp", "9/sub"]);
  assert.deepEqual(removed, ["9/a.webp", "9/sub/x.webp"]);
  assert.equal(fs.existsSync(path.join(ROOT, "public/course-images/9/sub")), false, "空目錄要收掉");
  await ms.remove("course-images", ["9/b.webp", "9/B.webp", "9/中.webp"]);
  assert.equal(fs.existsSync(path.join(ROOT, "public/course-images/9")), false);
  assert.equal(fs.existsSync(path.join(ROOT, "public/course-images")), true, "bucket 目錄本身保留");
});

test("copy / move:不覆寫、來源不存在 → not_found;move 保留檔案時間", async () => {
  await ms.upload("thumbnails", "temp_1.webp", Buffer.from("t"), { contentType: "image/webp" });
  await ms.upload("thumbnails", "2.webp", Buffer.from("old"), { contentType: "image/webp" });
  await assert.rejects(ms.move("thumbnails", "temp_1.webp", "2.webp"), (e: unknown) => ms.isMediaError(e, "exists"));
  await assert.rejects(ms.copy("thumbnails", "nope.webp", "3.webp"), (e: unknown) => ms.isMediaError(e, "not_found"));
  await ms.copy("thumbnails", "temp_1.webp", "x/copy.webp");
  const old = new Date("2026-01-01T00:00:00Z");
  fs.utimesSync(path.join(ROOT, "public/thumbnails/temp_1.webp"), old, old);
  await ms.move("thumbnails", "temp_1.webp", "1.webp");
  assert.equal(fs.statSync(path.join(ROOT, "public/thumbnails/1.webp")).mtime.toISOString(), old.toISOString());
  assert.equal(fs.existsSync(path.join(ROOT, "public/thumbnails/temp_1.webp")), false);
  assert.equal(fs.readFileSync(path.join(ROOT, "public/thumbnails/x/copy.webp"), "utf8"), "t");
});

test("符號連結逃逸:bucket 目錄 / 中間目錄 / 檔案本身是符號連結 → 一律拒絕,不讀不寫不刪", async () => {
  const outside = path.join(ROOT, "..", "outside-secret");
  fs.mkdirSync(outside, { recursive: true });
  fs.writeFileSync(path.join(outside, "secret.png"), "SECRET");
  // 1) 中間目錄是符號連結
  fs.mkdirSync(path.join(ROOT, "public/course-images"), { recursive: true });
  fs.symlinkSync(outside, path.join(ROOT, "public/course-images/link"));
  await assert.rejects(ms.read("course-images", "link/secret.png"), (e: unknown) => ms.isMediaError(e, "invalid_path"));
  await assert.rejects(ms.upload("course-images", "link/new.png", PNG, { contentType: "image/png" }), (e: unknown) => ms.isMediaError(e, "invalid_path"));
  assert.deepEqual(await ms.remove("course-images", ["link/secret.png"]), []);
  assert.deepEqual(await ms.list("course-images", "link").catch((e) => (ms.isMediaError(e, "invalid_path") ? "rejected" : e)), "rejected");
  assert.equal(fs.existsSync(path.join(outside, "new.png")), false);
  assert.equal(fs.readFileSync(path.join(outside, "secret.png"), "utf8"), "SECRET");
  // 2) 檔案本身是符號連結
  fs.symlinkSync(path.join(outside, "secret.png"), path.join(ROOT, "public/course-images/file.png"));
  await assert.rejects(ms.read("course-images", "file.png"), (e: unknown) => ms.isMediaError(e, "invalid_path"));
  await assert.rejects(ms.upload("course-images", "file.png", PNG, { contentType: "image/png", upsert: true }), (e: unknown) => ms.isMediaError(e, "invalid_path"));
  assert.deepEqual(await ms.remove("course-images", ["file.png"]), []);
  assert.equal(fs.readFileSync(path.join(outside, "secret.png"), "utf8"), "SECRET");
  assert.deepEqual((await ms.list("course-images", "")).map((i) => i.name), [], "符號連結不列");
  // 3) bucket 目錄本身是符號連結
  fs.mkdirSync(path.join(ROOT, "private"), { recursive: true });
  fs.symlinkSync(outside, path.join(ROOT, "private/feedback-images"));
  await assert.rejects(ms.read("feedback-images", "secret.png"), (e: unknown) => ms.isMediaError(e, "invalid_path"));
  await assert.rejects(ms.upload("feedback-images", "x.png", PNG, { contentType: "image/png" }), (e: unknown) => ms.isMediaError(e, "invalid_path"));
  fs.rmSync(outside, { recursive: true, force: true });
});

test("publicUrl:與 storage-js getPublicUrl 同一套 encodeURI(非 ASCII / 空白 / 括號 / # ?)", async () => {
  const { StorageClient } = await importLegacy<{ StorageClient: any }>("@supabase/storage-js"); // 舊套件只在基準版 node_modules(W7)
  const sb = new StorageClient("https://ref.supabase.co/storage/v1", {});
  for (const p of ["12/cover_1.webp", "temp/封面 (1).png", "a/b%20c.png", "x/#?.png", "日本語/ü.webp"]) {
    const legacy = sb.from("course-images").getPublicUrl(p).data.publicUrl;
    const mine = ms.publicUrl("course-images", p);
    assert.equal(mine.slice("https://aaron-coach.example.test/media/".length), legacy.slice("https://ref.supabase.co/storage/v1/object/public/".length), p);
  }
  process.env.PUBLIC_MEDIA_BASE = "https://cdn.example.test/m";
  assert.equal(ms.publicUrl("lp-images", "1/2.webp"), "https://cdn.example.test/m/lp-images/1/2.webp");
  delete process.env.PUBLIC_MEDIA_BASE;
});

test("read / open:不存在 → not_found;目錄 → not_found", async () => {
  await assert.rejects(ms.read("feedback-images", "t/none.png"), (e: unknown) => ms.isMediaError(e, "not_found"));
  await ms.upload("feedback-images", "t/a.png", PNG, { contentType: "image/png" });
  assert.deepEqual(await ms.read("feedback-images", "t/a.png"), PNG);
  await assert.rejects(ms.read("feedback-images", "t"), (e: unknown) => ms.isMediaError(e, "not_found"));
  assert.equal(await ms.exists("feedback-images", "t/a.png"), true);
  assert.equal(await ms.exists("feedback-images", "t/b.png"), false);
});
