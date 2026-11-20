/**
 * 對照環境的連線資訊(讀 dev/.env;那個檔由 dev/scripts/up.sh 產生、0600、不進 git)。
 * 只給測試 / 對照框架用,正式程式不 import 這裡。
 */
import { readFileSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";
import jwt from "jsonwebtoken";

export const REPO_DIR = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
export const DEV_DIR = join(REPO_DIR, "dev");

let loaded: Record<string, string> | null = null;
export function devEnv(): Record<string, string> {
  if (loaded) return loaded;
  // DEV_ENV_FILE:真資料唯讀對照(migration/realdata-contract.sh)用另一份設定檔(放 ~/aaron-coach-migration/,不在 repo)
  const f = process.env.DEV_ENV_FILE || join(DEV_DIR, ".env");
  if (!existsSync(f)) throw new Error(`找不到 ${f} —— 先跑 bash dev/scripts/up.sh`);
  const env: Record<string, string> = {};
  for (const line of readFileSync(f, "utf8").split("\n")) {
    const m = /^([A-Z0-9_]+)=(.*)$/.exec(line.trim());
    if (m) env[m[1]] = m[2];
  }
  const port = env.PG_PORT || "55432";
  env.CAND_URL = `postgres://aaron_app_dev:${env.APP_PASSWORD}@127.0.0.1:${port}/cand`;
  env.SUPER_ORACLE_URL = `postgres://postgres:${env.PG_SUPERUSER_PASSWORD}@127.0.0.1:${port}/oracle`;
  env.SUPER_CAND_URL = `postgres://postgres:${env.PG_SUPERUSER_PASSWORD}@127.0.0.1:${port}/cand`;
  env.PGRST_URL = `http://127.0.0.1:${env.PGRST_PORT || "55433"}`;
  // Supabase 的 service_role key 就是「role=service_role」的 HS256 JWT(用 PostgREST 的 jwt secret 簽)
  env.SERVICE_KEY = jwt.sign({ role: "service_role", iss: "supabase-dev" }, env.PGRST_JWT_SECRET, { expiresIn: "30d" });
  env.ANON_KEY = jwt.sign({ role: "anon", iss: "supabase-dev" }, env.PGRST_JWT_SECRET, { expiresIn: "30d" });
  process.env.DATABASE_URL ??= env.CAND_URL;
  loaded = env;
  return env;
}

/** 直連 cand 的原始 pool(pg 預設型別解析;測試用來跑 to_json 之類) */
export const rawCand = new pg.Pool({ connectionString: devEnv().CAND_URL, max: 2, options: "-c TimeZone=UTC" });

/** 以 service_role 打 PostgREST(oracle) */
export async function pgrst(path: string, init: RequestInit = {}): Promise<{ status: number; text: string; headers: Headers }> {
  const env = devEnv();
  const res = await fetch(env.PGRST_URL + path, {
    ...init,
    headers: { Authorization: `Bearer ${env.SERVICE_KEY}`, apikey: env.SERVICE_KEY, ...(init.headers || {}) },
  });
  return { status: res.status, text: await res.text(), headers: res.headers };
}
