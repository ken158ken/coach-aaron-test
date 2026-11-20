/**
 * @fileoverview 統一的資料庫錯誤型別。
 *
 * 舊程式:supabase-js **永不 throw**,回 `{ data, error }`;`error = { code, message, details, hint }`,
 *         `code` 是 SQLSTATE(PG 錯誤)或 `PGRSTxxx`(PostgREST 自己的錯誤,例如 single() 0/多列 = PGRST116)。
 * 新程式:`db.*` 一律 **throw `DbError`**;呼叫端用 try/catch(或讓路由外層的 try/catch 接)。
 *         `DbError.code`:PG 錯誤 = SQLSTATE(與舊 `error.code` 完全相同的字串,`23505` 等判斷照抄即可);
 *         `db.one()` 0 列 = `NO_ROWS`、多列 = `TOO_MANY_ROWS`(取代 PGRST116;本站沒有程式判斷 PGRST116)。
 *         `message` / `detail` / `hint` 與 PG 原文相同(PostgREST 也是原樣轉傳),所以 log 內容不變。
 *
 * 對照表(docs/SQL-改寫規範.md §4 有完整寫法):
 *   | 舊                                         | 新                                        |
 *   |--------------------------------------------|-------------------------------------------|
 *   | `error.code === "23505"`                   | `isUniqueViolation(e)`(或 e.code === "23505") |
 *   | `PGRST116`(single 0 列)                  | `db.maybeOne()` 回 null,或 `isNoRows(e)` |
 *   | `42703` / `PGRST204`(缺欄位)             | `isUndefinedColumn(e)`(utils/selectWithFallback 已同時認兩種) |
 *   | `42P01` / `PGRST205`(缺表)               | `isUndefinedTable(e)`                     |
 *   | `if (error \|\| !data) → 404`(壞輸入也 404)| `badInputAsNull(db.maybeOne(...))`        |
 *
 * @module db/errors
 */

export type DbErrorKind =
  | "pg" //            PG 回的錯誤(有 SQLSTATE)
  | "no_rows" //       one():0 列
  | "too_many_rows" // one() / maybeOne():多於 1 列
  | "connection" //    連不上 / 連線中斷
  | "timeout" //       statement_timeout(57014)或取連線逾時
  | "usage"; //        呼叫端用錯(例如參數是 undefined)

export class DbError extends Error {
  readonly kind: DbErrorKind;
  /** SQLSTATE(PG 錯誤)或 NO_ROWS / TOO_MANY_ROWS / CONNECTION / TIMEOUT / USAGE */
  readonly code: string;
  readonly detail: string | null;
  readonly hint: string | null;
  readonly constraint: string | null;
  readonly table: string | null;
  readonly column: string | null;

  constructor(
    kind: DbErrorKind,
    code: string,
    message: string,
    extra: { detail?: string | null; hint?: string | null; constraint?: string | null; table?: string | null; column?: string | null; cause?: unknown } = {},
  ) {
    super(message, extra.cause !== undefined ? { cause: extra.cause } : undefined);
    this.name = "DbError";
    this.kind = kind;
    this.code = code;
    this.detail = extra.detail ?? null;
    this.hint = extra.hint ?? null;
    this.constraint = extra.constraint ?? null;
    this.table = extra.table ?? null;
    this.column = extra.column ?? null;
  }

  /** 舊 supabase-js `error.details` 的名字(有些 log 用 details) */
  get details(): string | null {
    return this.detail;
  }
}

/** 把 pg 驅動丟出的錯誤轉成 DbError(已經是 DbError 就原樣) */
export function toDbError(err: unknown): DbError {
  if (err instanceof DbError) return err;
  const e = err as { code?: string; message?: string; detail?: string; hint?: string; constraint?: string; table?: string; column?: string };
  const msg = e?.message ?? String(err);
  if (e && typeof e.code === "string" && /^[0-9A-Z]{5}$/.test(e.code)) {
    const kind: DbErrorKind = e.code === "57014" ? "timeout" : e.code.startsWith("08") ? "connection" : "pg";
    return new DbError(kind, e.code, msg, { detail: e.detail, hint: e.hint, constraint: e.constraint, table: e.table, column: e.column, cause: err });
  }
  if (/timeout exceeded when trying to connect|Connection terminated due to connection timeout/i.test(msg)) {
    return new DbError("timeout", "TIMEOUT", msg, { cause: err });
  }
  if (e?.code && /^E(CONNREFUSED|CONNRESET|NOTFOUND|PIPE|TIMEDOUT)$/.test(e.code) || /Connection terminated|connect ECONN/i.test(msg)) {
    return new DbError("connection", "CONNECTION", msg, { cause: err });
  }
  return new DbError("pg", "UNKNOWN", msg, { cause: err });
}

export const isDbError = (e: unknown): e is DbError => e instanceof DbError;
export const isNoRows = (e: unknown): boolean => e instanceof DbError && e.kind === "no_rows";
export const isTooManyRows = (e: unknown): boolean => e instanceof DbError && e.kind === "too_many_rows";
/** 23505 unique_violation(舊程式 `error.code === "23505"`) */
export const isUniqueViolation = (e: unknown): boolean => (e as { code?: string })?.code === "23505";
/** 23503 foreign_key_violation */
export const isForeignKeyViolation = (e: unknown): boolean => (e as { code?: string })?.code === "23503";
/** 42703 undefined_column */
export const isUndefinedColumn = (e: unknown): boolean => (e as { code?: string })?.code === "42703";
/** 42P01 undefined_table */
export const isUndefinedTable = (e: unknown): boolean => (e as { code?: string })?.code === "42P01";

/**
 * 「輸入值格式不對」類錯誤:舊程式 `if (error || !data) → 404/400` 會把它們當「查不到」處理
 * (例如 `/conversations/not-a-uuid` → PG 22P02 → 舊程式回 404)。新程式要保持同樣的回應時用這個判斷。
 *   22P02 invalid_text_representation(uuid / int 格式錯)、22007 invalid_datetime_format、
 *   22008 datetime_field_overflow、22003 numeric_value_out_of_range
 */
export const isBadInput = (e: unknown): boolean =>
  ["22P02", "22007", "22008", "22003"].includes((e as { code?: string })?.code ?? "");

/**
 * `const row = await badInputAsNull(db.maybeOne(SQL, [id]))`:壞輸入當作「查不到」(回 null),
 * 其他錯誤照常 throw。只用在「舊程式是 `if (error || !data)` 一起處理」的地方。
 */
export async function badInputAsNull<T>(p: Promise<T | null>): Promise<T | null> {
  try {
    return await p;
  } catch (e) {
    if (isBadInput(e)) return null;
    throw e;
  }
}
