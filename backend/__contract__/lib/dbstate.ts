/** 兩邊資料庫的還原 / 指紋 / 傾印(superuser 連線,只在對照環境) */
import pg from "pg";
import { devEnv } from "./devenv.js";

export class DbSide {
  readonly pool: pg.Pool;
  baseline: Record<string, string> = {};
  constructor(readonly name: "oracle" | "cand", url: string) {
    // 傾印走 json(PG 序列化),與型別解析無關
    this.pool = new pg.Pool({ connectionString: url, max: 2, options: "-c TimeZone=UTC" });
  }
  async reset(): Promise<void> {
    await this.pool.query("SELECT _dev.reset()");
  }
  async fingerprint(): Promise<Record<string, string>> {
    const { rows } = await this.pool.query("SELECT _dev.fingerprint() AS f");
    return rows[0].f;
  }
  async dump(table: string): Promise<unknown[]> {
    const { rows } = await this.pool.query("SELECT _dev.dump_table($1)::text AS j", [table]);
    return JSON.parse(rows[0].j);
  }
  async uuidsInFixtures(): Promise<Set<string>> {
    // 固定資料裡出現過的所有 uuid(正規化時保留原值)
    const { rows } = await this.pool.query(`
      SELECT DISTINCT lower(m[1]) AS u FROM (
        SELECT regexp_matches(_dev.dump_table(c.relname)::text, '([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})', 'g') AS m
          FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND c.relkind = 'r') s`);
    return new Set(rows.map((r) => r.u as string));
  }
  async end(): Promise<void> {
    await this.pool.end();
  }
}

export function sides(): { oracle: DbSide; cand: DbSide } {
  const env = devEnv();
  return { oracle: new DbSide("oracle", env.SUPER_ORACLE_URL), cand: new DbSide("cand", env.SUPER_CAND_URL) };
}
