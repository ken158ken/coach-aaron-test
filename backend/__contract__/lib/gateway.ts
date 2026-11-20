/**
 * 假的「Supabase 閘道」:supabase-js 只認一個 SUPABASE_URL,底下分 /rest/v1、/storage/v1、/realtime/v1。
 *   /rest/v1/*      → 轉給 PostgREST(OLD → oracle、NEW → cand;NEW 只有「還沒改寫的檔」會走到)
 *   /storage/v1/*   → 有給 storageRoot(OLD):真的存檔的假 Storage(lib/fakeStorage.ts),與 NEW 的本機檔案逐檔比對;
 *                     沒給(NEW):舊 stub(不存檔)。兩種都**記錄呼叫**(NEW 不該再有任何 Storage 呼叫,runner 會檢查)
 *   /realtime/v1/*  → stub:broadcast 回 202,記錄呼叫
 * 每個請求帶 `x-contract-case` 標頭時,記錄歸到該案例(runner 打 app 時加這個標頭;app 不會轉傳,
 * 所以改用「目前案例」全域變數——runner 一次只跑一個案例,夠用)。
 */
import http from "node:http";
import { FakeStorage } from "./fakeStorage.js";

export interface SideEffect {
  kind: "storage" | "realtime";
  method: string;
  path: string;
  /** 上傳內容的大小(位元組)/ 刪除清單等 */
  detail?: unknown;
}

export class Gateway {
  private server: http.Server | null = null;
  effects: SideEffect[] = [];
  /** 1×1 webp(download stub 回這個) */
  private static PIXEL = Buffer.from("UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoBAAEADsD+JaQAA3AAAAAA", "base64");

  private readonly fakeStorage: FakeStorage | null;

  constructor(readonly name: string, readonly postgrestUrl: string, readonly port: number, storageRoot?: string) {
    this.fakeStorage = storageRoot ? new FakeStorage(storageRoot) : null;
  }

  async start(): Promise<void> {
    this.server = http.createServer((req, res) => this.handle(req, res));
    await new Promise<void>((ok, fail) => {
      this.server!.once("error", fail);
      this.server!.listen(this.port, "127.0.0.1", () => ok());
    });
  }

  async stop(): Promise<void> {
    await new Promise<void>((ok) => (this.server ? this.server.close(() => ok()) : ok()));
  }

  takeEffects(): SideEffect[] {
    const e = this.effects;
    this.effects = [];
    return e;
  }

  private readBody(req: http.IncomingMessage): Promise<Buffer> {
    return new Promise((ok) => {
      const chunks: Buffer[] = [];
      req.on("data", (c) => chunks.push(c));
      req.on("end", () => ok(Buffer.concat(chunks)));
    });
  }

  private async handle(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const url = req.url || "/";
    if (url.startsWith("/rest/v1")) return this.proxyRest(req, res, url.slice("/rest/v1".length) || "/");
    const body = await this.readBody(req);
    if (url.startsWith("/storage/v1")) return this.storage(req, res, url.slice("/storage/v1".length), body);
    if (url.startsWith("/realtime/v1")) {
      let detail: unknown = body.length;
      try { detail = JSON.parse(body.toString("utf8")); } catch { /* 非 JSON */ }
      this.effects.push({ kind: "realtime", method: req.method || "", path: url, detail });
      res.writeHead(202, { "content-type": "application/json" }).end("{}");
      return;
    }
    res.writeHead(404, { "content-type": "application/json" }).end(JSON.stringify({ message: `gateway: 不認得 ${url}` }));
  }

  private proxyRest(req: http.IncomingMessage, res: http.ServerResponse, path: string): void {
    const target = new URL(path, this.postgrestUrl);
    const headers = { ...req.headers };
    delete headers.host;
    const up = http.request(target, { method: req.method, headers }, (r) => {
      res.writeHead(r.statusCode || 502, r.headers);
      r.pipe(res);
    });
    up.on("error", (e) => {
      res.writeHead(502, { "content-type": "application/json" }).end(JSON.stringify({ message: `gateway → PostgREST 失敗:${e.message}` }));
    });
    req.pipe(up);
  }

  private storage(req: http.IncomingMessage, res: http.ServerResponse, path: string, body: Buffer): void {
    const method = req.method || "GET";
    const json = (status: number, v: unknown) => res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(v));
    let detail: unknown = undefined;
    if (this.fakeStorage) {
      let d: unknown = body.length;
      try { d = JSON.parse(body.toString("utf8")); } catch { /* 上傳的檔案內容 */ }
      this.effects.push({ kind: "storage", method, path, detail: typeof d === "number" ? { bytes: d } : d });
      if (this.fakeStorage.handle(req, res, path, body)) return;
      json(404, { statusCode: "404", error: "not_found", message: `fake storage: 不支援 ${method} ${path}` });
      return;
    }
    // storage-js 2.x 的路徑:POST/PUT /object/{bucket}/{path}(上傳)、DELETE /object/{bucket}(body {prefixes})、
    // POST /object/list/{bucket}(列表)、GET /object/{bucket}/{path} 或 /object/authenticated/{bucket}/{path}(下載)
    if (method === "DELETE") {
      try { detail = JSON.parse(body.toString("utf8")); } catch { detail = null; }
      this.effects.push({ kind: "storage", method, path, detail });
      const prefixes = (detail as { prefixes?: string[] } | null)?.prefixes ?? [];
      return json(200, prefixes.map((name) => ({ name, bucket_id: path.split("/")[2] ?? "", id: null })));
    }
    if (method === "POST" && path.startsWith("/object/list/")) {
      try { detail = JSON.parse(body.toString("utf8")); } catch { detail = null; }
      this.effects.push({ kind: "storage", method, path, detail });
      return json(200, []);
    }
    if ((method === "POST" || method === "PUT") && path.startsWith("/object/")) {
      this.effects.push({ kind: "storage", method, path, detail: { bytes: body.length, contentType: req.headers["content-type"] ?? null } });
      const key = decodeURIComponent(path.slice("/object/".length).split("?")[0]);
      return json(200, { Key: key, Id: "00000000-0000-4000-8000-0000000000ff" });
    }
    if (method === "GET" && path.startsWith("/object/")) {
      this.effects.push({ kind: "storage", method, path });
      res.writeHead(200, { "content-type": "image/webp", "content-length": Gateway.PIXEL.length }).end(Gateway.PIXEL);
      return;
    }
    this.effects.push({ kind: "storage", method, path });
    json(200, {});
  }
}
