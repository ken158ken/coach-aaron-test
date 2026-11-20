#!/usr/bin/env node
/**
 * 純 PG 改寫的靜態檢查 + 進度表(pure-pg 分支)
 *
 * 用 backend 內建的 TypeScript 編譯器 API 做 AST 掃描(不是 grep),輸出:
 *   1. 改寫進度表:每個檔還剩幾條 `supabaseAdmin.from(...)` 查詢鏈、幾處 Storage、
 *      幾處 Realtime、`@supabase/` import,以及 api/*.js 直打 `/rest/v1` 的地方。
 *   2. SQL 安全檢查:呼叫 db.query / db.one / db.maybeOne / db.many / db.count / t.query …
 *      時,第一個參數(SQL)不得是「含 ${…} 插值的樣板字串」或「字串 + 變數相加」,
 *      除非插值的是「白名單工具」的回傳值(sqlIdent / inList / orderBy 等,見 backend/db/helpers.ts)。
 *
 * 用法:
 *   node scripts/check-db-calls.mjs                 # 進度表 + 安全檢查
 *   node scripts/check-db-calls.mjs --json          # 機器可讀(給分工表 / CI)
 *   node scripts/check-db-calls.mjs --chains FILE   # 列出某檔每一條查詢鏈(行號、表、方法、select 字串)
 *   node scripts/check-db-calls.mjs --strict        # 有任何殘留 from() 鏈或安全問題就 exit 1(全部改完後當 CI 用)
 *
 * 安全檢查有問題一律 exit 1(不論 --strict)。
 */
import { createRequire } from "node:module";
import { readFileSync, readdirSync, statSync, existsSync } from "node:fs";
import { join, relative, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(join(ROOT, "backend", "package.json"));
const ts = require("typescript");

const args = process.argv.slice(2);
const asJson = args.includes("--json");
const strict = args.includes("--strict");
const chainsIdx = args.indexOf("--chains");
const chainsFile = chainsIdx >= 0 ? args[chainsIdx + 1] : null;

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || name === "dist" || name.startsWith(".")) continue;
    const p = join(dir, name);
    const st = statSync(p);
    if (st.isDirectory()) walk(p, out);
    else if (/\.(ts|mts)$/.test(name) && !name.endsWith(".d.ts")) out.push(p);
  }
  return out;
}

/** 名稱是 db 查詢函式的呼叫(db.query、t.one、client.query、tx.many …) */
const DB_METHODS = new Set(["query", "one", "maybeOne", "many", "count", "exec"]);
/** 樣板插值裡允許出現的白名單工具(回傳已驗證的 SQL 片段) */
const SAFE_FRAGMENT_FNS = new Set([
  "sqlIdent", "inList", "orderBy", "pageClause", "placeholders", "sqlFragment",
]);
/** 允許插值的具名常數:全大寫(例如 const USER_COLS = "...")——規範要求 SQL 片段常數用全大寫命名 */
const CONST_NAME = /^[A-Z][A-Z0-9_]*$/;

function exprText(node, sf) {
  return node.getText(sf).replace(/\s+/g, " ");
}

/** 判斷樣板插值 / 相加的一個運算元是否「安全」 */
function isSafeFragment(node) {
  if (!node) return false;
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return true;
  if (ts.isNumericLiteral(node)) return true;
  if (ts.isParenthesizedExpression(node)) return isSafeFragment(node.expression);
  if (ts.isIdentifier(node)) return CONST_NAME.test(node.text);
  if (ts.isPropertyAccessExpression(node)) {
    // 例如 COLS.USER(物件常數)
    return CONST_NAME.test(node.name.text) || (ts.isIdentifier(node.expression) && CONST_NAME.test(node.expression.text));
  }
  if (ts.isCallExpression(node)) {
    const callee = node.expression;
    const name = ts.isIdentifier(callee) ? callee.text : ts.isPropertyAccessExpression(callee) ? callee.name.text : "";
    return SAFE_FRAGMENT_FNS.has(name);
  }
  if (ts.isConditionalExpression(node)) {
    return isSafeFragment(node.whenTrue) && isSafeFragment(node.whenFalse);
  }
  if (ts.isTemplateExpression(node)) {
    return node.templateSpans.every((s) => isSafeFragment(s.expression));
  }
  if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken) {
    return isSafeFragment(node.left) && isSafeFragment(node.right);
  }
  return false;
}

/** 找出一條 supabaseAdmin.from(...) 鏈的頂端呼叫,並收集方法 */
function chainInfo(fromCall, sf) {
  // fromCall: supabaseAdmin.from(x)
  let top = fromCall;
  const methods = [];
  let selectArg = null;
  let node = fromCall;
  while (node.parent) {
    const p = node.parent;
    if (ts.isPropertyAccessExpression(p) && p.expression === node && p.parent && ts.isCallExpression(p.parent) && p.parent.expression === p) {
      methods.push(p.name.text);
      if (p.name.text === "select" && selectArg === null) {
        const a = p.parent.arguments[0];
        selectArg = a ? (ts.isStringLiteral(a) || ts.isNoSubstitutionTemplateLiteral(a) ? a.text : `‹${exprText(a, sf)}›`) : "";
      }
      top = p.parent;
      node = p.parent;
      continue;
    }
    break;
  }
  const tableArg = fromCall.arguments[0];
  const table = tableArg && ts.isStringLiteral(tableArg) ? tableArg.text : `‹${tableArg ? exprText(tableArg, sf) : "?"}›`;
  return { table, methods, selectArg, top };
}

function scanFile(path) {
  const src = readFileSync(path, "utf8");
  const sf = ts.createSourceFile(path, src, ts.ScriptTarget.ES2022, true, ts.ScriptKind.TS);
  const r = {
    file: relative(ROOT, path),
    chains: [],
    storage: [],
    realtime: [],
    supabaseImports: 0,
    otherSupabaseRefs: 0,
    unsafeSql: [],
    dbCalls: 0,
  };
  const line = (n) => sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1;

  function visit(node) {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      const m = node.moduleSpecifier.text;
      if (m.startsWith("@supabase/") || /config\/supabase(\.js)?$/.test(m)) r.supabaseImports++;
    }
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
      const pa = node.expression;
      const obj = pa.expression;
      const name = pa.name.text;
      const objIsSb = ts.isIdentifier(obj) && /^supabase(Admin)?$/.test(obj.text);
      if (objIsSb && name === "from") {
        const ci = chainInfo(node, sf);
        r.chains.push({ line: line(node), table: ci.table, methods: ci.methods, select: ci.selectArg });
      } else if (objIsSb && name === "storage") {
        // supabaseAdmin.storage.from(...) 是 PropertyAccess 不是 Call,這裡不會進來
      } else if (objIsSb && (name === "channel" || name === "removeChannel")) {
        r.realtime.push({ line: line(node), call: name });
      }
      // supabaseAdmin.storage.from(bucket).xxx()
      if (name === "from" && ts.isPropertyAccessExpression(obj) && obj.name.text === "storage" && ts.isIdentifier(obj.expression) && /^supabase(Admin)?$/.test(obj.expression.text)) {
        const p = node.parent;
        const op = p && ts.isPropertyAccessExpression(p) ? p.name.text : "?";
        r.storage.push({ line: line(node), op });
      }
      // db 呼叫的 SQL 安全檢查
      if (DB_METHODS.has(name) && ts.isIdentifier(obj) && /^(db|t|tx|client|trx)$/.test(obj.text)) {
        r.dbCalls++;
        const sqlArg = node.arguments[0];
        if (sqlArg) {
          let bad = null;
          if (ts.isTemplateExpression(sqlArg)) {
            const badSpans = sqlArg.templateSpans.filter((s) => !isSafeFragment(s.expression));
            if (badSpans.length) bad = badSpans.map((s) => "${" + exprText(s.expression, sf) + "}").join(", ");
          } else if (ts.isBinaryExpression(sqlArg) && !isSafeFragment(sqlArg)) {
            bad = "字串相加:" + exprText(sqlArg, sf).slice(0, 80);
          } else if (ts.isIdentifier(sqlArg) && !CONST_NAME.test(sqlArg.text)) {
            // 傳變數:只允許全大寫具名常數;小寫變數要人工確認 → 列為警告型問題
            bad = `SQL 參數是變數 ${sqlArg.text}(請改用全大寫具名常數,或直接寫字面 SQL)`;
          }
          if (bad) r.unsafeSql.push({ line: line(node), detail: bad });
        }
      }
    }
    if (ts.isIdentifier(node) && /^supabase(Admin)?$/.test(node.text)) r.otherSupabaseRefs++;
    ts.forEachChild(node, visit);
  }
  visit(sf);
  return r;
}

function scanApiJs() {
  const out = [];
  const dir = join(ROOT, "api");
  if (!existsSync(dir)) return out;
  for (const name of readdirSync(dir)) {
    if (!name.endsWith(".js")) continue;
    const src = readFileSync(join(dir, name), "utf8");
    const rest = (src.match(/rest\/v1/g) || []).length;
    const fetchRest = (src.match(/fetchRest\s*\(/g) || []).length;
    const sbEnv = (src.match(/SUPABASE_/g) || []).length;
    if (rest || fetchRest || sbEnv) out.push({ file: `api/${name}`, restV1: rest, fetchRestCalls: fetchRest, supabaseEnvRefs: sbEnv });
  }
  return out;
}

const files = walk(join(ROOT, "backend")).filter((p) => !p.includes(`${join("backend", "db")}/`) && !p.includes("/__contract__/"));
const results = files.map(scanFile);

if (chainsFile) {
  const r = results.find((x) => x.file === chainsFile || x.file.endsWith(chainsFile));
  if (!r) { console.error("找不到檔案", chainsFile); process.exit(2); }
  for (const c of r.chains) {
    console.log(`${r.file}:${c.line}\t${c.table}\t.${c.methods.join(".")}\t${c.select ?? ""}`);
  }
  for (const s of r.storage) console.log(`${r.file}:${s.line}\t[storage]\t${s.op}`);
  for (const s of r.realtime) console.log(`${r.file}:${s.line}\t[realtime]\t${s.call}`);
  process.exit(0);
}

const rows = results.filter((r) => r.chains.length || r.storage.length || r.realtime.length || r.supabaseImports || r.unsafeSql.length || r.dbCalls);
const api = scanApiJs();
const total = {
  chains: rows.reduce((a, r) => a + r.chains.length, 0),
  storage: rows.reduce((a, r) => a + r.storage.length, 0),
  realtime: rows.reduce((a, r) => a + r.realtime.length, 0),
  dbCalls: rows.reduce((a, r) => a + r.dbCalls, 0),
  unsafe: rows.reduce((a, r) => a + r.unsafeSql.length, 0),
  filesWithChains: rows.filter((r) => r.chains.length).length,
};

if (asJson) {
  console.log(JSON.stringify({ total, files: rows, api }, null, 2));
} else {
  const pad = (s, n) => String(s).padEnd(n);
  const padl = (s, n) => String(s).padStart(n);
  console.log("== 改寫進度表(supabaseAdmin.from 鏈 = 還沒改的查詢;Storage / Realtime 不在這次改寫範圍) ==");
  console.log(pad("檔案", 42) + padl("from鏈", 7) + padl("Storage", 9) + padl("Realtime", 9) + padl("db呼叫", 8) + padl("@supabase import", 18));
  for (const r of rows.sort((a, b) => b.chains.length - a.chains.length || a.file.localeCompare(b.file))) {
    console.log(pad(r.file, 42) + padl(r.chains.length, 7) + padl(r.storage.length, 9) + padl(r.realtime.length, 9) + padl(r.dbCalls, 8) + padl(r.supabaseImports, 18));
  }
  console.log("-".repeat(93));
  console.log(pad(`合計(${total.filesWithChains} 個檔還有 from 鏈)`, 42) + padl(total.chains, 7) + padl(total.storage, 9) + padl(total.realtime, 9) + padl(total.dbCalls, 8));
  if (api.length) {
    console.log("\n== api/*.js 直打 PostgREST ==");
    for (const a of api) console.log(`${pad(a.file, 20)} rest/v1 字樣 ${a.restV1}、fetchRest() 呼叫 ${a.fetchRestCalls}、SUPABASE_* ${a.supabaseEnvRefs}`);
  }
  console.log("\n== SQL 安全檢查(db.* 第一個參數不得拼接變數) ==");
  if (!total.unsafe) console.log("通過:0 個問題");
  for (const r of rows) for (const u of r.unsafeSql) console.log(`✗ ${r.file}:${u.line}  ${u.detail}`);
}

if (total.unsafe) process.exit(1);
if (strict && (total.chains || api.some((a) => a.fetchRestCalls))) process.exit(1);
