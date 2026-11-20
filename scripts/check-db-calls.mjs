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
 *      第一個參數不論是什麼形式(樣板、相加、變數、三元運算子 `c ? A : B`、`OBJ[key]` 查表、函式呼叫、屬性存取)
 *      都要能證明只由字面 / 全大寫常數 / 白名單工具組成;證明不了 → 列為問題。
 *      掃描範圍:backend/**(db/ 與 __contract__/ 以外)+ api/*.js(CommonJS,G2 改寫後也經 db 模組)。
 *      查詢物件:db / t / tx / client / trx,以及任何 `X.tx(async (名稱) => …)` 的交易參數名稱。
 *
 * 用法:
 *   node scripts/check-db-calls.mjs                 # 進度表 + 安全檢查
 *   node scripts/check-db-calls.mjs --json          # 機器可讀(給分工表 / CI)
 *   node scripts/check-db-calls.mjs --chains FILE   # 列出某檔每一條查詢鏈(行號、表、方法、select 字串)
 *   node scripts/check-db-calls.mjs --strict        # 有任何殘留 from() 鏈或安全問題就 exit 1(全部改完後當 CI 用)
 *   CHECK_DB_PREPARE_URL=postgres://… node scripts/check-db-calls.mjs --prepare
 *                                                   # schema 靜態檢查:把每條能靜態還原的 SQL 在該庫 PREPARE 一次
 *                                                   # (表 / 欄位 / 函式 / 型別不存在 → 列為問題,exit 1)。只 PREPARE、不執行;
 *                                                   # 用於「真資料載入的純 PG 庫」(migration/realdata-contract.sh check-db)或對照環境 cand
 *
 * 安全檢查有問題一律 exit 1(不論 --strict)。
 */
import { createRequire } from "node:module";
import { readFileSync, readdirSync, statSync, existsSync } from "node:fs";
import { join, relative, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const SELF_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const rootIdx = process.argv.indexOf("--root");
// --root <目錄>:掃別的工作目錄(例如 dev/.baseline = 改寫前的原始碼)
const ROOT = rootIdx >= 0 ? process.argv[rootIdx + 1] : SELF_ROOT;
const require = createRequire(join(SELF_ROOT, "backend", "package.json"));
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
const SAFE_FRAGMENT_FNS = new Set(["sqlIdent", "sqlIdentList", "orderBy", "patchSet"]);
/** 允許插值的具名常數:全大寫(例如 const USER_COLS = "...")——規範要求 SQL 片段常數用全大寫命名 */
const CONST_NAME = /^[A-Z][A-Z0-9_]*$/;

function exprText(node, sf) {
  return node.getText(sf).replace(/\s+/g, " ");
}

/** 檔內「名稱 → 宣告的初始值」;用來判斷 ${set.sql} 的 set 是不是 patchSet(...) 的結果 */
let DECLS = new Map();
/** 交易 callback 的參數名(db.tx(async (q) => …) 的 q),也當成查詢物件 */
let TX_PARAMS = new Set();
const DB_RECEIVER = /^(db|t|tx|client|trx)$/;
function collectDecls(sf) {
  DECLS = new Map();
  TX_PARAMS = new Set();
  const visit = (n) => {
    if (ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression) && n.expression.name.text === "tx") {
      const fn = n.arguments[0];
      if (fn && (ts.isArrowFunction(fn) || ts.isFunctionExpression(fn)) && fn.parameters[0] && ts.isIdentifier(fn.parameters[0].name)) {
        TX_PARAMS.add(fn.parameters[0].name.text);
      }
    }
    if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name)) {
      const list = DECLS.get(n.name.text) ?? [];
      // 只有 const 才算(let / var 之後可能被改成拼接字串)
      const isConst = ts.isVariableDeclarationList(n.parent) && (n.parent.flags & ts.NodeFlags.Const) !== 0;
      list.push(isConst ? n.initializer ?? null : null);
      DECLS.set(n.name.text, list);
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
}
/** 這個識別字在檔內的每個宣告,初始值都是安全片段(或白名單工具呼叫)? */
function identBoundToSafe(name, seen = new Set()) {
  if (seen.has(name)) return false; // 循環參照(只在同一條展開路徑上算;兄弟分支各自一份)
  const inits = DECLS.get(name);
  if (!inits || !inits.length) return false;
  const path = new Set(seen).add(name);
  return inits.every((i) => i && isSafeFragment(i, path));
}

/** 判斷樣板插值 / 相加的一個運算元是否「安全」 */
function isSafeFragment(node, seen = new Set()) {
  if (!node) return false;
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return true;
  if (ts.isNumericLiteral(node)) return true;
  if (ts.isParenthesizedExpression(node)) return isSafeFragment(node.expression, seen);
  if (ts.isIdentifier(node)) {
    // 全大寫常數:檔內有宣告 → 每個宣告都要是 const 且初始值安全(防 `let WHERE = req…` 或 `const X = \`…${req.x}\``);
    // 檔內沒宣告(import 進來的常數)→ 依命名規範接受
    if (CONST_NAME.test(node.text)) return DECLS.has(node.text) ? identBoundToSafe(node.text, seen) : true;
    return identBoundToSafe(node.text, seen);
  }
  if (ts.isNonNullExpression(node) || ts.isAsExpression(node) || ts.isTypeAssertionExpression?.(node) || ts.isSatisfiesExpression?.(node)) {
    return isSafeFragment(node.expression, seen);
  }
  if (ts.isObjectLiteralExpression(node)) {
    // 常數物件(查表用):每個屬性值都要安全
    return node.properties.every((p) => ts.isPropertyAssignment(p) && isSafeFragment(p.initializer, seen));
  }
  if (ts.isArrayLiteralExpression(node)) return node.elements.every((e) => isSafeFragment(e, seen));
  if (ts.isPropertyAccessExpression(node)) {
    // set.sql(set = patchSet(...))
    if (node.name.text === "sql" && ts.isIdentifier(node.expression) && identBoundToSafe(node.expression.text, seen)) return true;
    // COLS.USER / Q.list:物件本身要是安全常數(全大寫且未在檔內被不安全地宣告,或檔內 const 物件常數)
    return isSafeFragment(node.expression, seen) && !ts.isCallExpression(node.expression);
  }
  if (ts.isElementAccessExpression(node)) {
    // OBJ[key] 查表:鍵可以是任何值(查不到 → undefined → db 擋下),但物件必須是安全常數
    return isSafeFragment(node.expression, seen);
  }
  if (ts.isCallExpression(node)) {
    const callee = node.expression;
    const name = ts.isIdentifier(callee) ? callee.text : ts.isPropertyAccessExpression(callee) ? callee.name.text : "";
    return SAFE_FRAGMENT_FNS.has(name);
  }
  if (ts.isConditionalExpression(node)) {
    return isSafeFragment(node.whenTrue, seen) && isSafeFragment(node.whenFalse, seen);
  }
  if (ts.isTemplateExpression(node)) {
    return node.templateSpans.every((s) => isSafeFragment(s.expression, seen));
  }
  if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken) {
    return isSafeFragment(node.left, seen) && isSafeFragment(node.right, seen);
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

function scanFile(path, srcOverride) {
  const src = srcOverride ?? readFileSync(path, "utf8");
  const sf = ts.createSourceFile(path, src, ts.ScriptTarget.ES2022, true, /\.c?js$/.test(path) ? ts.ScriptKind.JS : ts.ScriptKind.TS);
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
  collectDecls(sf);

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
      if (DB_METHODS.has(name) && ts.isIdentifier(obj) && (DB_RECEIVER.test(obj.text) || TX_PARAMS.has(obj.text))) {
        r.dbCalls++;
        const sqlArg = node.arguments[0];
        if (!sqlArg) {
          r.unsafeSql.push({ line: line(node), detail: "沒有 SQL 參數" });
        } else if (!ts.isStringLiteral(sqlArg) && !ts.isNoSubstitutionTemplateLiteral(sqlArg) && !isSafeFragment(sqlArg)) {
          let bad;
          if (ts.isTemplateExpression(sqlArg)) {
            bad = sqlArg.templateSpans.filter((s) => !isSafeFragment(s.expression)).map((s) => "${" + exprText(s.expression, sf) + "}").join(", ");
          } else if (ts.isBinaryExpression(sqlArg)) {
            bad = "字串相加:" + exprText(sqlArg, sf).slice(0, 80);
          } else if (ts.isIdentifier(sqlArg)) {
            bad = `SQL 參數是變數 ${sqlArg.text}(請改用全大寫具名常數,或直接寫字面 SQL)`;
          } else if (ts.isConditionalExpression(sqlArg)) {
            bad = "三元運算子的分支不是字面 / 常數:" + exprText(sqlArg, sf).slice(0, 80);
          } else if (ts.isElementAccessExpression(sqlArg)) {
            bad = "查表的物件不是安全常數:" + exprText(sqlArg, sf).slice(0, 80);
          } else {
            bad = "無法證明安全的 SQL 參數:" + exprText(sqlArg, sf).slice(0, 80);
          }
          r.unsafeSql.push({ line: line(node), detail: bad });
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
    // api/*.js 的 PostgREST 呼叫都經檔內的 query(path) / queryWithFallback(...) 包裝:數呼叫次數(扣掉定義)
    const calls = (src.match(/\bquery(?:WithFallback)?\s*\(/g) || []).length - (src.match(/function\s+query(?:WithFallback)?\s*\(/g) || []).length;
    const fetchRest = calls;
    const sbEnv = (src.match(/SUPABASE_/g) || []).length;
    if (rest || fetchRest || sbEnv) out.push({ file: `api/${name}`, restV1: rest, fetchRestCalls: fetchRest, supabaseEnvRefs: sbEnv });
  }
  return out;
}

if (args.includes("--self-test")) {
  // 檢查器自己的測試:每段程式碼預期的問題數
  const samples = [
    [0, "const r = await db.query(`SELECT * FROM t WHERE id = $1`, [id]);"],
    [0, "const COLS = 'a, b'; await db.many(`SELECT ${COLS} FROM t`);"],
    [0, "const set = patchSet(p, ['a'], 2); await db.one(`UPDATE t SET ${set.sql} WHERE id = $1`, [id, ...set.values]);"],
    [0, "await db.many(`SELECT * FROM ${sqlIdent(tbl, ALLOWED)} LIMIT 1`);"],
    [0, "const o = orderBy(q.sort, MAP, 'new'); await db.many(`SELECT * FROM t ORDER BY ${o}`);"],
    [1, "await db.query(`SELECT * FROM t WHERE name = '${name}'`);"],
    [1, "await db.query('SELECT * FROM t WHERE id = ' + id);"],
    [1, "const where = 'x = ' + req.query.x; await db.many(`SELECT * FROM t WHERE ${where}`);"],
    [1, "let sql = 'SELECT 1'; await t.query(sql);"],
    [1, "const set = { sql: req.body.x }; await db.one(`UPDATE t SET ${set.sql}`);"],
    // 三元運算子 / 查表 / 函式呼叫 / 屬性存取(整合時補強)
    [0, "const A = 'SELECT 1'; const B = 'SELECT 2'; await db.many(ok ? A : B);"],
    [0, "const C = 'x'; await db.many(ok ? `SELECT ${C} FROM a` : `SELECT ${C} FROM b`);"],
    [0, "await db.many(ok ? `SELECT 1` : 'SELECT 2');"],
    [1, "await db.many(ok ? `SELECT 1` : sql);"],
    [1, "await db.many(ok ? `SELECT ${x}` : 'SELECT 2');"],
    [0, "const SQLS = { a: 'SELECT 1', b: `SELECT 2` }; await db.many(SQLS[req.query.k]);"],
    [1, "const sqls = { a: 'SELECT 1', b: req.body.sql }; await db.many(sqls[k]);"],
    [1, "const SQLS = { a: 'SELECT 1', b: req.body.sql }; await db.many(SQLS[k]);"],
    [1, "await db.many(req.body[k]);"],
    [1, "await db.many(`SELECT * FROM t ORDER BY ${MAP[req.query.s]}`.replace('x', y));"],
    [0, "const MAP = { a: 'x ASC', b: 'y DESC' } as const; await db.many(`SELECT * FROM t ORDER BY ${MAP[k]}`);"],
    [1, "await db.many(`SELECT * FROM t ORDER BY ${req.query.MAP}`);"],
    [1, "await db.many(`SELECT * FROM t WHERE ${req.body.WHERE}`);"],
    [1, "await db.many(buildSql(req));"],
    [1, "await db.many(q.sql);"],
    [1, "let WHERE = 'a = 1'; WHERE += req.q; await db.many(`SELECT * FROM t WHERE ${WHERE}`);"],
    [1, "const WHERE = `a = ${req.q}`; await db.many(`SELECT * FROM t WHERE ${WHERE}`);"],
    [0, "await db.tx(async (q) => { await q.query(`DELETE FROM t WHERE id = $1`, [id]); });"],
    [1, "await db.tx(async (q) => { await q.query(`DELETE FROM t WHERE id = ${id}`); });"],
    [1, "await db.one();"],
  ];
  let bad = 0;
  for (const [want, code] of samples) {
    const got = scanFile("self-test.ts", code).unsafeSql.length;
    if (got !== want) { bad++; console.log(`✗ 預期 ${want} 個問題,實際 ${got}:${code}`); }
  }
  console.log(bad ? `self-test 失敗 ${bad} 項` : `self-test 通過(${samples.length} 項)`);
  process.exit(bad ? 1 : 0);
}

const apiDir = join(ROOT, "api");
const apiJs = existsSync(apiDir) ? readdirSync(apiDir).filter((n) => n.endsWith(".js")).map((n) => join(apiDir, n)) : [];
const files = [...walk(join(ROOT, "backend")).filter((p) => !p.includes(`${join("backend", "db")}/`) && !p.includes("/__contract__/")), ...apiJs];
const results = files.map((f) => scanFile(f));

if (args.includes("--prepare")) {
  await prepareAll(files);
  process.exit(process.exitCode ?? 0);
}

/**
 * --prepare:靜態還原每個 db 呼叫的 SQL 文字(字面、檔內全大寫常數、三元的兩個分支),逐條 PREPARE。
 * 含白名單工具插值(sqlIdent / orderBy / patchSet …)或 import 進來的常數 → 無法靜態還原,列為「略過」並計數。
 */
async function prepareAll(fileList) {
  const url = process.env.CHECK_DB_PREPARE_URL;
  if (!url) { console.error("--prepare 需要環境變數 CHECK_DB_PREPARE_URL"); process.exit(2); }
  const pg = require("pg");
  const client = new pg.Client({ connectionString: url, options: "-c TimeZone=UTC" });
  await client.connect();
  const stats = { prepared: 0, typeUnknown: 0, notPreparable: 0, skipped: 0, problems: 0 };
  const skippedWhy = new Map();
  const problems = [];
  let seq = 0;
  for (const path of fileList) {
    const src = readFileSync(path, "utf8");
    const sf = ts.createSourceFile(path, src, ts.ScriptTarget.ES2022, true, /\.c?js$/.test(path) ? ts.ScriptKind.JS : ts.ScriptKind.TS);
    collectDecls(sf);
    const rel = relative(ROOT, path);
    const line = (n) => sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1;
    /** 還原成 SQL 文字的所有可能(三元 → 多個);無法還原 → { skip: 理由 } */
    const resolve = (node, depth = 0) => {
      if (depth > 8) return { skip: "巢狀太深" };
      if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return { texts: [node.text] };
      if (ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isNonNullExpression(node) || ts.isSatisfiesExpression?.(node)) return resolve(node.expression, depth + 1);
      if (ts.isConditionalExpression(node)) {
        const a = resolve(node.whenTrue, depth + 1), b = resolve(node.whenFalse, depth + 1);
        if (a.skip || b.skip) return { skip: a.skip ?? b.skip };
        return { texts: [...a.texts, ...b.texts] };
      }
      if (ts.isIdentifier(node)) {
        const inits = DECLS.get(node.text);
        if (!inits || inits.length !== 1 || !inits[0]) return { skip: "import 進來或非 const 的常數" };
        return resolve(inits[0], depth + 1);
      }
      // 檔內 const 物件常數:OBJ.key → 該屬性;OBJ[key] → 每個屬性值都試(set.sql 之類的 patchSet 結果 → 略過)
      if (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) {
        const base = node.expression;
        const inits = ts.isIdentifier(base) ? DECLS.get(base.text) : null;
        let obj = inits && inits.length === 1 ? inits[0] : null;
        while (obj && (ts.isAsExpression(obj) || ts.isSatisfiesExpression?.(obj) || ts.isParenthesizedExpression(obj))) obj = obj.expression;
        if (!obj || !ts.isObjectLiteralExpression(obj)) return { skip: "查表 / 屬性插值(不是檔內 const 物件常數)" };
        const props = obj.properties.filter((pp) => ts.isPropertyAssignment(pp));
        const pick = ts.isPropertyAccessExpression(node) ? props.filter((pp) => pp.name.getText(sf).replace(/["']/g, "") === node.name.text) : props;
        if (!pick.length) return { skip: "查表的鍵找不到" };
        const rs = pick.map((pp) => resolve(pp.initializer, depth + 1));
        const bad = rs.find((x) => x.skip); if (bad) return bad;
        return { texts: rs.flatMap((x) => x.texts) };
      }
      if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken) {
        const a = resolve(node.left, depth + 1), b = resolve(node.right, depth + 1);
        if (a.skip || b.skip) return { skip: a.skip ?? b.skip };
        return { texts: a.texts.flatMap((x) => b.texts.map((y) => x + y)) };
      }
      if (ts.isTemplateExpression(node)) {
        let acc = [node.head.text];
        for (const span of node.templateSpans) {
          const e = span.expression;
          if (ts.isCallExpression(e)) return { skip: "白名單工具插值(sqlIdent / orderBy / patchSet …)" };
          const r = resolve(e, depth + 1);
          if (r.skip) return r;
          acc = acc.flatMap((x) => r.texts.map((y) => x + y + span.literal.text));
          if (acc.length > 16) return { skip: "組合太多" };
        }
        return { texts: acc };
      }
      return { skip: "無法靜態還原的 SQL 參數" };
    };
    const visit = async (node) => {
      if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
        const pa = node.expression;
        if (DB_METHODS.has(pa.name.text) && ts.isIdentifier(pa.expression) && (DB_RECEIVER.test(pa.expression.text) || TX_PARAMS.has(pa.expression.text)) && node.arguments[0]) {
          const r = resolve(node.arguments[0]);
          if (r.skip) { stats.skipped++; skippedWhy.set(r.skip, (skippedWhy.get(r.skip) ?? 0) + 1); }
          else {
            for (const sql of r.texts) {
              const head = sql.trim().replace(/^\(+/, "").split(/\s+/)[0].toUpperCase();
              if (!["SELECT", "INSERT", "UPDATE", "DELETE", "WITH", "VALUES", "MERGE", "TABLE"].includes(head)) { stats.notPreparable++; continue; }
              const name = `chk_${++seq}`;
              try {
                await client.query("BEGIN");
                await client.query(`PREPARE ${name} AS ${sql}`);
                stats.prepared++;
              } catch (e) {
                if (e.code === "42P18") stats.typeUnknown++; // 參數型別無法推斷(不是 schema 問題)
                else { stats.problems++; problems.push(`${rel}:${line(node)}  ${e.code} ${e.message}`); }
              } finally { await client.query("ROLLBACK"); }
            }
          }
        }
      }
      for (const ch of node.getChildren(sf)) await visit(ch);
    };
    await visit(sf);
  }
  await client.end();
  console.log("== schema 靜態檢查(PREPARE)==");
  console.log(`PREPARE 成功 ${stats.prepared}、參數型別無法推斷 ${stats.typeUnknown}(42P18,非 schema 問題)、非 DML 語句 ${stats.notPreparable}、無法靜態還原而略過 ${stats.skipped}、問題 ${stats.problems}`);
  for (const [k, v] of skippedWhy) console.log(`  略過:${k} ×${v}`);
  for (const p of problems) console.log(`✗ ${p}`);
  if (stats.problems) process.exitCode = 1;
}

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
    for (const a of api) console.log(`${pad(a.file, 20)} rest/v1 字樣 ${a.restV1}、query() 呼叫 ${a.fetchRestCalls}、SUPABASE_* ${a.supabaseEnvRefs}`);
  }
  console.log("\n== SQL 安全檢查(db.* 第一個參數不得拼接變數) ==");
  if (!total.unsafe) console.log("通過:0 個問題");
  for (const r of rows) for (const u of r.unsafeSql) console.log(`✗ ${r.file}:${u.line}  ${u.detail}`);
}

if (total.unsafe) process.exit(1);
if (strict && (total.chains || api.some((a) => a.fetchRestCalls))) process.exit(1);
