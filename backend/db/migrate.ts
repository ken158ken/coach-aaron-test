/**
 * @fileoverview schema migration 工具(plans/66 §A.6.5;取代「人工貼 Supabase SQL Editor」)
 *
 *   node --import tsx backend/db/migrate.ts <指令> [選項]        # 開發 / 對照環境
 *   node backend/dist/db/migrate.js <指令> [選項]               # 部署映像內(docker run --rm … 新映像)
 *
 * 指令:
 *   status       列出每個 migration 檔與是否已套用(預設)
 *   up           依編號套用還沒套用的檔(每檔一個交易;重跑 = 什麼都不做)
 *   baseline     把 0000_baseline 登記為「已套用」但**不執行**(切換日:資料由 pg_dump 匯入、結構已在)。
 *                先比對資料庫結構指紋 = baseline 檔內記錄的指紋,不同就拒絕(--force 才略過)
 *   verify       已套用的檔 checksum 與磁碟上的一致、沒有缺號;只有 baseline 時另比結構指紋
 *   fingerprint  印出目前 public schema 的結構指紋(產生 baseline 時用)
 *
 * 選項:
 *   --dir <目錄>         migration 目錄(預設:repo 的 database/migrations-pg,依本檔位置推得;或環境變數 MIGRATIONS_DIR)
 *   --dry-run            up:只列出會套用哪些
 *   --allow-role <角色>  允許以 aaron_migrate 以外的角色執行(只給拋棄式對照環境;正式一律 aaron_migrate)
 *   --force              baseline:結構指紋不同也登記(會印出差異摘要;正式不要用)
 *
 * 連線:環境變數 MIGRATE_DATABASE_URL(優先)或 DATABASE_URL。正式 = ~/.config/aaron-coach/migrate.env(aaron_migrate;
 * 登入即 SET ROLE aaron_owner → 建的物件歸 aaron_owner,aaron_app 經 default privileges 自動拿到 CRUD)。
 *
 * 規則(docs/schema-migration.md):
 *   - 檔名 `NNNN_小寫名稱.sql`,編號四位數、只增不減;**已套用的檔不可再改**(checksum 變了 → verify / up 中止)。
 *   - 每檔在一個交易裡執行;檔案第一行寫 `-- migrate:no-transaction` 才不包交易(例:CREATE INDEX CONCURRENTLY)。
 *   - 必須對「正在跑的舊版程式」向後相容(藍綠換版時新舊版同時在線):先加欄位、後刪欄位。
 *   - 紀錄表在獨立 schema `aaron_migrations`(不在 public:網站角色 aaron_app 碰不到,對照測試 / 搬移驗證只看 public)。
 *   - `pg_advisory_lock` 防兩個 migrate 同時跑(藍綠換版 / 人工同時執行)。
 *
 * 結束碼:0 成功;1 執行失敗;2 用法錯誤;3 狀態不一致(checksum 變了、缺號、結構指紋不符、角色不對)。
 *
 * 注意:這支會執行 migration 檔的 SQL 原文(DDL,不是網站查詢),所以**不走** db 模組、也不在 check:db 的掃描範圍內。
 *
 * @module db/migrate
 */
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";

const FILE_RE = /^(\d{4})_([a-z0-9][a-z0-9_-]*)\.sql$/;
const META_SCHEMA = "aaron_migrations";
const LOCK_KEY = 7_061_726_201; // 任意固定值(advisory lock 的鍵)
const REQUIRED_ROLE = "aaron_migrate";
const OWNER_ROLE = "aaron_owner";

export interface MigrationFile {
  version: string;
  name: string;
  file: string;
  sql: string;
  checksum: string;
  noTransaction: boolean;
  /** baseline 檔裡記錄的結構指紋(`-- structure-fingerprint: <hex>`) */
  fingerprint?: string;
}

export interface AppliedRow {
  version: string;
  name: string;
  checksum: string;
  kind: "applied" | "baseline";
  applied_at: string;
}

export class MigrateError extends Error {
  constructor(message: string, readonly exitCode = 1) {
    super(message);
  }
}

/** migration 目錄:--dir > MIGRATIONS_DIR > 依本檔位置推(backend/db/ 與 backend/dist/db/ 兩種深度都試) */
export function defaultDir(): string {
  if (process.env.MIGRATIONS_DIR) return resolve(process.env.MIGRATIONS_DIR);
  const here = dirname(fileURLToPath(import.meta.url));
  for (const up of ["../..", "../../.."]) {
    const d = resolve(here, up, "database", "migrations-pg");
    if (existsSync(d)) return d;
  }
  return resolve(here, "../..", "database", "migrations-pg");
}

export function readMigrations(dir: string): MigrationFile[] {
  if (!existsSync(dir)) throw new MigrateError(`migration 目錄不存在:${dir}`, 2);
  const out: MigrationFile[] = [];
  const seen = new Map<string, string>();
  for (const f of readdirSync(dir).sort()) {
    if (!f.endsWith(".sql")) continue;
    const m = FILE_RE.exec(f);
    if (!m) throw new MigrateError(`檔名不合規則(要 NNNN_小寫名稱.sql):${f}`, 2);
    if (seen.has(m[1])) throw new MigrateError(`編號重複:${seen.get(m[1])} 與 ${f}`, 2);
    seen.set(m[1], f);
    const buf = readFileSync(join(dir, f));
    const sql = buf.toString("utf8");
    if (/^\\/m.test(sql)) throw new MigrateError(`${f} 含 psql 指令列(以 \\ 開頭的行);migration 檔只能是純 SQL`, 2);
    const fp = /^-- structure-fingerprint: ([0-9a-f]{64})$/m.exec(sql)?.[1];
    out.push({
      version: m[1], name: m[2], file: f, sql,
      checksum: createHash("sha256").update(buf).digest("hex"),
      noTransaction: /^-- migrate:no-transaction\s*$/m.test(sql.split("\n", 1)[0]),
      fingerprint: fp,
    });
  }
  if (!out.length) throw new MigrateError(`${dir} 沒有任何 migration 檔`, 2);
  if (out[0].version !== "0000") throw new MigrateError(`第一個檔必須是 0000_baseline.sql(目前是 ${out[0].file})`, 2);
  return out;
}

/**
 * public schema 的結構指紋:欄位 / 型別 / 預設值 / NOT NULL、約束、索引、trigger、函式、view、序列參數、註解。
 * 不含擁有者 / 權限 / 統計 / 資料。排序一律 COLLATE "C"(與資料庫 collation 無關)。
 */
export const FINGERPRINT_SQL = `
WITH ns AS (SELECT oid FROM pg_namespace WHERE nspname = 'public'),
items AS (
  SELECT 'col' AS k, c.relname || '.' || a.attname AS n,
         concat_ws('|', c.relkind::text, format_type(a.atttypid, a.atttypmod), a.attnotnull, pg_get_expr(d.adbin, d.adrelid),
                   a.attidentity, a.attgenerated, a.attnum) AS v
    FROM pg_class c JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
    LEFT JOIN pg_attrdef d ON d.adrelid = c.oid AND d.adnum = a.attnum
   WHERE c.relnamespace = (SELECT oid FROM ns) AND c.relkind IN ('r','p','v','m','f')
  UNION ALL
  SELECT 'con', cl.relname || '.' || co.conname, pg_get_constraintdef(co.oid)
    FROM pg_constraint co JOIN pg_class cl ON cl.oid = co.conrelid
   WHERE co.connamespace = (SELECT oid FROM ns) AND co.contype <> 'n'
  UNION ALL
  SELECT 'idx', i.relname, pg_get_indexdef(i.oid)
    FROM pg_index x JOIN pg_class i ON i.oid = x.indexrelid
   WHERE i.relnamespace = (SELECT oid FROM ns)
  UNION ALL
  SELECT 'trg', cl.relname || '.' || t.tgname, pg_get_triggerdef(t.oid) || '|' || t.tgenabled::text
    FROM pg_trigger t JOIN pg_class cl ON cl.oid = t.tgrelid
   WHERE cl.relnamespace = (SELECT oid FROM ns) AND NOT t.tgisinternal
  UNION ALL
  SELECT 'fn', p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')', pg_get_functiondef(p.oid)
    FROM pg_proc p WHERE p.pronamespace = (SELECT oid FROM ns) AND p.prokind IN ('f','p')
  UNION ALL
  SELECT 'view', c.relname, pg_get_viewdef(c.oid, true)
    FROM pg_class c WHERE c.relnamespace = (SELECT oid FROM ns) AND c.relkind IN ('v','m')
  UNION ALL
  SELECT 'seq', c.relname, concat_ws('|', format_type(s.seqtypid, NULL), s.seqstart, s.seqincrement, s.seqmax, s.seqmin, s.seqcache, s.seqcycle)
    FROM pg_sequence s JOIN pg_class c ON c.oid = s.seqrelid WHERE c.relnamespace = (SELECT oid FROM ns)
  UNION ALL
  SELECT 'rls', c.relname, c.relrowsecurity::text || c.relforcerowsecurity::text
    FROM pg_class c WHERE c.relnamespace = (SELECT oid FROM ns) AND c.relkind IN ('r','p')
  UNION ALL
  SELECT 'cmt', coalesce(c.relname, '') || '.' || coalesce(a.attname, ''), ds.description
    FROM pg_description ds JOIN pg_class c ON ds.classoid = 'pg_class'::regclass AND c.oid = ds.objoid
    LEFT JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum = ds.objsubid AND ds.objsubid > 0
   WHERE c.relnamespace = (SELECT oid FROM ns)
)
SELECT k, n, v FROM items ORDER BY k COLLATE "C", n COLLATE "C", v COLLATE "C"`;

export async function fingerprint(c: pg.ClientBase): Promise<{ hash: string; items: string[] }> {
  const { rows } = await c.query<{ k: string; n: string; v: string | null }>(FINGERPRINT_SQL);
  const items = rows.map((r) => `${r.k}\t${r.n}\t${r.v ?? ""}`);
  return { hash: createHash("sha256").update(items.join("\n")).digest("hex"), items };
}

async function ensureMeta(c: pg.ClientBase): Promise<void> {
  await c.query(`CREATE SCHEMA IF NOT EXISTS ${META_SCHEMA}`);
  await c.query(`CREATE TABLE IF NOT EXISTS ${META_SCHEMA}.schema_migrations (
    version     text PRIMARY KEY CHECK (version ~ '^[0-9]{4}$'),
    name        text NOT NULL,
    checksum    text NOT NULL,
    kind        text NOT NULL CHECK (kind IN ('applied', 'baseline')),
    applied_at  timestamptz NOT NULL DEFAULT now(),
    applied_by  text NOT NULL DEFAULT session_user,
    duration_ms integer
  )`);
  // 網站角色只讀得到版本(深度健康檢查 utils/health.ts 顯示目前 schema 版本);沒有寫入權
  await c.query(`DO $$BEGIN
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'aaron_app') THEN
      GRANT USAGE ON SCHEMA ${META_SCHEMA} TO aaron_app;
      GRANT SELECT ON ${META_SCHEMA}.schema_migrations TO aaron_app;
    END IF;
  END$$`);
}

async function readApplied(c: pg.ClientBase): Promise<AppliedRow[]> {
  const { rows: ex } = await c.query(`SELECT to_regclass('${META_SCHEMA}.schema_migrations') IS NOT NULL AS e`);
  if (!ex[0].e) return [];
  const { rows } = await c.query<AppliedRow>(
    `SELECT version, name, checksum, kind, to_char(applied_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS applied_at
       FROM ${META_SCHEMA}.schema_migrations ORDER BY version`);
  return rows;
}

async function publicObjectCount(c: pg.ClientBase): Promise<number> {
  const { rows } = await c.query(`SELECT count(*)::int AS n FROM pg_class WHERE relnamespace = 'public'::regnamespace AND relkind IN ('r','p','v','m','S')`);
  return rows[0].n;
}

/** 檢查:已套用的檔都還在且 checksum 相同;已套用的版本是磁碟檔案的前綴(不允許跳號 / 插隊) */
export function checkConsistency(files: MigrationFile[], applied: AppliedRow[]): string[] {
  const problems: string[] = [];
  const byVer = new Map(files.map((f) => [f.version, f]));
  for (const a of applied) {
    const f = byVer.get(a.version);
    if (!f) problems.push(`已套用的 ${a.version}_${a.name} 在磁碟上不見了`);
    else if (f.checksum !== a.checksum) problems.push(`${f.file} 已套用後被修改(checksum 不同);已套用的檔不可改,請新增下一號`);
  }
  const appliedSet = new Set(applied.map((a) => a.version));
  const maxApplied = applied.length ? applied[applied.length - 1].version : null;
  for (const f of files) {
    if (maxApplied && f.version < maxApplied && !appliedSet.has(f.version)) problems.push(`${f.file} 編號比已套用的 ${maxApplied} 小卻沒套用(插隊);請改成下一號`);
  }
  return problems;
}

interface Opts { dir: string; dryRun: boolean; allowRole?: string; force: boolean; log: (s: string) => void }

async function checkRole(c: pg.ClientBase, opts: Opts): Promise<void> {
  const { rows } = await c.query<{ s: string; u: string }>(`SELECT session_user AS s, current_user AS u`);
  const { s, u } = rows[0];
  if (s === REQUIRED_ROLE) {
    if (u !== OWNER_ROLE) throw new MigrateError(`以 ${REQUIRED_ROLE} 登入但 current_user = ${u}(應為 ${OWNER_ROLE};aaron-db.sh bootstrap 會設 ALTER ROLE ${REQUIRED_ROLE} SET role)`, 3);
    return;
  }
  if (opts.allowRole && opts.allowRole === s) {
    opts.log(`⚠ 以 ${s} 執行(--allow-role;只限拋棄式環境)`);
    return;
  }
  throw new MigrateError(`只能以 ${REQUIRED_ROLE} 執行(目前 session_user = ${s});連線字串用 ~/.config/aaron-coach/migrate.env`, 3);
}

export async function run(cmd: string, client: pg.ClientBase, opts: Opts): Promise<number> {
  const { log } = opts;
  if (cmd === "fingerprint") {
    const fp = await fingerprint(client);
    log(`structure-fingerprint: ${fp.hash}(${fp.items.length} 項)`);
    return 0;
  }
  const files = readMigrations(opts.dir);
  if (cmd === "status") {
    const applied = await readApplied(client);
    const map = new Map(applied.map((a) => [a.version, a]));
    for (const f of files) {
      const a = map.get(f.version);
      log(`${a ? (a.kind === "baseline" ? "B" : "✓") : "·"} ${f.file}${a ? `  ${a.applied_at}${a.checksum !== f.checksum ? "  ⚠ checksum 不同" : ""}` : ""}`);
    }
    const problems = checkConsistency(files, applied);
    problems.forEach((p) => log(`✗ ${p}`));
    log(`已套用 ${applied.length} / ${files.length}${applied.length ? "" : "(資料庫還沒有紀錄表)"}`);
    return problems.length ? 3 : 0;
  }
  if (!["up", "baseline", "verify"].includes(cmd)) throw new MigrateError(`未知指令:${cmd}`, 2);
  await checkRole(client, opts);
  await client.query(`SELECT pg_advisory_lock(${LOCK_KEY})`);
  try {
    let applied = await readApplied(client);
    const problems = checkConsistency(files, applied);
    if (problems.length) { problems.forEach((p) => log(`✗ ${p}`)); throw new MigrateError("migration 紀錄與磁碟不一致,中止", 3); }
    const base = files[0];

    if (cmd === "verify") {
      if (!applied.length) throw new MigrateError("還沒有任何紀錄(先 up 或 baseline)", 3);
      if (applied.length === 1 && base.fingerprint) {
        const fp = await fingerprint(client);
        if (fp.hash !== base.fingerprint) throw new MigrateError(`結構指紋與 baseline 不同(目前 ${fp.hash.slice(0, 12)}…,baseline ${base.fingerprint.slice(0, 12)}…)`, 3);
        log("✓ 結構指紋 = baseline");
      }
      const pending = files.filter((f) => !applied.some((a) => a.version === f.version));
      log(`✓ 已套用 ${applied.length} 個、checksum 全部相符;待套用 ${pending.length} 個${pending.length ? `(${pending.map((f) => f.file).join(", ")})` : ""}`);
      return 0;
    }

    if (cmd === "baseline") {
      if (applied.some((a) => a.version === base.version)) { log(`= ${base.file} 已登記(${applied[0].kind}),不動`); return 0; }
      if (!base.fingerprint) throw new MigrateError(`${base.file} 沒有 structure-fingerprint 註解行,無法驗證`, 2);
      const fp = await fingerprint(client);
      if (fp.hash !== base.fingerprint) {
        log(`✗ 結構指紋不同:資料庫 ${fp.hash.slice(0, 12)}… vs baseline ${base.fingerprint.slice(0, 12)}…(${fp.items.length} 項)`);
        if (!opts.force) throw new MigrateError("資料庫結構與 baseline 不一致,拒絕登記(匯入的結構不是目標結構?)", 3);
        log("⚠ --force:仍然登記");
      } else log(`✓ 結構指紋 = baseline(${fp.items.length} 項)`);
      if (opts.dryRun) { log(`(dry-run)會登記 ${base.file} 為 baseline`); return 0; }
      await ensureMeta(client);
      await client.query(`INSERT INTO ${META_SCHEMA}.schema_migrations (version, name, checksum, kind, duration_ms) VALUES ($1, $2, $3, 'baseline', 0)`,
        [base.version, base.name, base.checksum]);
      log(`✓ 已登記 ${base.file} 為 baseline(未執行;結構來自匯入)`);
      applied = await readApplied(client);
      return 0;
    }

    // up
    if (!applied.length && (await publicObjectCount(client)) > 0) {
      throw new MigrateError("public 已有物件但沒有 migration 紀錄 → 這是匯入的資料庫,請先 `baseline` 再 `up`", 3);
    }
    const pending = files.filter((f) => !applied.some((a) => a.version === f.version));
    if (!pending.length) { log(`= 已是最新(${applied.length} 個已套用)`); return 0; }
    if (opts.dryRun) { pending.forEach((f) => log(`(dry-run)會套用 ${f.file}${f.noTransaction ? "(不包交易)" : ""}`)); return 0; }
    await ensureMeta(client);
    for (const f of pending) {
      const t0 = Date.now();
      try {
        if (!f.noTransaction) await client.query("BEGIN");
        await client.query(f.sql);
        await client.query(`INSERT INTO ${META_SCHEMA}.schema_migrations (version, name, checksum, kind, duration_ms) VALUES ($1, $2, $3, 'applied', $4)`,
          [f.version, f.name, f.checksum, Date.now() - t0]);
        if (!f.noTransaction) await client.query("COMMIT");
      } catch (e) {
        if (!f.noTransaction) await client.query("ROLLBACK").catch(() => {});
        throw new MigrateError(`✗ ${f.file} 失敗(已回滾,沒有登記):${(e as Error).message}`);
      } finally {
        // 檔內的 SET(例:pg_dump 產生的 baseline 會 set_config('search_path', '', false))不可影響下一個檔;
        // RESET ALL 回到「登入時」的值(含 ALTER ROLE aaron_migrate SET role = aaron_owner)
        await client.query("RESET ALL").catch(() => {});
      }
      log(`✓ 套用 ${f.file}(${Date.now() - t0} ms)`);
    }
    return 0;
  } finally {
    await client.query(`SELECT pg_advisory_unlock(${LOCK_KEY})`).catch(() => {});
  }
}

function parseArgs(argv: string[]): { cmd: string; opts: Opts } {
  const opts: Opts = { dir: "", dryRun: false, force: false, log: (s) => console.log(s) };
  let cmd = "status";
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--dir") opts.dir = argv[++i];
    else if (a === "--dry-run") opts.dryRun = true;
    else if (a === "--force") opts.force = true;
    else if (a === "--allow-role") opts.allowRole = argv[++i];
    else if (a.startsWith("--")) throw new MigrateError(`未知選項:${a}`, 2);
    else cmd = a;
  }
  opts.dir = opts.dir ? resolve(opts.dir) : defaultDir();
  return { cmd, opts };
}

async function main(): Promise<void> {
  let code = 0;
  try {
    const { cmd, opts } = parseArgs(process.argv.slice(2));
    if (cmd === "help") { console.log(readFileSync(fileURLToPath(import.meta.url), "utf8").split("\n").slice(1, 26).join("\n")); return; }
    const url = process.env.MIGRATE_DATABASE_URL || process.env.DATABASE_URL;
    if (!url) throw new MigrateError("缺少 MIGRATE_DATABASE_URL / DATABASE_URL", 2);
    const client = new pg.Client({ connectionString: url, application_name: "aaron-migrate" });
    await client.connect();
    try {
      opts.log(`migration 目錄:${opts.dir}`);
      code = await run(cmd, client, opts);
    } finally {
      await client.end();
    }
  } catch (e) {
    const err = e as MigrateError;
    // 連線字串絕不印出(pg 的錯誤訊息不含密碼;保險起見再遮一次)
    console.error(String(err.message).replace(/postgres(ql)?:\/\/[^\s]+/g, "postgres://***"));
    code = err.exitCode ?? 1;
  }
  process.exitCode = code;
}

const invokedDirectly = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) void main();
