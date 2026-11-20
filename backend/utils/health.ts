/**
 * @fileoverview 深度健康檢查(plans/66 §A.7「/healthz?deep=1」、§B.4 監控)
 *
 * 給部署 adapter(~/aaron-coach/server/index.mjs 的 `/healthz?deep=1`,只限內網)與 autodeploy smoke 用:
 *   - db:         `SELECT 1`(連線池 → aaron-db),回耗時
 *   - realtime:   SSE hub 的 LISTEN 連線(realtime/hub.ts realtimeStatus);還沒有人連過 SSE = "idle"(正常,hub 第一次有連線才啟動)
 *   - media:      MEDIA_ROOT 存在、可寫(在 .staging/ 寫一個探針檔再刪)、7 個公開 bucket 目錄都在
 *   - migrations: aaron_migrations.schema_migrations 最新版本(唯讀;沒有紀錄表 = "none",不算失敗——切換前的空庫)
 * 回傳不含任何使用者資料或祕密。任何一項 fail → ok=false。
 *
 * @module utils/health
 */
import { constants as FS } from "node:fs";
import { access, mkdir, open, stat, unlink } from "node:fs/promises";
import { join } from "node:path";
import { db } from "../db/index.js";
import { realtimeStatus } from "../realtime/hub.js";

const PUBLIC_BUCKETS = ["course-images", "lesson-thumbnails", "article-images", "content-images", "thumbnails", "lp-images", "chat-images"];

export interface CheckResult { status: "ok" | "idle" | "fail"; ms?: number; detail?: string }
export interface DeepHealth { ok: boolean; checks: Record<string, CheckResult> }

async function timed(fn: () => Promise<CheckResult>): Promise<CheckResult> {
  const t0 = Date.now();
  try {
    const r = await fn();
    return { ...r, ms: Date.now() - t0 };
  } catch (e) {
    // 錯誤訊息只留第一行、遮掉任何連線字串
    const msg = String((e as Error)?.message ?? e).split("\n")[0].replace(/postgres(ql)?:\/\/\S+/g, "postgres://***").slice(0, 200);
    return { status: "fail", ms: Date.now() - t0, detail: msg };
  }
}

function withTimeout<T>(p: Promise<T>, ms: number, what: string): Promise<T> {
  return Promise.race([p, new Promise<T>((_, rej) => setTimeout(() => rej(new Error(`${what} 逾時 ${ms} ms`)), ms).unref())]);
}

export async function deepHealth(): Promise<DeepHealth> {
  const [dbr, media, mig] = await Promise.all([
    timed(async () => {
      const r = await withTimeout(db.one<{ ok: number }>(`SELECT 1 AS ok`), 3000, "SELECT 1");
      return r.ok === 1 ? { status: "ok" } : { status: "fail", detail: "SELECT 1 回傳不對" };
    }),
    timed(async () => {
      const root = process.env.MEDIA_ROOT;
      if (!root) return { status: "fail", detail: "MEDIA_ROOT 未設定" };
      await access(root, FS.W_OK);
      const missing: string[] = [];
      for (const b of PUBLIC_BUCKETS) {
        try { if (!(await stat(join(root, "public", b))).isDirectory()) missing.push(b); } catch { missing.push(b); }
      }
      const staging = join(root, ".staging");
      await mkdir(staging, { recursive: true, mode: 0o750 });
      const probe = join(staging, `healthz-${process.pid}-${Date.now()}`);
      const fh = await open(probe, "wx", 0o640);
      await fh.writeFile("ok");
      await fh.close();
      await unlink(probe);
      return missing.length ? { status: "fail", detail: `缺 bucket 目錄:${missing.join(", ")}` } : { status: "ok" };
    }),
    timed(async () => {
      const r = await withTimeout(db.one<{ present: boolean }>(
        `SELECT to_regclass('aaron_migrations.schema_migrations') IS NOT NULL AS present`), 3000, "migrations");
      if (!r.present) return { status: "idle", detail: "none" };
      const last = await db.maybeOne<{ version: string | null }>(`SELECT max(version) AS version FROM aaron_migrations.schema_migrations`);
      return { status: "ok", detail: last?.version ?? "none" };
    }),
  ]);
  const rt = realtimeStatus();
  const realtime: CheckResult = !rt.started
    ? { status: "idle", detail: "尚無 SSE 連線" }
    : rt.listener === "listening"
      ? { status: "ok", detail: `${rt.connections} 條連線` }
      : { status: "fail", detail: `LISTEN 狀態 ${rt.listener}` };
  const checks = { db: dbr, realtime, media, migrations: mig };
  return { ok: Object.values(checks).every((c) => c.status !== "fail"), checks };
}
