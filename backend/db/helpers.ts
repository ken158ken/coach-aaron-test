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
 *
 * 不合法的輸入**對齊 PostgREST 14 實測**(__contract__/tools/postgrest-range-edge-cases.mts):
 *   from / to 是 NaN、from < 0、to < from(例如 ?limit=abc、?page=0)→ PostgREST 回 0 列(count 照算)
 *   → 這裡回 { limit: 0, offset: 0 }(不丟錯,呼叫端拿到空清單,與舊行為相同)。
 *   from 是小數 → PostgREST 忽略 offset(= 0);筆數取整數部分。
 *   offset 超過總筆數 → PostgREST 416 → 舊程式 500;新程式回空清單(刻意差異 KD-03)。
 */
export function rangeToLimit(from: number, to: number): { limit: number; offset: number } {
  if (!Number.isFinite(from) || !Number.isFinite(to) || from < 0 || to < from) return { limit: 0, offset: 0 };
  return { limit: Math.max(0, Math.trunc(to - from + 1)), offset: Number.isInteger(from) ? from : 0 };
}

/**
 * 部分更新的 SET 清單(取代 `supabase.from(t).update(updateData)`,updateData 只放「有給的欄位」):
 *
 *   const set = patchSet(updateData, ["type", "icon", "label"], 2);   // 欄位白名單寫死在呼叫處;$1 留給 WHERE
 *   if (!set) … // 沒有任何欄位 = 舊程式的空 PATCH:PostgREST 不更新、回 0 列(見規範 §6.2)
 *   const row = await db.one(`UPDATE marquee_items SET ${set.sql} WHERE id = $1 RETURNING *`, [id, ...set.values]);
 *
 * - 值是 undefined 的鍵**略過**(與 supabase-js JSON.stringify 丟掉 undefined 相同);null 會寫入 NULL。
 * - 鍵不在 allowed → 丟錯(程式寫錯,不是使用者輸入)。欄位名一律雙引號、依 allowed 的順序輸出(穩定)。
 * - jsonb 欄位的值請先包 db.json();其餘型別交給 PG 的文字輸入轉換(與 PostgREST 的 json_populate_record 等價)。
 */
export function patchSet(
  patch: Readonly<Record<string, unknown>>,
  allowed: readonly string[],
  firstParam: number,
): { sql: string; values: unknown[] } | null {
  for (const k of Object.keys(patch)) {
    if (!allowed.includes(k)) throw new DbError("usage", "USAGE", `patchSet: 欄位「${k}」不在允許清單`);
  }
  const cols = allowed.filter((k) => Object.prototype.hasOwnProperty.call(patch, k) && patch[k] !== undefined);
  if (cols.length === 0) return null;
  return {
    sql: cols.map((c, i) => `${sqlIdent(c, allowed)} = $${firstParam + i}`).join(", "),
    values: cols.map((c) => patch[c]),
  };
}
