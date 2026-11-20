/**
 * 起 OLD / NEW 兩個 Express 後端(各自一個 node 行程,tsx 直接跑 TypeScript)。
 *   OLD = 基準版原始碼(dev/.baseline = 改寫前的 commit,git worktree)→ supabase-js → 閘道 → PostgREST → oracle
 *   NEW = 目前工作目錄的 backend → db 模組 → cand(還沒改寫的檔:supabase-js → 閘道 → postgrest-cand → cand)
 * 兩邊同一組 JWT_SECRET / CRON_SECRET / 假的第三方設定,並以 no-egress 擋掉所有對外連線。
 */
import { spawn, type ChildProcess, execFileSync } from "node:child_process";
import { existsSync, mkdirSync, openSync, lstatSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { REPO_DIR, DEV_DIR, devEnv } from "./devenv.js";
import { CONTRACT_SUPABASE_HOST, OLD_SUPABASE_URL, MEDIA_ROOTS } from "./media.js";

export const BASELINE_DIR = join(DEV_DIR, ".baseline");
/** 報表 / 後端 log 的目錄;真資料對照時由 CONTRACT_OUT_DIR 指到 ~/aaron-coach-migration/ 底下(報表含資料內容,不能留在 repo) */
export const OUT_DIR = process.env.CONTRACT_OUT_DIR || join(DEV_DIR, "out");

/** 基準版:預設 = 本分支與 origin/main 的分岔點(= 改寫前的正式版);可用 CONTRACT_BASELINE_REF 覆寫 */
export function ensureBaseline(): string {
  const ref = process.env.CONTRACT_BASELINE_REF
    || execFileSync("git", ["-C", REPO_DIR, "merge-base", "HEAD", "origin/main"], { encoding: "utf8" }).trim();
  if (!existsSync(BASELINE_DIR)) {
    execFileSync("git", ["-C", REPO_DIR, "worktree", "add", "--detach", BASELINE_DIR, ref], { stdio: "ignore" });
  } else {
    execFileSync("git", ["-C", BASELINE_DIR, "checkout", "--detach", "-q", ref], { stdio: "ignore" });
  }
  // 基準版有自己的 node_modules(依它自己的 package-lock 安裝):W7 之後 backend 已沒有 @supabase/supabase-js,
  // 舊程式(標準答案端)與對照工具需要的 supabase-js 只存在這裡(dev/.baseline 不進 git、不進部署映像)。
  // 舊做法(符號連結到 backend/node_modules)遇到就換掉。
  const bdir = join(BASELINE_DIR, "backend");
  const nm = join(bdir, "node_modules");
  let isLink = false;
  try { isLink = lstatSync(nm).isSymbolicLink(); } catch { /* 不存在 */ }
  if (isLink) unlinkSync(nm);
  if (!existsSync(join(nm, "@supabase", "supabase-js"))) {
    console.log("  (第一次:安裝基準版的依賴 npm ci → dev/.baseline/backend/node_modules)");
    execFileSync("npm", ["ci", "--no-audit", "--no-fund", "--ignore-scripts"], { cwd: bdir, stdio: "ignore" });
  }
  return ref;
}

export interface AppProc {
  name: "old" | "new";
  port: number;
  proc: ChildProcess;
  base: string;
}

export const CRON_SECRET = "contract-cron-secret-0123456789abcdef";

function commonEnv(): NodeJS.ProcessEnv {
  const env = devEnv();
  return {
    PATH: process.env.PATH,
    HOME: process.env.HOME,
    NODE_ENV: "test",
    JWT_SECRET: env.APP_JWT_SECRET,
    CRON_SECRET,
    FRONTEND_URL: "http://127.0.0.1:5173",
    SITE_URL: "https://aaron-coach.example.test",
    OAUTH_CALLBACK_BASE_URL: "http://127.0.0.1:5173",
    // 真資料對照:身分改成資料庫裡實際存在的使用者(realdata/cases.ts realIdentities()),兩邊同值
    COACH_EMAIL: process.env.CONTRACT_COACH_EMAIL || "coach.aaron@example.test",
    DEVELOPER_EMAIL: process.env.CONTRACT_DEVELOPER_EMAIL || "admin.dev@example.test",
    INDEXNOW_DISABLED: "1",
    TZ: "Asia/Taipei", // 刻意不是 UTC:確保兩邊都不依賴容器時區(舊程式在 Vercel 是 UTC,這裡壓力測試)
  };
}

export async function startApp(name: "old" | "new", port: number, gatewayPort: number): Promise<AppProc> {
  mkdirSync(OUT_DIR, { recursive: true });
  const env = devEnv();
  const backendDir = name === "old" ? join(BASELINE_DIR, "backend") : join(REPO_DIR, "backend");
  const tsx = join(REPO_DIR, "backend", "node_modules", "tsx", "dist", "esm", "index.mjs");
  const noEgress = join(REPO_DIR, "backend", "__contract__", "lib", "no-egress.mjs");
  const log = openSync(join(OUT_DIR, `${name}.log`), "w");
  const proc = spawn(process.execPath, ["--import", tsx, "--import", noEgress, "index.ts"], {
    cwd: backendDir,
    env: {
      ...commonEnv(),
      PORT: String(port),
      // OLD:SUPABASE_URL 用「像雲端的」網址(公開網址形狀 = 正式環境舊網址),no-egress 的主機別名導到本機假閘道。
      // NEW:沒有任何 SUPABASE_*(W7:確認 NEW 不再依賴);檔案走 MEDIA_ROOT(拋棄式目錄,lib/media.ts)、即時事件走 PG NOTIFY。
      ...(name === "old"
        ? { SUPABASE_URL: OLD_SUPABASE_URL, SUPABASE_ANON_KEY: env.ANON_KEY, SUPABASE_SERVICE_KEY: env.SERVICE_KEY, CONTRACT_HOST_ALIAS: `${CONTRACT_SUPABASE_HOST}=127.0.0.1:${gatewayPort}` }
        : { DATABASE_URL: env.CAND_URL, DB_APPLICATION_NAME: "contract-new", MEDIA_ROOT: MEDIA_ROOTS.new }),
    },
    stdio: ["ignore", log, log],
  });
  const base = `http://127.0.0.1:${port}`;
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    if (proc.exitCode !== null) throw new Error(`${name} 後端啟動失敗(exit ${proc.exitCode}),看 dev/out/${name}.log`);
    try {
      const r = await fetch(`${base}/api/health`);
      if (r.ok) return { name, port, proc, base };
    } catch { /* 還沒起來 */ }
    await new Promise((r) => setTimeout(r, 300));
  }
  proc.kill("SIGTERM");
  throw new Error(`${name} 後端 60 秒內沒起來,看 dev/out/${name}.log`);
}

export async function stopApp(a: AppProc): Promise<void> {
  if (a.proc.exitCode !== null) return;
  a.proc.kill("SIGTERM");
  await new Promise<void>((ok) => {
    const t = setTimeout(() => { a.proc.kill("SIGKILL"); ok(); }, 5000);
    a.proc.once("exit", () => { clearTimeout(t); ok(); });
  });
}

/**
 * 從基準版的 node_modules 載入舊套件(@supabase/postgrest-js、@supabase/storage-js…):
 * 正式程式已沒有任何 @supabase 相依(W7),只有對照工具 / 測試要拿舊版當標準答案時用。
 */
export async function importLegacy<T = Record<string, unknown>>(spec: string): Promise<T> {
  ensureBaseline();
  const { createRequire } = await import("node:module");
  const { pathToFileURL } = await import("node:url");
  const req = createRequire(join(BASELINE_DIR, "backend", "package.json"));
  return (await import(pathToFileURL(req.resolve(spec)).href)) as T;
}
