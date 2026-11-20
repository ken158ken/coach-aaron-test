/**
 * OLD 端的「假 Supabase Storage」:真的存檔(存在 root 底下,目錄結構與 NEW 的 MEDIA_ROOT 相同:public/<bucket>、private/<bucket>),
 * 讓 OLD(supabase-js → 這裡)與 NEW(storage/mediaStore.ts → 本機檔案)在「檔案系統最終狀態」上可以逐檔比對。
 *
 * 只實作 storage-js 2.91 會打的端點,行為照 Supabase Storage API(storage-api 的語意;雲端實際行為由 W9 演練再確認):
 *   POST   /object/{bucket}/{path}                 上傳;x-upsert: "true" 才覆寫,否則已存在 → 400 {statusCode:"409", error:"Duplicate"}
 *   PUT    /object/{bucket}/{path}                 update(覆寫;不存在 → 404)
 *   DELETE /object/{bucket}  {prefixes:[…]}        刪除;不存在的略過;回傳實際刪掉的物件
 *   POST   /object/list/{bucket} {prefix,limit,offset,sortBy}  只列一層(檔案 + 資料夾;資料夾 id = null),名稱位元組序
 *   POST   /object/copy | /object/move {bucketId, sourceKey, destinationKey}  目的存在 → Duplicate;來源不存在 → not_found
 *   GET    /object/{bucket}/{path}、/object/authenticated/…、/object/public/…  下載;不存在 → 400 {statusCode:"404"}
 * 物件名不合法(.. / 反斜線 / 控制字元…)→ 400 InvalidKey(雲端也拒絕這類 key)。
 * 刪掉檔案後收掉變空的目錄(Supabase 沒有「空資料夾」)。
 */
import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import type http from "node:http";
import { objectPathProblem, mimeForPath, PUBLIC_BUCKETS, BUCKETS } from "../../storage/mediaStore.js";

type Json = (status: number, v: unknown) => void;

export class FakeStorage {
  constructor(readonly root: string) {}

  private bucketDir(bucket: string): string {
    return path.join(this.root, PUBLIC_BUCKETS.includes(bucket) ? "public" : "private", bucket);
  }

  private abs(bucket: string, key: string): string {
    return path.join(this.bucketDir(bucket), ...key.split("/"));
  }

  private prune(bucket: string, dir: string): void {
    const root = this.bucketDir(bucket);
    let cur = dir;
    while (cur.startsWith(root + path.sep)) {
      try { fs.rmdirSync(cur); } catch { return; }
      cur = path.dirname(cur);
    }
  }

  private isFile(p: string): boolean {
    try { return fs.lstatSync(p).isFile(); } catch { return false; }
  }

  /** 回傳 true = 已處理 */
  handle(req: http.IncomingMessage, res: http.ServerResponse, pathAndQuery: string, body: Buffer): boolean {
    const method = req.method || "GET";
    const json: Json = (status, v) => { res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(v)); };
    const err = (code: string, error: string, message: string) => json(400, { statusCode: code, error, message });
    const p = pathAndQuery.split("?")[0];
    const parseJson = (): Record<string, unknown> => { try { return JSON.parse(body.toString("utf8")); } catch { return {}; } };
    const decode = (s: string) => s.split("/").map((x) => decodeURIComponent(x)).join("/");
    const checkBucket = (b: string) => { if (!BUCKETS.includes(b)) { err("404", "Bucket not found", "Bucket not found"); return false; } return true; };
    const checkKey = (k: string) => { if (objectPathProblem(k)) { err("400", "InvalidKey", `Invalid key: ${k}`); return false; } return true; };

    if (method === "POST" && p.startsWith("/object/list/")) {
      const bucket = decode(p.slice("/object/list/".length));
      if (!checkBucket(bucket)) return true;
      const q = parseJson() as { prefix?: string; limit?: number; offset?: number; sortBy?: { column?: string; order?: string } };
      const prefix = String(q.prefix ?? "").replace(/^\/+|\/+$/g, "");
      const dir = prefix ? this.abs(bucket, prefix) : this.bucketDir(bucket);
      let ents: fs.Dirent[] = [];
      try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { ents = []; }
      const items = ents.filter((e) => !e.name.startsWith(".") && (e.isDirectory() || e.isFile())).map((e) => {
        if (e.isDirectory()) return { name: e.name, id: null, updated_at: null, created_at: null, last_accessed_at: null, metadata: null };
        const st = fs.statSync(path.join(dir, e.name));
        const t = st.mtime.toISOString();
        return { name: e.name, id: "00000000-0000-4000-8000-0000000000f1", updated_at: t, created_at: t, last_accessed_at: t,
          metadata: { size: st.size, mimetype: mimeForPath(e.name) ?? "application/octet-stream" } };
      });
      items.sort((a, b) => Buffer.compare(Buffer.from(a.name), Buffer.from(b.name)));
      if (q.sortBy?.order === "desc") items.reverse();
      const offset = Number(q.offset ?? 0), limit = Number(q.limit ?? 100);
      json(200, items.slice(offset, offset + limit));
      return true;
    }

    if (method === "POST" && (p === "/object/copy" || p === "/object/move")) {
      const q = parseJson() as { bucketId?: string; sourceKey?: string; destinationKey?: string };
      const bucket = String(q.bucketId ?? "");
      if (!checkBucket(bucket)) return true;
      const from = String(q.sourceKey ?? ""), to = String(q.destinationKey ?? "");
      if (!checkKey(from) || !checkKey(to)) return true;
      const src = this.abs(bucket, from), dst = this.abs(bucket, to);
      if (!this.isFile(src)) { err("404", "not_found", "Object not found"); return true; }
      if (fs.existsSync(dst)) { err("409", "Duplicate", "The resource already exists"); return true; }
      fs.mkdirSync(path.dirname(dst), { recursive: true });
      if (p === "/object/copy") {
        fs.copyFileSync(src, dst, fs.constants.COPYFILE_EXCL);
        json(200, { Key: `${bucket}/${to}`, Id: randomUUID() });
      } else {
        fs.renameSync(src, dst);
        this.prune(bucket, path.dirname(src));
        json(200, { message: "Successfully moved" });
      }
      return true;
    }

    if (method === "DELETE" && /^\/object\/[^/]+$/.test(p)) {
      const bucket = decode(p.slice("/object/".length));
      if (!checkBucket(bucket)) return true;
      const prefixes = ((parseJson() as { prefixes?: unknown }).prefixes ?? []) as unknown[];
      const out: unknown[] = [];
      for (const k of prefixes) {
        if (typeof k !== "string" || objectPathProblem(k)) continue;
        const a = this.abs(bucket, k);
        if (!this.isFile(a)) continue;
        fs.unlinkSync(a);
        this.prune(bucket, path.dirname(a));
        out.push({ name: k, bucket_id: bucket, id: randomUUID() });
      }
      json(200, out);
      return true;
    }

    if ((method === "POST" || method === "PUT") && p.startsWith("/object/")) {
      const full = decode(p.slice("/object/".length));
      const slash = full.indexOf("/");
      const bucket = slash > 0 ? full.slice(0, slash) : full;
      const key = slash > 0 ? full.slice(slash + 1) : "";
      if (!checkBucket(bucket) || !checkKey(key)) return true;
      const a = this.abs(bucket, key);
      const upsert = method === "PUT" || String(req.headers["x-upsert"] ?? "false") === "true";
      if (method === "PUT" && !this.isFile(a)) { err("404", "not_found", "Object not found"); return true; }
      if (!upsert && fs.existsSync(a)) { err("409", "Duplicate", "The resource already exists"); return true; }
      fs.mkdirSync(path.dirname(a), { recursive: true });
      fs.writeFileSync(a, body);
      json(200, { Key: `${bucket}/${key}`, Id: randomUUID() });
      return true;
    }

    if (method === "GET" && p.startsWith("/object/")) {
      let rest = decode(p.slice("/object/".length));
      for (const pre of ["authenticated/", "public/"]) if (rest.startsWith(pre)) rest = rest.slice(pre.length);
      const slash = rest.indexOf("/");
      const bucket = slash > 0 ? rest.slice(0, slash) : rest;
      const key = slash > 0 ? rest.slice(slash + 1) : "";
      if (!checkBucket(bucket) || !checkKey(key)) return true;
      const a = this.abs(bucket, key);
      if (!this.isFile(a)) { err("404", "not_found", "Object not found"); return true; }
      const buf = fs.readFileSync(a);
      res.writeHead(200, { "content-type": mimeForPath(key) ?? "application/octet-stream", "content-length": buf.length }).end(buf);
      return true;
    }
    return false;
  }
}
