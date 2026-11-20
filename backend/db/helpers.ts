/**
 * @fileoverview 與 SQL 本身無關的小工具(**不是**查詢建構器)。
 *
 * 只有「值不能走參數」的地方才需要它們:識別字(表名、欄位名、排序欄)與 LIKE 萬用字元。
 * 一律**白名單**:傳進來的名稱必須在呼叫端寫死的允許清單裡,否則丟錯——使用者輸入永遠到不了 SQL 文字。
 * scripts/check-db-calls.mjs 允許 SQL 樣板裡插入這些函式的回傳值(其他插值一律判定不安全)。
 *
 * @module db/helpers
 */
import { DbError } from "./errors.js";

const IDENT = /^[a-z_][a-z0-9_]*$/;

/** 雙引號包住的識別字;name 必須在 allowed 內(且只含小寫英數底線) */
export function sqlIdent(name: string, allowed: readonly string[]): string {
  if (!allowed.includes(name) || !IDENT.test(name)) {
    throw new DbError("usage", "USAGE", `sqlIdent: 「${name}」不在允許清單`);
  }
  return `"${name}"`;
}

/** 多個識別字 → `"a", "b"`(例如動態欄位清單);每個都要在 allowed 內 */
export function sqlIdentList(names: readonly string[], allowed: readonly string[]): string {
  if (names.length === 0) throw new DbError("usage", "USAGE", "sqlIdentList: 空清單");
  return names.map((n) => sqlIdent(n, allowed)).join(", ");
}

/**
 * 動態排序:`ORDER BY ${orderBy(req.query.sort, { newest: "created_at DESC", title: "course_title ASC" }, "newest")}`
 * key 不在 map 裡就用 fallback;map 的值由呼叫端寫死(字面),所以安全。
 * 提醒:為了排序穩定,值裡請帶上主鍵當最後一個排序鍵(見規範 §3.6)。
 */
export function orderBy(key: unknown, map: Readonly<Record<string, string>>, fallback: string): string {
  const k = typeof key === "string" && Object.prototype.hasOwnProperty.call(map, key) ? key : fallback;
  const v = map[k];
  if (v === undefined) throw new DbError("usage", "USAGE", `orderBy: fallback「${fallback}」不在 map`);
  return v;
}

/** LIKE / ILIKE 樣式:跳脫使用者輸入裡的 % _ \,再依 mode 加上 %(配合 SQL 寫 `ILIKE $1`) */
export function likePattern(term: string, mode: "contains" | "prefix" | "suffix" | "exact" = "contains"): string {
  const esc = term.replace(/[\\%_]/g, (c) => `\\${c}`);
  switch (mode) {
    case "prefix": return `${esc}%`;
    case "suffix": return `%${esc}`;
    case "exact": return esc;
    default: return `%${esc}%`;
  }
}

/**
 * supabase-js `.range(from, to)`(含頭含尾)→ `LIMIT $n OFFSET $m` 的兩個數字。
 * `const { limit, offset } = rangeToLimit(from, to)` → SQL 寫 `LIMIT $3 OFFSET $4`,參數 [..., limit, offset]
 */
export function rangeToLimit(from: number, to: number): { limit: number; offset: number } {
  if (!Number.isInteger(from) || !Number.isInteger(to) || from < 0) {
    throw new DbError("usage", "USAGE", `rangeToLimit: 不合法的範圍 ${from}..${to}`);
  }
  return { limit: Math.max(0, to - from + 1), offset: from };
}
