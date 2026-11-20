/**
 * 切換日工具共用:列出資料庫裡「可能存放網址」的欄位(text / varchar / char / json / jsonb / 以及這些型別的陣列)。
 * 只看 BASE TABLE(不含 view)、不含 generated 欄位;表名 / 欄名必須是小寫英數底線(sqlIdent 的規則),否則列為 skipped。
 */
import { db, sqlIdent, orderBy, likePattern } from "../../db/index.js";

export type ColumnKind = "text" | "json" | "jsonb" | "text_array";

export interface TextColumn {
  table: string;
  column: string;
  kind: ColumnKind;
  /** 原始型別(報表用) */
  type: string;
}

/** 依類別寫回時的轉型(字面常數;orderBy 白名單工具取值) */
const CAST_SQL: Readonly<Record<ColumnKind, string>> = Object.freeze({
  text: "$1::text",
  json: "$1::json",
  jsonb: "$1::jsonb",
  text_array: "$1::text[]",
});

export async function listTextColumns(schema = "public"): Promise<{ columns: TextColumn[]; skipped: string[] }> {
  const rows = await db.many<{ table_name: string; column_name: string; data_type: string; udt_name: string }>(
    `SELECT c.table_name, c.column_name, c.data_type, c.udt_name
       FROM information_schema.columns c
       JOIN information_schema.tables t ON t.table_schema = c.table_schema AND t.table_name = c.table_name
      WHERE c.table_schema = $1
        AND t.table_type = 'BASE TABLE'
        AND c.is_generated = 'NEVER'
        AND (c.data_type IN ('text', 'character varying', 'character', 'json', 'jsonb')
             OR (c.data_type = 'ARRAY' AND c.udt_name IN ('_text', '_varchar', '_bpchar')))
      ORDER BY c.table_name, c.ordinal_position`,
    [schema],
  );
  const columns: TextColumn[] = [];
  const skipped: string[] = [];
  for (const r of rows) {
    const kind: ColumnKind = r.data_type === "json" ? "json" : r.data_type === "jsonb" ? "jsonb" : r.data_type === "ARRAY" ? "text_array" : "text";
    if (!/^[a-z_][a-z0-9_]*$/.test(r.table_name) || !/^[a-z_][a-z0-9_]*$/.test(r.column_name)) {
      skipped.push(`${r.table_name}.${r.column_name}(名稱含大寫或特殊字元,工具不處理;請人工檢查)`);
      continue;
    }
    columns.push({ table: r.table_name, column: r.column_name, kind, type: r.data_type === "ARRAY" ? r.udt_name : r.data_type });
  }
  return { columns, skipped };
}

type Q = Pick<typeof db, "many" | "query">;

/** 某欄文字內容含 needle(不分大小寫)的列:ctid + 文字值 */
export async function rowsContaining(tx: Q, col: TextColumn, needle: string, allTables: string[], allCols: string[]): Promise<Array<{ ctid: string; v: string }>> {
  const t = sqlIdent(col.table, allTables), c = sqlIdent(col.column, allCols);
  return tx.many<{ ctid: string; v: string }>(
    `SELECT ctid::text AS ctid, ${c}::text AS v FROM ${t} WHERE ${c}::text ILIKE $1`,
    [likePattern(needle)],
  );
}

export async function countContaining(tx: Q, col: TextColumn, needle: string, allTables: string[], allCols: string[]): Promise<number> {
  const rows = await rowsContaining(tx, col, needle, allTables, allCols);
  return rows.length;
}

/** 依 ctid 寫回一欄(同一交易內:先查後寫、每欄各查一次,ctid 是當下的值) */
export async function updateByCtid(tx: Q, col: TextColumn, ctid: string, value: string, allTables: string[], allCols: string[]): Promise<void> {
  const t = sqlIdent(col.table, allTables), c = sqlIdent(col.column, allCols);
  const cast = orderBy(col.kind, CAST_SQL, "text");
  await tx.query(`UPDATE ${t} SET ${c} = ${cast} WHERE ctid = $2::tid`, [value, ctid]);
}

/** 全部欄位的文字值(缺漏報表用;只取含 needle 的列) */
export async function* iterateColumnValues(tx: Q, cols: TextColumn[], needle: string): AsyncGenerator<{ col: TextColumn; v: string }> {
  const tables = [...new Set(cols.map((c) => c.table))];
  const names = [...new Set(cols.map((c) => c.column))];
  for (const col of cols) {
    for (const r of await rowsContaining(tx, col, needle, tables, names)) yield { col, v: r.v };
  }
}
