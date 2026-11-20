#!/usr/bin/env node
/**
 * 擋住 Supabase 重新進入正式程式(plans/66 W7:方案 A「純 PostgreSQL,不留任何 Supabase 元件」)。
 *
 *   node scripts/check-no-supabase.mjs              # 有任何一條 → exit 1
 *   node scripts/check-no-supabase.mjs --self-test  # 證明檢查真的抓得到(假檔案)
 *
 * 檢查(正式程式 = backend / frontend / api / scripts / 根目錄;不含 node_modules、dist、對照測試框架):
 *   1. package.json(根、backend、frontend)的任何 dependencies 出現 `@supabase/*` 或 `supabase`
 *   2. package-lock.json 裡有 `node_modules/@supabase/` 套件(間接相依也算)
 *   3. 原始碼 import / require / 動態 import `@supabase/…` 或 `config/supabase`
 *   4. 原始碼讀 `process.env.SUPABASE_*` / `import.meta.env.VITE_SUPABASE_*`
 *
 * 刻意不擋(本來就要提到 Supabase 的):文件(*.md)、migration/(搬家工具要連 Supabase 匯出)、backend/__contract__/
 * (對照測試的標準答案端就是舊程式)、測試檔經 `importLegacy()` 載入基準版 node_modules 的舊套件、
 * 過渡期辨識舊網址的正規式(字串 `supabase.co`,不是相依)。
 * 跑在:`npm run verify`(dev/scripts/verify-all.sh)、GitHub CI(.github/workflows/ci.yml)、部署映像建置(~/aaron-coach Dockerfile)。
 */
import { existsSync, readFileSync, readdirSync, statSync, mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { join, relative, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";

const SRC_EXT = /\.(ts|tsx|mts|cts|js|jsx|mjs|cjs)$/;
const SKIP_DIRS = new Set(["node_modules", "dist", ".git", "__contract__", "mobile", "migration", "dev", "REPORTS", ".baseline"]);
const SCAN_ROOTS = ["backend", "frontend", "api", "scripts"];
const SELF = "scripts/check-no-supabase.mjs";

const IMPORT_RE = /(?:from\s*|import\s*\(\s*|require\s*\(\s*|import\s+)["'`](@supabase\/[^"'`]+|[^"'`]*config\/supabase(?:\.js|\.ts)?)["'`]/g;
const ENV_RE = /(process\.env|import\.meta\.env)(?:\.|\[\s*["'`])(VITE_)?SUPABASE_[A-Z_]*/g;

function walk(dir, out) {
  if (!existsSync(dir)) return out;
  for (const name of readdirSync(dir)) {
    if (SKIP_DIRS.has(name)) continue;
    const p = join(dir, name);
    const st = statSync(p);
    if (st.isDirectory()) walk(p, out);
    else if (SRC_EXT.test(name)) out.push(p);
  }
  return out;
}

export function check(root) {
  const problems = [];
  for (const pj of ["package.json", "backend/package.json", "frontend/package.json"]) {
    const f = join(root, pj);
    if (!existsSync(f)) continue;
    const j = JSON.parse(readFileSync(f, "utf8"));
    for (const sec of ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies"]) {
      for (const name of Object.keys(j[sec] || {})) {
        if (name.startsWith("@supabase/") || name === "supabase") problems.push(`${pj} ${sec}:${name}`);
      }
    }
  }
  for (const pl of ["package-lock.json", "backend/package-lock.json", "frontend/package-lock.json"]) {
    const f = join(root, pl);
    if (!existsSync(f)) continue;
    const j = JSON.parse(readFileSync(f, "utf8"));
    for (const k of Object.keys(j.packages || {})) {
      if (/(^|\/)node_modules\/(@supabase\/|supabase$)/.test(k)) problems.push(`${pl}:${k}`);
    }
  }
  const files = SCAN_ROOTS.flatMap((d) => walk(join(root, d), []));
  for (const f of files) {
    const rel = relative(root, f);
    if (rel === SELF || /(^|\/)__tests__\//.test(rel)) continue;
    const text = readFileSync(f, "utf8");
    for (const m of text.matchAll(IMPORT_RE)) problems.push(`${rel}:${text.slice(0, m.index).split("\n").length} import ${m[1]}`);
    for (const m of text.matchAll(ENV_RE)) problems.push(`${rel}:${text.slice(0, m.index).split("\n").length} 讀取 ${m[0]}`);
  }
  return problems;
}

function selfTest() {
  const t = mkdtempSync(join(tmpdir(), "nosb-"));
  try {
    mkdirSync(join(t, "backend", "routes"), { recursive: true });
    mkdirSync(join(t, "frontend", "src"), { recursive: true });
    mkdirSync(join(t, "backend", "__contract__"), { recursive: true });
    writeFileSync(join(t, "backend", "package.json"), JSON.stringify({ dependencies: { pg: "1", "@supabase/supabase-js": "2" } }));
    writeFileSync(join(t, "frontend", "package-lock.json"), JSON.stringify({ packages: { "node_modules/x/node_modules/@supabase/realtime-js": {} } }));
    writeFileSync(join(t, "backend", "routes", "a.ts"), `import { supabaseAdmin } from "../config/supabase.js";\nconst u = process.env.SUPABASE_URL;\n`);
    writeFileSync(join(t, "frontend", "src", "b.tsx"), `const c = await import("@supabase/supabase-js");\nconst k = import.meta.env.VITE_SUPABASE_ANON_KEY;\n`);
    writeFileSync(join(t, "frontend", "src", "ok.ts"), `// 過渡期:認得 https://x.supabase.co/storage/v1/object/public/ 舊網址\nconst re = /supabase\\.co/;\n`);
    writeFileSync(join(t, "backend", "__contract__", "old.ts"), `import { createClient } from "@supabase/supabase-js";\n`);
    const p = check(t);
    const want = ["backend/package.json", "frontend/package-lock.json", "routes/a.ts:1 import", "routes/a.ts:2 讀取", "src/b.tsx:1 import", "src/b.tsx:2 讀取"];
    const missing = want.filter((w) => !p.some((x) => x.includes(w)));
    const extra = p.filter((x) => x.includes("ok.ts") || x.includes("__contract__"));
    if (missing.length || extra.length || p.length !== 6) {
      console.error("✗ self-test 失敗", { problems: p, missing, extra });
      process.exit(1);
    }
    console.log(`✓ self-test:6 種引入方式全部抓到;文件式字串 / 對照框架不誤判`);
  } finally {
    rmSync(t, { recursive: true, force: true });
  }
}

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (isMain) {
  if (process.argv.includes("--self-test")) selfTest();
  else {
    const root = join(dirname(fileURLToPath(import.meta.url)), "..");
    const p = check(root);
    if (p.length) {
      console.error(`✗ 正式程式又出現 Supabase(${p.length} 處;plans/66 方案 A 不留任何 Supabase 元件):`);
      for (const x of p) console.error(`  - ${x}`);
      process.exit(1);
    }
    console.log("✓ 沒有任何 @supabase 相依 / import / SUPABASE_* 讀取(backend / frontend / api / scripts)");
  }
}
