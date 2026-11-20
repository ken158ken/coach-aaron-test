/**
 * 網址解析(後端 utils/imageUrl.ts、前端 frontend/src/lib/imageUrl.ts):新網址 `${SITE_URL}/media/…`;舊 Supabase 網址只在過渡期認。
 */
import { test } from "node:test";
import assert from "node:assert/strict";

process.env.SITE_URL = "https://aaron-coach.com";
delete process.env.PUBLIC_MEDIA_BASE;
delete process.env.LEGACY_STORAGE_PUBLIC_BASE;
const u = await import("../../utils/imageUrl.js");
const LEGACY = "https://abcdefghijklmnopqrst.supabase.co/storage/v1/object/public/";

test("後端:新網址解析 / 抽取;別站的 /media/、私有 bucket、未設定 SITE_URL 都不認", () => {
  assert.deepEqual(u.parseStorageUrl("https://aaron-coach.com/media/thumbnails/7.webp?v=1"), { bucket: "thumbnails", path: "7.webp" });
  assert.deepEqual(u.parseStorageUrl("https://aaron-coach.com/media/course-images/temp/%E5%B0%81.png"), { bucket: "course-images", path: "temp/封.png" });
  assert.equal(u.parseStorageUrl("https://evil.example/media/course-images/1/a.webp"), null);
  assert.equal(u.parseStorageUrl("https://aaron-coach.com/media/feedback-images/t/a.png"), null);
  assert.equal(u.parseStorageUrl("/media/course-images/1/a.webp"), null);
  assert.equal(u.isAllowedImageUrl("https://aaron-coach.com/media/lp-images/1/2.webp"), true);
  assert.equal(u.isAllowedImageUrl(`${LEGACY}lp-images/1/2.webp`), false, "沒設 LEGACY_STORAGE_PUBLIC_BASE → 舊網址不認");
  const html = `<img src="https://aaron-coach.com/media/article-images/1/a.webp">x https://evil.example/media/article-images/1/b.webp`;
  assert.deepEqual(u.extractStorageUrls(html), ["https://aaron-coach.com/media/article-images/1/a.webp"]);
});

test("後端:過渡期 LEGACY_STORAGE_PUBLIC_BASE → 舊網址解析成同一個 { bucket, path }", () => {
  process.env.LEGACY_STORAGE_PUBLIC_BASE = LEGACY.slice(0, -1); // 結尾斜線自動補
  assert.deepEqual(u.parseStorageUrl(`${LEGACY}course-images/1/a.webp`), { bucket: "course-images", path: "1/a.webp" });
  assert.deepEqual(u.extractStorageUrls(`<img src="${LEGACY}course-images/1/a.webp"><img src="https://aaron-coach.com/media/course-images/1/b.webp">`).length, 2);
  assert.equal(u.parseStorageUrl("https://otherref.supabase.co/storage/v1/object/public/course-images/1/a.webp"), null, "別的專案代號不認");
  delete process.env.LEGACY_STORAGE_PUBLIC_BASE;
  process.env.SITE_URL = "";
  assert.equal(u.parseStorageUrl("https://aaron-coach.com/media/course-images/1/a.webp"), null);
  process.env.SITE_URL = "https://aaron-coach.com";
});

test("前端 isOwnStorageUrl:新網址(VITE_SITE_URL 預設 aaron-coach.com)+ 過渡期舊網址", async () => {
  const f = await import("../../../frontend/src/lib/imageUrl.ts");
  assert.equal(f.isOwnStorageUrl("https://aaron-coach.com/media/course-images/1/a.webp"), true);
  assert.equal(f.isOwnStorageUrl("https://aaron-coach.com/media/thumbnails/7.webp?v=1"), true);
  assert.equal(f.isOwnStorageUrl(`${LEGACY}course-images/1/a.webp`), true);
  assert.equal(f.isOwnStorageUrl("https://aaron-coach.com/media/feedback-images/t/a.png"), false);
  assert.equal(f.isOwnStorageUrl("https://aaron-coach.com.evil.example/media/course-images/1/a.webp"), false);
  assert.equal(f.isOwnStorageUrl("https://evil.example/media/course-images/1/a.webp"), false);
  assert.equal(f.isAllowedImageUrl("https://aaron-coach.com/media/lp-images/1/2.webp"), true);
});
