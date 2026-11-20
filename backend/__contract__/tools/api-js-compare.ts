/**
 * api/*.js(sitemap / llms / cron)改寫前後輸出比對。對照 runner 只打 Express 路由,打不到這三支,所以另寫。
 *
 *   OLD = dev/.baseline/api/*.js(改寫前,直打 PostgREST)→ 假閘道(/rest/v1 → PostgREST)→ oracle
 *   NEW = 工作目錄 api/*.js(改寫後)→ 動態 import ../backend/dist/db/index.js → cand
 *
 * 兩邊同一份資料(先 _dev.reset()),同一組 SITE_URL / CRON_SECRET。每個情境比:HTTP 狀態碼、
 * content-type / cache-control 標頭、本體逐位元組(cron 的 timestamp 例外:執行當下時間,遮掉再比)。
 * 情境裡的資料變動(UPDATE / 改欄位名)兩邊都做,做完還原。
 *
 * 用法(在 backend/):
 *   node --import tsx __contract__/tools/api-js-compare.ts            # 先 tsc 編譯 backend/dist(NEW 要載入它)
 *   node --import tsx __contract__/tools/api-js-compare.ts --no-build # dist 已是最新時略過編譯
 *
 * 前提:對照環境已起(bash dev/scripts/up.sh);只連 127.0.0.1。
 */
import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { devEnv, REPO_DIR } from "../lib/devenv.js";
import { sides, type DbSide } from "../lib/dbstate.js";
import { Gateway } from "../lib/gateway.js";
import { BASELINE_DIR, ensureBaseline, CRON_SECRET } from "../lib/apps.js";

const env = devEnv();
const flag = (f: string) => process.argv.includes(f);
const PORT_BASE = Number(env.CONTRACT_PORT_BASE || 55432);
const GW_PORT = PORT_BASE + 25;
const SITE_URL = "https://aaron-coach.example.test";

type Handler = (req: unknown, res: unknown) => Promise<void>;
interface Out { status: number; headers: Record<string, string>; body: string }

/** Vercel / adapter 風格的最小 res:status().json() / setHeader().end() */
function call(handler: Handler, url: string, headers: Record<string, string> = {}): Promise<Out> {
  return new Promise((resolve, reject) => {
    const out: Out = { status: 200, headers: {}, body: "" };
    const res = {
      status(c: number) { out.status = c; return res; },
      setHeader(k: string, v: string) { out.headers[k.toLowerCase()] = String(v); return res; },
      json(o: unknown) { out.headers["content-type"] ??= "application/json"; out.body = JSON.stringify(o); resolve(out); return res; },
      end(b?: string) { out.body = b ?? ""; resolve(out); return res; },
    };
    const req = { method: "GET", url, headers };
    handler(req, res).catch(reject);
  });
}

const OLD_ENV = { SUPABASE_URL: `http://127.0.0.1:${GW_PORT}`, SUPABASE_SERVICE_KEY: env.SERVICE_KEY };
const NEW_ENV = { DATABASE_URL: env.CAND_URL, DB_APPLICATION_NAME: "api-js-compare" };

/** 只讓該邊需要的環境變數存在:OLD 看不到 DATABASE_URL、NEW 看不到 SUPABASE_*(確認 NEW 不再依賴它們) */
function useEnv(which: "old" | "new"): void {
  for (const k of [...Object.keys(OLD_ENV), ...Object.keys(NEW_ENV)]) delete process.env[k];
  Object.assign(process.env, which === "old" ? OLD_ENV : NEW_ENV);
}

const mask = (o: Out, file: string): Out =>
  file === "cron" ? { ...o, body: o.body.replace(/"timestamp":"[^"]*"/, '"timestamp":"‹now›"') } : o;

interface Scenario {
  name: string;
  /** 兩邊都執行的資料變動(superuser);undo 在比對後執行(DDL 類要自己還原,資料類靠 reset) */
  setup?: string[];
  undo?: string[];
  /** 有 DDL → 通知 PostgREST 重新載入 schema cache */
  ddl?: boolean;
  calls: Array<{ file: "sitemap" | "llms" | "cron"; url: string; headers?: Record<string, string> }>;
}

const ALL_CALLS: Scenario["calls"] = [
  { file: "sitemap", url: "/sitemap.xml" },
  { file: "llms", url: "/llms.txt" },
  { file: "llms", url: "/llms-full.txt" },
  { file: "cron", url: "/api/cron", headers: { authorization: `Bearer ${CRON_SECRET}` } },
  { file: "cron", url: "/api/cron", headers: { authorization: "Bearer wrong" } },
  { file: "cron", url: "/api/cron" },
];

const SCENARIOS: Scenario[] = [
  { name: "固定資料", calls: ALL_CALLS },
  {
    name: "主題分類頁(兩篇同分類)+ AEO 內容",
    setup: [
      `UPDATE articles SET article_category = 'sales', updated_at = '2026-11-15 08:00:00' WHERE article_id IN (1, 2)`,
      `UPDATE articles SET answer_summary = '一句話<b>結論</b>', key_points = '["重點一", "<i>重點二</i>"]'::jsonb,
              faq = '[{"question": "Q1?", "answer": "A1"}, {"question": "", "answer": "x"}]'::jsonb WHERE article_id = 1`,
      `UPDATE courses SET answer_summary = repeat('長', 150), key_points = '"not-array"'::jsonb WHERE course_id = 1`,
      `UPDATE articles SET article_slug = NULL WHERE article_id = 3`,
    ],
    calls: ALL_CALLS.slice(0, 3),
  },
  {
    name: "全部下架(空清單)",
    setup: [
      `UPDATE articles SET status = 'draft'`,
      `UPDATE courses SET status = 'draft'`,
      `UPDATE lesson_videos SET is_published = false`,
      `UPDATE lp_projects SET status = 'draft'`,
    ],
    calls: ALL_CALLS.slice(0, 3),
  },
  {
    name: "AEO 欄位不存在(migration 041 未套用 → 降級查詢)",
    setup: [`ALTER TABLE articles RENAME COLUMN faq TO faq__tmp_g2`, `ALTER TABLE courses RENAME COLUMN key_points TO key_points__tmp_g2`],
    undo: [`ALTER TABLE articles RENAME COLUMN faq__tmp_g2 TO faq`, `ALTER TABLE courses RENAME COLUMN key_points__tmp_g2 TO key_points`],
    ddl: true,
    calls: ALL_CALLS.slice(1, 3),
  },
];

async function runSql(both: DbSide[], sqls: string[] | undefined, ddl: boolean | undefined): Promise<void> {
  if (!sqls?.length) return;
  for (const s of both) for (const q of sqls) await s.pool.query(q);
  if (ddl) {
    await both[0].pool.query(`NOTIFY pgrst, 'reload schema'`);
    await new Promise((r) => setTimeout(r, 1500));
  }
}

async function main(): Promise<void> {
  ensureBaseline();
  if (!flag("--no-build")) {
    console.log("編譯 backend/dist(NEW 的 api/*.js 會動態 import ../backend/dist/db/index.js)…");
    execFileSync(process.execPath, [join(REPO_DIR, "backend", "node_modules", "typescript", "bin", "tsc"), "-p", join(REPO_DIR, "backend")], { stdio: "inherit" });
  }
  process.env.SITE_URL = SITE_URL;
  process.env.CRON_SECRET = CRON_SECRET;
  process.env.TZ = "Asia/Taipei"; // 同 runner:確認不依賴容器時區

  const req = createRequire(import.meta.url);
  const load = (dir: string, file: string): Handler => req(join(dir, "api", `${file}.js`));
  const handlers = {
    old: { sitemap: load(BASELINE_DIR, "sitemap"), llms: load(BASELINE_DIR, "llms"), cron: load(BASELINE_DIR, "cron") },
    new: { sitemap: load(REPO_DIR, "sitemap"), llms: load(REPO_DIR, "llms"), cron: load(REPO_DIR, "cron") },
  };

  const { oracle, cand } = sides();
  const gw = new Gateway("old", env.PGRST_URL, GW_PORT);
  await gw.start();
  let pass = 0, fail = 0;
  try {
    for (const sc of SCENARIOS) {
      console.log(`\n== ${sc.name}`);
      await Promise.all([oracle.reset(), cand.reset()]);
      try {
        await runSql([oracle, cand], sc.setup, sc.ddl);
        for (const c of sc.calls) {
          useEnv("old");
          const o = mask(await call(handlers.old[c.file], c.url, c.headers), c.file);
          useEnv("new");
          const n = mask(await call(handlers.new[c.file], c.url, c.headers), c.file);
          const diffs: string[] = [];
          if (o.status !== n.status) diffs.push(`狀態碼 OLD=${o.status} NEW=${n.status}`);
          for (const h of ["content-type", "cache-control"]) {
            if (o.headers[h] !== n.headers[h]) diffs.push(`標頭 ${h} OLD=${o.headers[h]} NEW=${n.headers[h]}`);
          }
          if (o.body !== n.body) {
            const ol = o.body.split("\n"), nl = n.body.split("\n");
            const i = ol.findIndex((l, k) => l !== nl[k]);
            const k = i < 0 ? ol.length : i;
            const sameSet = [...ol].sort().join("\n") === [...nl].sort().join("\n");
            diffs.push(`本體不同(${sameSet ? "同一組行、順序不同" : "內容不同"});第 ${k + 1} 行 OLD=${JSON.stringify(ol[k])} NEW=${JSON.stringify(nl[k])}`);
          }
          const label = `${c.file} ${c.url}${c.headers?.authorization ? ` (${c.headers.authorization === `Bearer ${CRON_SECRET}` ? "正確密鑰" : "錯誤密鑰"})` : ""}`;
          if (diffs.length) {
            fail++;
            console.log(`✗ ${label}  (${o.status}/${n.status})`);
            for (const d of diffs) console.log(`    ${d}`);
          } else {
            pass++;
            const lines = o.body.split("\n").length;
            console.log(`✓ ${label}  (${o.status}/${n.status},${o.body.length} 字元 / ${lines} 行,逐位元組相同)`);
          }
        }
      } finally {
        await runSql([oracle, cand], sc.undo, sc.ddl);
      }
    }
  } finally {
    await Promise.all([oracle.reset(), cand.reset()]);
    await gw.stop();
    await oracle.end(); await cand.end();
    try {
      const m = await import(join(REPO_DIR, "backend", "dist", "db", "index.js"));
      await m.db.close();
    } catch { /* NEW 沒載入過 db 也無妨 */ }
  }
  console.log(`\napi/*.js 比對:通過 ${pass}、失敗 ${fail} / 共 ${pass + fail}`);
  if (fail) process.exitCode = 1;
  setTimeout(() => process.exit(process.exitCode ?? 0), 200).unref();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
