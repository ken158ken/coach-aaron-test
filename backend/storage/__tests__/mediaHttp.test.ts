/**
 * storage/mediaHttp.ts(/media 公開檔供應)測試:真的起一個只綁 127.0.0.1 的 HTTP 伺服器,用原始請求列(不經 fetch 的路徑正規化)打。
 * 安全:路徑穿越各種寫法、私有 bucket、偽裝型別(HTML 內容 + .png)、.html / .svg、目錄列舉、符號連結。
 * 協定:Content-Type 由副檔名決定、nosniff、沙箱 CSP、快取標頭、Range / 416、條件請求 304、HEAD、405。
 */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import net from "node:net";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "dev", "out", "storage-tests", "http");
process.env.MEDIA_ROOT = ROOT;
process.env.SITE_URL = "https://aaron-coach.example.test";

const { createMediaHandler, parseRange, _clearResizeCache } = await import("../mediaHttp.js");
const { default: sharp } = await import("sharp");

const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAMAAAADCAIAAADZSiLoAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAEElEQVQImWOIVF8JQQxYWACZ7QpybHnIYwAAAABJRU5ErkJggg==", "base64");
const HTML = Buffer.from("<html><body><script>alert(document.cookie)</script></body></html>");
let server: http.Server;
let port = 0;

function put(rel: string, data: Buffer | string): void {
  const p = path.join(ROOT, ...rel.split("/"));
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, data);
}

before(async () => {
  fs.rmSync(ROOT, { recursive: true, force: true });
  put("public/course-images/12/cover_1.webp", PNG);
  put("public/course-images/12/disguised.png", HTML); // 內容是 HTML、副檔名 .png
  put("public/course-images/12/page.html", HTML);
  put("public/course-images/12/logo.svg", '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
  put("public/course-images/12/封面 (1).png", PNG);
  put("public/chat-images/c/1.png", PNG);
  put("public/thumbnails/7.webp", PNG);
  put("public/lp-images/1/big.webp", Buffer.alloc(1000, 7));
  // 縮圖變體用:真的 1600×900 JPEG(副檔名 .jpg)
  put("public/article-images/9/wide.jpg", await sharp({ create: { width: 1600, height: 900, channels: 3, background: "#884422" } }).jpeg().toBuffer());
  put("private/feedback-images/t/secret.png", PNG);
  put("secret-outside.png", PNG);
  fs.symlinkSync(path.join(ROOT, "secret-outside.png"), path.join(ROOT, "public/course-images/12/link.png"));
  fs.symlinkSync(path.join(ROOT, "private"), path.join(ROOT, "public/course-images/priv"));
  server = http.createServer((req, res) => {
    // 模擬 Express app.use("/media", handler):去掉掛載前綴
    if (!req.url?.startsWith("/media/")) { res.statusCode = 418; res.end(); return; }
    req.url = req.url.slice("/media".length);
    void createMediaHandler({ onError: () => undefined })(req, res);
  });
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", () => ok()));
  port = (server.address() as net.AddressInfo).port;
});
after(async () => {
  await new Promise<void>((ok) => server.close(() => ok()));
  fs.rmSync(ROOT, { recursive: true, force: true });
});

interface Raw { status: number; headers: Record<string, string>; body: Buffer }
/** 原始 HTTP 請求(路徑不經任何正規化) */
function raw(method: string, target: string, headers: Record<string, string> = {}): Promise<Raw> {
  return new Promise((ok, fail) => {
    const sock = net.connect(port, "127.0.0.1", () => {
      sock.write(`${method} ${target} HTTP/1.1\r\nHost: x\r\nConnection: close\r\n${Object.entries(headers).map(([k, v]) => `${k}: ${v}\r\n`).join("")}\r\n`);
    });
    const chunks: Buffer[] = [];
    sock.on("data", (c) => chunks.push(c));
    sock.on("error", fail);
    sock.on("end", () => {
      const all = Buffer.concat(chunks);
      const sep = all.indexOf("\r\n\r\n");
      const head = all.slice(0, sep).toString("latin1").split("\r\n");
      const status = Number(head[0].split(" ")[1]);
      const h: Record<string, string> = {};
      for (const line of head.slice(1)) { const i = line.indexOf(":"); h[line.slice(0, i).toLowerCase()] = line.slice(i + 1).trim(); }
      let body = all.slice(sep + 4);
      if (h["transfer-encoding"] === "chunked") {
        const parts: Buffer[] = [];
        let i = 0;
        while (i < body.length) {
          const e = body.indexOf("\r\n", i);
          const n = parseInt(body.slice(i, e).toString(), 16);
          if (!n) break;
          parts.push(body.slice(e + 2, e + 2 + n));
          i = e + 2 + n + 2;
        }
        body = Buffer.concat(parts);
      }
      ok({ status, headers: h, body });
    });
  });
}

test("正常:Content-Type 由副檔名、nosniff、沙箱 CSP、長快取、ETag / Last-Modified", async () => {
  const r = await raw("GET", "/media/course-images/12/cover_1.webp");
  assert.equal(r.status, 200);
  assert.equal(r.headers["content-type"], "image/webp");
  assert.equal(r.headers["x-content-type-options"], "nosniff");
  assert.equal(r.headers["content-security-policy"], "default-src 'none'; sandbox");
  assert.equal(r.headers["cache-control"], "public, max-age=31536000, immutable");
  assert.ok(r.headers.etag && r.headers["last-modified"]);
  assert.deepEqual(r.body, PNG);
  // 非 ASCII + 空白(encodeURI 形式)
  const r2 = await raw("GET", `/media/course-images/12/${encodeURI("封面 (1).png")}`);
  assert.equal(r2.status, 200);
  assert.equal(r2.headers["content-type"], "image/png");
});

test("快取:chat-images 7 天;thumbnails 沒有 ?v= 短快取、有 ?v= immutable;404 短快取", async () => {
  assert.equal((await raw("GET", "/media/chat-images/c/1.png")).headers["cache-control"], "public, max-age=604800");
  assert.equal((await raw("GET", "/media/thumbnails/7.webp")).headers["cache-control"], "public, max-age=300");
  assert.equal((await raw("GET", "/media/thumbnails/7.webp?v=1732000000000")).headers["cache-control"], "public, max-age=31536000, immutable");
  const nf = await raw("GET", "/media/course-images/12/none.webp");
  assert.equal(nf.status, 404);
  assert.equal(nf.headers["cache-control"], "public, max-age=60");
  assert.equal(nf.headers["x-content-type-options"], "nosniff");
});

test("偽裝型別:內容是 HTML、副檔名 .png → 照副檔名當圖片送(nosniff + sandbox,瀏覽器不會當頁面跑)", async () => {
  const r = await raw("GET", "/media/course-images/12/disguised.png");
  assert.equal(r.status, 200);
  assert.equal(r.headers["content-type"], "image/png");
  assert.equal(r.headers["x-content-type-options"], "nosniff");
  assert.match(r.headers["content-security-policy"], /sandbox/);
});

test("白名單外的副檔名(.html / .svg / 無副檔名)→ 404,不供應", async () => {
  for (const p of ["/media/course-images/12/page.html", "/media/course-images/12/logo.svg", "/media/course-images/12/PAGE.HTML", "/media/course-images/12"]) {
    const r = await raw("GET", p);
    assert.equal(r.status, 404, p);
    assert.ok(!r.body.includes("<script>"), p);
  }
});

test("私有 bucket 永遠不從 /media 供應(直接猜路徑 / 編碼 / 經符號連結)", async () => {
  for (const p of ["/media/feedback-images/t/secret.png", "/media/FEEDBACK-IMAGES/t/secret.png", "/media/feedback%2Dimages/t/secret.png",
    "/media/course-images/priv/feedback-images/t/secret.png", "/media/course-images/../../private/feedback-images/t/secret.png"]) {
    const r = await raw("GET", p);
    assert.equal(r.status, 404, p);
    assert.notDeepEqual(r.body, PNG, p);
  }
});

test("路徑穿越各種寫法 → 404", async () => {
  const attempts = [
    "/media/course-images/../../secret-outside.png",
    "/media/course-images/%2e%2e/%2e%2e/secret-outside.png",
    "/media/course-images/12/..%2f..%2f..%2fsecret-outside.png",
    "/media/course-images/12/%2e%2e%2f%2e%2e%2fsecret-outside.png",
    "/media/course-images/12%5c..%5c..%5csecret-outside.png",
    "/media/course-images/..\\..\\secret-outside.png",
    "/media/course-images//etc/passwd.png",
    "/media/course-images/12/cover_1.webp%00.png",
    "/media/course-images/12/%ZZ.png",
    "/media/course-images/./12/cover_1.webp",
    "/media/course-images/12/.hidden.png",
    "/media/course-images/12/link.png", // 符號連結 → 外面的檔
    `/media/course-images/${"a".repeat(300)}.png`,
    `/media/course-images/${"ab/".repeat(400)}x.png`,
    "/media/secret-outside.png",
    "/media/../secret-outside.png",
  ];
  for (const p of attempts) {
    const r = await raw("GET", p);
    assert.equal(r.status, 404, p);
    assert.notDeepEqual(r.body, PNG, p);
  }
});

test("目錄不可列舉", async () => {
  for (const p of ["/media/course-images/12/", "/media/course-images/12", "/media/course-images/", "/media/course-images", "/media/"]) {
    const r = await raw("GET", p);
    assert.equal(r.status, 404, p);
    assert.ok(!r.body.toString().includes("cover_1"), p);
  }
});

test("Range:單一範圍 206、尾端範圍、超出 416、多重範圍忽略(200 整檔)", async () => {
  const a = await raw("GET", "/media/lp-images/1/big.webp", { Range: "bytes=10-19" });
  assert.equal(a.status, 206);
  assert.equal(a.headers["content-range"], "bytes 10-19/1000");
  assert.equal(a.body.length, 10);
  const b = await raw("GET", "/media/lp-images/1/big.webp", { Range: "bytes=-5" });
  assert.equal(b.headers["content-range"], "bytes 995-999/1000");
  const c = await raw("GET", "/media/lp-images/1/big.webp", { Range: "bytes=990-" });
  assert.equal(c.body.length, 10);
  const d = await raw("GET", "/media/lp-images/1/big.webp", { Range: "bytes=1000-" });
  assert.equal(d.status, 416);
  assert.equal(d.headers["content-range"], "bytes */1000");
  const e = await raw("GET", "/media/lp-images/1/big.webp", { Range: "bytes=0-1,5-6" });
  assert.equal(e.status, 200);
  assert.equal(e.body.length, 1000);
  assert.deepEqual(parseRange("bytes=5-2", 10), null);
  assert.deepEqual(parseRange("bytes=0-99999", 10), { start: 0, end: 9 });
});

test("條件請求:If-None-Match / If-Modified-Since → 304;HEAD 只有標頭;其他方法 405", async () => {
  const first = await raw("GET", "/media/course-images/12/cover_1.webp");
  const inm = await raw("GET", "/media/course-images/12/cover_1.webp", { "If-None-Match": first.headers.etag });
  assert.equal(inm.status, 304);
  assert.equal(inm.body.length, 0);
  const ims = await raw("GET", "/media/course-images/12/cover_1.webp", { "If-Modified-Since": first.headers["last-modified"] });
  assert.equal(ims.status, 304);
  const stale = await raw("GET", "/media/course-images/12/cover_1.webp", { "If-None-Match": 'W/"nope"' });
  assert.equal(stale.status, 200);
  const h = await raw("HEAD", "/media/course-images/12/cover_1.webp");
  assert.equal(h.status, 200);
  assert.equal(h.headers["content-length"], String(PNG.length));
  assert.equal(h.body.length, 0);
  for (const m of ["POST", "PUT", "DELETE"]) {
    const r = await raw(m, "/media/course-images/12/cover_1.webp");
    assert.equal(r.status, 405, m);
    assert.equal(r.headers.allow, "GET, HEAD");
  }
  assert.ok(fs.existsSync(path.join(ROOT, "public/course-images/12/cover_1.webp")), "DELETE 不能刪檔");
});

test("縮圖變體 ?w=:白名單寬度 → WebP 縮圖;非白名單 / 原圖較窄 / 壞圖 → 原檔;快取與 304", async () => {
  _clearResizeCache();
  const r = await raw("GET", "/media/article-images/9/wide.jpg?w=480");
  assert.equal(r.status, 200);
  assert.equal(r.headers["content-type"], "image/webp");
  assert.equal(r.headers["x-content-type-options"], "nosniff");
  assert.match(r.headers["content-security-policy"], /sandbox/);
  assert.match(r.headers["cache-control"], /immutable/);
  const meta = await sharp(r.body).metadata();
  assert.equal(meta.format, "webp");
  assert.equal(meta.width, 480);
  assert.equal(meta.height, 270);
  // 第二次走快取,內容相同
  const r2 = await raw("GET", "/media/article-images/9/wide.jpg?w=480");
  assert.deepEqual(r2.body, r.body);
  // ETag 帶寬度、304
  assert.match(r.headers.etag, /-w480"$/);
  const c = await raw("GET", "/media/article-images/9/wide.jpg?w=480", { "If-None-Match": r.headers.etag });
  assert.equal(c.status, 304);
  // 非白名單寬度 → 忽略參數、回原檔(JPEG)
  const odd = await raw("GET", "/media/article-images/9/wide.jpg?w=333");
  assert.equal(odd.headers["content-type"], "image/jpeg");
  // 原圖(3×3)比要求窄 → 原檔
  const small = await raw("GET", "/media/course-images/12/cover_1.webp?w=320");
  assert.equal(small.status, 200);
  assert.deepEqual(small.body, PNG);
  // 壞圖(lp-images/1/big.webp 是 1000 個 0x07)→ 回原檔,不 500
  const bad = await raw("GET", "/media/lp-images/1/big.webp?w=320");
  assert.equal(bad.status, 200);
  assert.equal(bad.body.length, 1000);
  // 安全規則不變:私有 bucket / 穿越 / 白名單外副檔名照樣 404
  assert.equal((await raw("GET", "/media/feedback-images/t/secret.png?w=320")).status, 404);
  assert.equal((await raw("GET", "/media/course-images/12/logo.svg?w=320")).status, 404);
  assert.equal((await raw("GET", "/media/course-images/12/link.png?w=320")).status, 404);
  // HEAD
  const h = await raw("HEAD", "/media/article-images/9/wide.jpg?w=320");
  assert.equal(h.status, 200);
  assert.equal(h.body.length, 0);
  assert.equal(h.headers["content-type"], "image/webp");
});
