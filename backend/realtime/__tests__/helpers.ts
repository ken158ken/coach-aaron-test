/**
 * 整合測試共用:起真的後端行程(tsx 跑 index.ts,連 dev 對照環境的 cand)、SSE 測試用戶端、測試身分 token。
 * 只綁 127.0.0.1,所有對外連線由 no-egress 擋掉。
 */
import { spawn, type ChildProcess } from "node:child_process";
import { mkdirSync, openSync } from "node:fs";
import { join } from "node:path";
import pg from "pg";
import jwt from "jsonwebtoken";
import { devEnv, REPO_DIR, DEV_DIR } from "../../__contract__/lib/devenv.js";
import { IDENTITIES, type Identity } from "../../__contract__/lib/define.js";

export const OUT_DIR = join(DEV_DIR, "out");
export const C1 = "00000000-0000-4000-8000-000000000001"; // DM member(3) ↔ coach(1)
export const C2 = "00000000-0000-4000-8000-000000000002"; // 群組:coach(1, admin)、member(3)、member2(5);user 9 已離開

export function token(who: Exclude<Identity, "guest">, opts: jwt.SignOptions = { expiresIn: "1h" }): string {
  return jwt.sign({ ...IDENTITIES[who] }, devEnv().APP_JWT_SECRET, opts);
}
export function tokenForUser(userId: number, opts: jwt.SignOptions = { expiresIn: "1h" }): string {
  return jwt.sign({ userId, email: `u${userId}@example.test`, username: `u${userId}` }, devEnv().APP_JWT_SECRET, opts);
}

export interface Backend {
  name: string;
  port: number;
  base: string;
  proc: ChildProcess;
}

export async function startBackend(name: string, port: number, extraEnv: Record<string, string> = {}): Promise<Backend> {
  const env = devEnv();
  mkdirSync(OUT_DIR, { recursive: true });
  const backendDir = join(REPO_DIR, "backend");
  const tsx = join(backendDir, "node_modules", "tsx", "dist", "esm", "index.mjs");
  const noEgress = join(backendDir, "__contract__", "lib", "no-egress.mjs");
  const log = openSync(join(OUT_DIR, `realtime-${name}.log`), "w");
  const proc = spawn(process.execPath, ["--import", tsx, "--import", noEgress, "index.ts"], {
    cwd: backendDir,
    env: {
      PATH: process.env.PATH,
      HOME: process.env.HOME,
      NODE_ENV: "test",
      PORT: String(port),
      JWT_SECRET: env.APP_JWT_SECRET,
      DATABASE_URL: env.CAND_URL,
      DB_APPLICATION_NAME: `rt-test-${name}`,
      // chat.ts 仍 import config/supabase(Storage 尚未改寫,W6):給一組打不到的假值即可,本測試不碰 Storage
      SUPABASE_URL: "http://127.0.0.1:9",
      SUPABASE_ANON_KEY: "x",
      SUPABASE_SERVICE_KEY: "x",
      FRONTEND_URL: "http://127.0.0.1:5173",
      INDEXNOW_DISABLED: "1",
      TZ: "Asia/Taipei",
      ...extraEnv,
    },
    stdio: ["ignore", log, log],
  });
  const base = `http://127.0.0.1:${port}`;
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    if (proc.exitCode !== null) throw new Error(`${name} 啟動失敗,看 dev/out/realtime-${name}.log`);
    try {
      if ((await fetch(`${base}/api/health`)).ok) return { name, port, base, proc };
    } catch {
      /* 還沒起來 */
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  proc.kill("SIGKILL");
  throw new Error(`${name} 60 秒內沒起來`);
}

export async function stopBackend(b: Backend, sig: NodeJS.Signals = "SIGTERM"): Promise<number | null> {
  if (b.proc.exitCode !== null || b.proc.signalCode !== null) return b.proc.exitCode;
  b.proc.kill(sig);
  return new Promise((ok) => {
    const t = setTimeout(() => {
      b.proc.kill("SIGKILL");
    }, 5000);
    b.proc.once("exit", (code) => {
      clearTimeout(t);
      ok(code);
    });
  });
}

export interface SseEvent {
  event: string;
  data: unknown;
  at: number;
}

/** 最小 SSE 用戶端(fetch 串流;與前端 realtime.client.ts 同一種讀法) */
export class SseClient {
  events: SseEvent[] = [];
  comments: string[] = [];
  status = 0;
  headers: Headers | null = null;
  ended = false;
  private ac = new AbortController();
  private waiters: Array<() => void> = [];
  bodyText = "";

  static async open(url: string, init: { token?: string; cookie?: string; headers?: Record<string, string> } = {}): Promise<SseClient> {
    const c = new SseClient();
    const headers: Record<string, string> = { Accept: "text/event-stream", "X-Forwarded-For": nextIp(), ...(init.headers ?? {}) };
    if (init.token) headers.Authorization = `Bearer ${init.token}`;
    if (init.cookie) headers.Cookie = init.cookie;
    const res = await fetch(url, { headers, signal: c.ac.signal });
    c.status = res.status;
    c.headers = res.headers;
    if (res.status !== 200 || !res.body) {
      c.bodyText = await res.text();
      c.ended = true;
      return c;
    }
    void c.pump(res.body);
    return c;
  }

  private async pump(body: ReadableStream<Uint8Array>): Promise<void> {
    const reader = body.getReader();
    const dec = new TextDecoder();
    let buf = "";
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        let i: number;
        while ((i = buf.indexOf("\n\n")) >= 0) {
          const block = buf.slice(0, i);
          buf = buf.slice(i + 2);
          let event = "message";
          const data: string[] = [];
          let isComment = false;
          for (const line of block.split("\n")) {
            if (line.startsWith(":")) {
              this.comments.push(line);
              isComment = true;
            } else if (line.startsWith("event: ")) event = line.slice(7);
            else if (line.startsWith("data: ")) data.push(line.slice(6));
          }
          if (data.length) this.events.push({ event, data: JSON.parse(data.join("\n")), at: Date.now() });
          else if (!isComment) {
            /* retry: 之類 */
          }
          this.notify();
        }
      }
    } catch {
      /* 中止 */
    }
    this.ended = true;
    this.notify();
  }

  private notify(): void {
    const ws = this.waiters;
    this.waiters = [];
    ws.forEach((w) => w());
  }

  /** 等到符合條件的事件(從 fromIndex 開始找) */
  async waitFor(pred: (e: SseEvent) => boolean, timeoutMs = 5000, fromIndex = 0): Promise<SseEvent> {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const hit = this.events.slice(fromIndex).find(pred);
      if (hit) return hit;
      if (this.ended) throw new Error(`串流已結束,沒等到事件;目前:${JSON.stringify(this.events.map((e) => e.event))}`);
      const left = deadline - Date.now();
      if (left <= 0) throw new Error(`逾時沒等到事件;目前:${JSON.stringify(this.events.map((e) => e.event))}`);
      await new Promise<void>((ok) => {
        const t = setTimeout(ok, left);
        this.waiters.push(() => {
          clearTimeout(t);
          ok();
        });
      });
    }
  }

  async waitEnded(timeoutMs = 5000): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    while (!this.ended) {
      if (Date.now() > deadline) throw new Error("串流沒有結束");
      await new Promise((r) => setTimeout(r, 20));
    }
  }

  close(): void {
    this.ac.abort();
  }
}

export function superCand(): pg.Pool {
  return new pg.Pool({ connectionString: devEnv().SUPER_CAND_URL, max: 2 });
}

export async function api(
  base: string,
  method: string,
  path: string,
  tok: string,
  body?: unknown,
): Promise<{ status: number; json: unknown }> {
  const res = await fetch(base + path, {
    method,
    headers: { Authorization: `Bearer ${tok}`, "X-Forwarded-For": nextIp(), ...(body !== undefined ? { "content-type": "application/json" } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json: unknown = text;
  try {
    json = JSON.parse(text);
  } catch {
    /* 非 JSON */
  }
  return { status: res.status, json };
}

let ipSeq = 0;
/** 每個請求不同的來源 IP(apiLimiter 每 IP 每分鐘 100 次;trust proxy = 1 → 看 X-Forwarded-For) */
export function nextIp(): string {
  ipSeq++;
  return `10.88.${(ipSeq >> 8) & 255}.${ipSeq & 255}`;
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
