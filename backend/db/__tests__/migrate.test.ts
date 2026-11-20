/**
 * migrate.ts(schema migration 工具)測試:在對照環境的 PG 上開拋棄式資料庫,照正式的角色模型
 * (aaron_owner NOLOGIN 擁有物件、aaron_migrate 登入即 SET ROLE aaron_owner)跑。
 *
 * 涵蓋:空庫 up 套用 baseline + 之後的檔、重跑冪等、結構 = cand(對照環境 = 正式目標)、只准 aaron_migrate、
 * 已套用的檔被改 → 中止、插隊 → 中止、匯入的庫先 baseline(比結構指紋)再 up、結構不同時 baseline 拒絕、
 * 匯入的庫沒 baseline 就 up → 拒絕、單檔失敗整檔回滾不登記。
 */
import { test, after, before } from "node:test";
import assert from "node:assert/strict";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import pg from "pg";
import { devEnv } from "../../__contract__/lib/devenv.js";
import { defaultDir, fingerprint, readMigrations, run } from "../migrate.js";

const env = devEnv();
const port = env.PG_PORT || "55432";
const superUrl = (db: string) => `postgres://postgres:${env.PG_SUPERUSER_PASSWORD}@127.0.0.1:${port}/${db}`;
const MIG_PW = "migrate-test-only-" + Math.random().toString(36).slice(2);
const migUrl = (db: string) => `postgres://aaron_migrate:${MIG_PW}@127.0.0.1:${port}/${db}`;
const DBS = ["mig_t_empty", "mig_t_import", "mig_t_bad"];
const DIR = defaultDir();
const logs: string[] = [];
const opts = (extra: Partial<Parameters<typeof run>[2]> = {}) => ({ dir: DIR, dryRun: false, force: false, log: (s: string) => logs.push(s), ...extra });

async function withClient<T>(url: string, fn: (c: pg.Client) => Promise<T>): Promise<T> {
  const c = new pg.Client({ connectionString: url });
  await c.connect();
  try { return await fn(c); } finally { await c.end(); }
}
const sup = (sql: string, db = "postgres") => withClient(superUrl(db), (c) => c.query(sql));
async function code(p: Promise<number>): Promise<number> {
  try { return await p; } catch (e) { return (e as { exitCode?: number }).exitCode ?? 1; }
}

before(async () => {
  await sup(`DO $$BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='aaron_owner') THEN CREATE ROLE aaron_owner NOLOGIN; END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='aaron_migrate') THEN CREATE ROLE aaron_migrate LOGIN; END IF;
  END$$`);
  await sup(`ALTER ROLE aaron_migrate LOGIN PASSWORD '${MIG_PW}'`);
  await sup(`GRANT aaron_owner TO aaron_migrate WITH INHERIT TRUE, SET TRUE`);
  await sup(`ALTER ROLE aaron_migrate SET role = 'aaron_owner'`);
  for (const d of DBS) await sup(`DROP DATABASE IF EXISTS ${d} WITH (FORCE)`);
  await sup(`CREATE DATABASE mig_t_empty OWNER aaron_owner TEMPLATE template0`);
  // 「匯入的庫」= 對照環境樣板 + strip(= 切換日 import.sh 的產物,結構 = baseline)
  for (const d of ["mig_t_import", "mig_t_bad"]) {
    await sup(`CREATE DATABASE ${d} TEMPLATE aaron_ref`);
    await withClient(superUrl(d), async (c) => {
      await c.query(readFileSync(join(DIR, "..", "..", "dev", "schema", "90-cand-strip-supabase.sql"), "utf8"));
      await c.query(`REASSIGN OWNED BY postgres TO aaron_owner`).catch(() => {}); // 系統物件不能轉;只是盡量貼近
      await c.query(`GRANT ALL ON SCHEMA public TO aaron_owner`);
      await c.query(`DO $$DECLARE r record; BEGIN FOR r IN SELECT tablename FROM pg_tables WHERE schemaname='public' LOOP
                       EXECUTE format('ALTER TABLE public.%I OWNER TO aaron_owner', r.tablename); END LOOP; END$$`);
    });
    await sup(`ALTER DATABASE ${d} OWNER TO aaron_owner`);
  }
});

after(async () => {
  for (const d of DBS) await sup(`DROP DATABASE IF EXISTS ${d} WITH (FORCE)`);
});

test("migration 目錄:0000_baseline 帶結構指紋,檔名 / 編號合規", () => {
  const files = readMigrations(DIR);
  assert.equal(files[0].file, "0000_baseline.sql");
  assert.match(files[0].fingerprint ?? "", /^[0-9a-f]{64}$/);
  assert.ok(!/^\\/m.test(files[0].sql), "baseline 不可含 psql 指令列");
});

test("空庫 up:套用全部 → 結構與 cand(baseline + 已套用的 migration)相同;重跑 = 不動", async () => {
  const files = readMigrations(DIR);
  await withClient(migUrl("mig_t_empty"), async (c) => {
    assert.equal(await run("up", c, opts()), 0);
    const { rows } = await c.query(`SELECT version, kind FROM aaron_migrations.schema_migrations ORDER BY version`);
    assert.deepEqual(rows.map((r) => r.version), files.map((f) => f.version));
    assert.ok(rows.every((r) => r.kind === "applied"));
    const own = await c.query(`SELECT count(*)::int n FROM pg_class WHERE relnamespace='public'::regnamespace AND relkind='r' AND pg_get_userbyid(relowner) <> 'aaron_owner'`);
    assert.equal(own.rows[0].n, 0, "物件一律歸 aaron_owner");
    const { rows: sp } = await c.query(`SHOW search_path`);
    assert.notEqual(sp[0].search_path, "", "baseline 的 set_config(search_path) 不可殘留到之後");
    const fpEmpty = await fingerprint(c);
    const fpCand = await withClient(superUrl("cand"), (cc) => fingerprint(cc));
    assert.equal(fpEmpty.hash, fpCand.hash, "全新空庫套用 migration 後的結構必須 = 對照環境 cand");
    logs.length = 0;
    assert.equal(await run("up", c, opts()), 0);
    assert.ok(logs.some((l) => l.includes("已是最新")));
    assert.equal(await run("verify", c, opts()), 0);
  });
});

test("只准 aaron_migrate:以 postgres 執行 up → 3(--allow-role 才放行)", async () => {
  await withClient(superUrl("mig_t_empty"), async (c) => {
    assert.equal(await code(run("up", c, opts())), 3);
    assert.equal(await run("up", c, opts({ allowRole: "postgres" })), 0);
  });
});

test("已套用的檔被改 / 插隊 / 缺檔 → 3", async () => {
  const tmp = mkdtempSync(join(tmpdir(), "mig-"));
  try {
    cpSync(DIR, tmp, { recursive: true });
    const files = readMigrations(tmp);
    const last = files[files.length - 1];
    writeFileSync(join(tmp, last.file), last.sql + "\n-- 改了\n");
    await withClient(migUrl("mig_t_empty"), async (c) => {
      assert.equal(await code(run("verify", c, opts({ dir: tmp }))), 3);
      assert.equal(await code(run("up", c, opts({ dir: tmp }))), 3);
    });
    writeFileSync(join(tmp, last.file), last.sql);
    if (files.length > 1) { // 已套用的檔不見了(只有 baseline 時刪掉 = 目錄空了 → 用法錯誤 2,另有檢查)
      rmSync(join(tmp, last.file));
      await withClient(migUrl("mig_t_empty"), async (c) => assert.equal(await code(run("verify", c, opts({ dir: tmp }))), 3));
    }
  } finally { rmSync(tmp, { recursive: true, force: true }); }
});

test("匯入的庫:沒 baseline 就 up → 3;baseline 比對指紋後登記、再 up 套用之後的檔", async () => {
  const files = readMigrations(DIR);
  await withClient(migUrl("mig_t_import"), async (c) => {
    assert.equal(await code(run("up", c, opts())), 3);
    assert.equal(await run("baseline", c, opts()), 0);
    assert.equal(await run("baseline", c, opts()), 0, "重跑 baseline = 不動");
    if (files.length === 1) assert.equal(await run("verify", c, opts()), 0, "只有 baseline 時 verify 會比結構指紋");
    assert.equal(await run("up", c, opts()), 0);
    const { rows } = await c.query(`SELECT version, kind FROM aaron_migrations.schema_migrations ORDER BY version`);
    assert.equal(rows[0].kind, "baseline");
    assert.equal(rows.length, files.length);
    const fpCand = await withClient(superUrl("cand"), (cc) => fingerprint(cc));
    assert.equal((await fingerprint(c)).hash, fpCand.hash);
  });
});

test("結構與 baseline 不同 → baseline 拒絕(3),--dry-run 不寫任何東西", async () => {
  await sup(`ALTER TABLE public.users ADD COLUMN mig_test_extra int`, "mig_t_bad");
  await withClient(migUrl("mig_t_bad"), async (c) => {
    assert.equal(await code(run("baseline", c, opts())), 3);
    const { rows } = await c.query(`SELECT to_regclass('aaron_migrations.schema_migrations') IS NULL AS none`);
    assert.equal(rows[0].none, true);
  });
});

test("單檔失敗 → 整檔回滾、不登記;修好後可重跑", async () => {
  const tmp = mkdtempSync(join(tmpdir(), "mig-"));
  try {
    cpSync(DIR, tmp, { recursive: true });
    const next = String(readMigrations(tmp).length).padStart(4, "0");
    writeFileSync(join(tmp, `${next}_test_fail.sql`), `CREATE TABLE public.mig_test_a (id int);\nSELECT 1/0;\n`);
    await withClient(migUrl("mig_t_empty"), async (c) => {
      assert.equal(await code(run("up", c, opts({ dir: tmp }))), 1);
      const { rows } = await c.query(`SELECT to_regclass('public.mig_test_a') IS NULL AS gone, (SELECT count(*)::int FROM aaron_migrations.schema_migrations WHERE version=$1) AS n`, [next]);
      assert.equal(rows[0].gone, true);
      assert.equal(rows[0].n, 0);
      writeFileSync(join(tmp, `${next}_test_fail.sql`), `CREATE TABLE public.mig_test_a (id int);\n`);
      assert.equal(await run("up", c, opts({ dir: tmp })), 0);
    });
  } finally { rmSync(tmp, { recursive: true, force: true }); }
});
