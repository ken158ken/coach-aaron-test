/**
 * @fileoverview 資料庫模組(純 PostgreSQL;取代 config/supabase.ts 的 supabaseAdmin 查詢)
 *
 * 刻意很薄:只有連線池 + 5 個查詢函式 + 交易。**不是查詢建構器**,SQL 一律以字面寫在呼叫處
 * (或同檔的全大寫具名常數),值一律走 `$1, $2…` 參數。寫法規範見 docs/SQL-改寫規範.md。
 *
 *   const { rows } = await db.query(`SELECT id, title FROM courses WHERE published = $1 ORDER BY created_at`, [true]);
 *   const list  = await db.many<Course>(`SELECT … WHERE status = $1`, ["published"]);   // T[]
 *   const row   = await db.one<User>(`SELECT … WHERE user_id = $1`, [id]);              // 0 列或多列 → throw DbError
 *   const maybe = await db.maybeOne<User>(`SELECT … WHERE email = $1`, [email]);        // 0 列 → null;多列 → throw
 *   const n     = await db.count(`SELECT count(*) FROM users WHERE deleted_at IS NULL`); // number
 *   await db.tx(async (t) => { await t.query(…); await t.query(…); });                  // BEGIN / COMMIT / ROLLBACK
 *
 * 型別解析(int8/numeric → number、時間 → PostgREST 同格式字串…)見 ./types.ts;錯誤型別見 ./errors.ts。
 *
 * 環境變數:
 *   DATABASE_URL            必要(postgres://aaron_app:…@aaron-db:5432/aaron)
 *   DB_POOL_MAX             預設 10
 *   DB_STATEMENT_TIMEOUT_MS 預設 15000(plans/66 §A.3 #20)
 *
 * @module db
 */
import pg from "pg";
import { jsonCompatibleTypes } from "./types.js";
import { DbError, toDbError } from "./errors.js";

export * from "./errors.js";
export * from "./helpers.js";

export type Row = Record<string, unknown>;
export type Params = readonly unknown[];

export interface QueryResult<T> {
  rows: T[];
  /** INSERT / UPDATE / DELETE 影響的列數(SELECT = 回傳列數) */
  rowCount: number;
}

/** db 與交易物件 t 共用的介面 */
export interface Queryable {
  query<T = Row>(sql: string, params?: Params): Promise<QueryResult<T>>;
  many<T = Row>(sql: string, params?: Params): Promise<T[]>;
  one<T = Row>(sql: string, params?: Params): Promise<T>;
  maybeOne<T = Row>(sql: string, params?: Params): Promise<T | null>;
  /** 跑一個只回一列一欄(count(*) 之類)的查詢,回 number */
  count(sql: string, params?: Params): Promise<number>;
}

/** jsonb / json 參數:`db.json(value)` → 以 JSON.stringify 送出(配合 SQL 寫 `$1::jsonb`) */
class JsonParam {
  constructor(readonly value: unknown) {}
  toPostgres(): string {
    return JSON.stringify(this.value);
  }
}

function isPlainObject(v: unknown): boolean {
  if (v === null || typeof v !== "object") return false;
  const proto = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
}

/**
 * 參數檢查 / 正規化:
 *   undefined           → 丟錯(supabase-js 會把它送成字串 "undefined",屬既有潛在 bug;這裡直接擋)
 *   Date                → toISOString()(不依賴容器時區;timestamp 無時區欄會存 UTC 牆上時間,與舊行為同)
 *   一般物件 / 物件陣列 → 丟錯,必須包 db.json()(避免 pg 把 JS 陣列轉成 PG 陣列文字塞進 jsonb)
 *   原始值陣列          → 原樣(給 `= ANY($1::int[])` 用)
 */
function normalizeParams(sql: string, params: Params): unknown[] {
  return params.map((v, i) => {
    if (v === undefined) {
      throw new DbError("usage", "USAGE", `db: 參數 $${i + 1} 是 undefined(請明確傳 null)\nSQL: ${sql.slice(0, 200)}`);
    }
    if (v instanceof Date) return v.toISOString();
    if (v instanceof JsonParam || Buffer.isBuffer(v)) return v;
    if (isPlainObject(v)) {
      throw new DbError("usage", "USAGE", `db: 參數 $${i + 1} 是物件;jsonb 請用 db.json(值) 並在 SQL 寫 $${i + 1}::jsonb`);
    }
    if (Array.isArray(v) && v.some((x) => x !== null && typeof x === "object" && !(x instanceof Date))) {
      throw new DbError("usage", "USAGE", `db: 參數 $${i + 1} 是物件陣列;jsonb 請用 db.json(值)`);
    }
    if (Array.isArray(v)) return v.map((x) => (x instanceof Date ? x.toISOString() : x));
    return v;
  });
}

type RawClient = Pick<pg.PoolClient, "query">;

function makeQueryable(getClient: () => RawClient | Promise<RawClient>): Queryable {
  async function query<T>(sql: string, params: Params = []): Promise<QueryResult<T>> {
    const values = normalizeParams(sql, params);
    try {
      const client = await getClient();
      const r = await client.query(sql, values);
      return { rows: r.rows as T[], rowCount: r.rowCount ?? r.rows.length };
    } catch (e) {
      throw toDbError(e);
    }
  }
  return {
    query,
    async many<T>(sql: string, params?: Params) {
      return (await query<T>(sql, params)).rows;
    },
    async one<T>(sql: string, params?: Params) {
      const { rows } = await query<T>(sql, params);
      if (rows.length === 0) throw new DbError("no_rows", "NO_ROWS", "db.one: 查詢沒有回傳任何列");
      if (rows.length > 1) throw new DbError("too_many_rows", "TOO_MANY_ROWS", `db.one: 查詢回傳 ${rows.length} 列(預期 1 列)`);
      return rows[0];
    },
    async maybeOne<T>(sql: string, params?: Params) {
      const { rows } = await query<T>(sql, params);
      if (rows.length > 1) throw new DbError("too_many_rows", "TOO_MANY_ROWS", `db.maybeOne: 查詢回傳 ${rows.length} 列(預期 0 或 1 列)`);
      return rows[0] ?? null;
    },
    async count(sql: string, params?: Params) {
      const { rows } = await query<Row>(sql, params);
      if (rows.length !== 1) throw new DbError("usage", "USAGE", `db.count: 預期 1 列,實際 ${rows.length} 列`);
      const v = Object.values(rows[0])[0];
      return typeof v === "number" ? v : Number(v);
    },
  };
}

let pool: pg.Pool | null = null;

/** 取得(必要時建立)連線池。第一次查詢時才建立,所以只 import 不會要求 DATABASE_URL。 */
export function getPool(): pg.Pool {
  if (pool) return pool;
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) throw new DbError("usage", "USAGE", "缺少環境變數 DATABASE_URL");
  const statementTimeout = Number(process.env.DB_STATEMENT_TIMEOUT_MS || 15000);
  pool = new pg.Pool({
    connectionString,
    max: Number(process.env.DB_POOL_MAX || 10),
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 5_000,
    application_name: process.env.DB_APPLICATION_NAME || "aaron-web",
    types: jsonCompatibleTypes,
    // session 設定:TimeZone=UTC 是型別解析的前提(types.ts),不可拿掉
    options: `-c TimeZone=UTC -c statement_timeout=${statementTimeout} -c idle_in_transaction_session_timeout=30000`,
  });
  // 閒置連線被伺服器踢掉時 pg 會在 pool 上發 error;不處理會讓整個行程掛掉
  pool.on("error", (err) => {
    console.error("[db] 閒置連線錯誤(已自動丟棄該連線):", err.message);
  });
  return pool;
}

const base = makeQueryable(() => getPool());

export const db = {
  ...base,

  /**
   * 交易:fn 拿到的 t 有同樣的 query/many/one/maybeOne/count;fn 正常結束 → COMMIT,throw → ROLLBACK 並重丟。
   * 交易內**只能用 t**,用 db.* 會跑在另一條連線、不在交易裡。
   */
  async tx<T>(fn: (t: Queryable) => Promise<T>): Promise<T> {
    let client: pg.PoolClient;
    try {
      client = await getPool().connect();
    } catch (e) {
      throw toDbError(e);
    }
    const t = makeQueryable(() => client);
    let broken = false;
    try {
      await t.query("BEGIN");
      const out = await fn(t);
      await t.query("COMMIT");
      return out;
    } catch (e) {
      try {
        await client.query("ROLLBACK");
      } catch {
        broken = true; // 連線已壞 → release(true) 丟棄,不放回池
      }
      throw e; // t.* 丟的已是 DbError;fn 自己丟的錯(例如業務檢查)原樣往外
    } finally {
      client.release(broken);
    }
  },

  /** jsonb 參數包裝:`db.query("UPDATE t SET meta = $1::jsonb …", [db.json(obj)])` */
  json(value: unknown): JsonParam {
    return new JsonParam(value);
  },

  /** 關閉連線池(行程結束 / 測試收尾) */
  async close(): Promise<void> {
    if (pool) {
      const p = pool;
      pool = null;
      await p.end();
    }
  },
};

export type Db = typeof db;
export default db;
