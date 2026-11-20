/**
 * @fileoverview 型別解析:讓 `pg` 直接取回的值,與「supabase-js 對 PostgREST 回應做 JSON.parse」得到的 JS 值**完全相同**。
 *
 * 背景:舊程式讀到的每個值,都是 PostgREST 用 PG 的 `json_agg(...)` 序列化、再被 supabase-js `JSON.parse` 的結果。
 * `pg` 驅動預設不是這樣(int8/numeric 回字串、timestamp/date 變 JS Date…),所以這裡逐型別改成 JSON 的表現。
 * 每一項都由 `backend/db/__tests__/types.test.ts` 對真 PG 18 驗證(同一個值走 `to_json()` + JSON.parse
 * 與走這裡的解析,`assert.deepStrictEqual` 必須相等)。
 *
 * | 型別                     | PostgREST(JSON)                       | pg 預設                 | 這裡的決定                                    |
 * |--------------------------|----------------------------------------|-------------------------|-----------------------------------------------|
 * | int2 / int4              | number                                 | number                  | 不變                                          |
 * | int8 / bigserial         | number(> 2^53 失準,與 JSON.parse 同) | string                  | Number(text)                                  |
 * | numeric / decimal        | number(1990.00 → 1990)               | string "1990.00"        | Number(text);NaN/±Infinity 見下              |
 * | float4 / float8          | number                                 | number                  | 不變(NaN/Infinity 見下)                     |
 * | timestamptz              | "2026-11-21T03:04:05.123456+00:00"     | Date(丟微秒)          | 字串:text 輸出轉成 JSON 輸出格式             |
 * | timestamp(無時區)       | "2026-11-21T03:04:05.123456"           | Date(當本地時間解!)  | 字串:空白換成 T                              |
 * | date                     | "2026-11-21"                           | Date(本地午夜)        | 字串原樣                                      |
 * | time / timetz            | "03:04:05" / "03:04:05+08"(實測:PG 的 timetz JSON 不補 :00) | string | 原樣                     |
 * | interval                 | "1 day 02:00:00"(IntervalStyle)      | 物件                    | 字串原樣                                      |
 * | json / jsonb             | 內嵌 JSON                              | JSON.parse              | 不變                                          |
 * | 陣列(int8[]、numeric[]、timestamptz[]…) | JSON 陣列(元素同上規則) | 元素字串 / Date         | 元素套用同一規則                              |
 * | uuid / text / varchar / bool | string / boolean                   | 相同                    | 不變                                          |
 *
 * 特殊值:PG 的 `to_json('NaN'::numeric)` 輸出 `NaN`(非法 JSON,PostgREST 會整個回應壞掉),float 的
 * NaN/Infinity 輸出成字串 "NaN"/"Infinity";時間的 infinity 輸出 "infinity"。本站 schema 沒有任何地方會存這些值,
 * 這裡:numeric NaN → NaN(number)、float 保持 pg 預設(number NaN/Infinity)、時間 infinity → "infinity" 字串。
 * 這些屬於「不可能出現、不追求一致」的邊界,已寫在 docs/SQL-改寫規範.md §2。
 *
 * 前提:連線的 session TimeZone 必須是 UTC(pool.ts 以 `-c TimeZone=UTC` 強制),否則 timestamptz 的 text 輸出
 * 會帶其他時區位移,與雲端(TimeZone=UTC)不同。
 *
 * @module db/types
 */
import pg from "pg";

const { types } = pg;
type Parser = (value: string) => unknown;

/** 與 PG 的 OID 一致(pg_type.oid,內建型別固定不變) */
export const OID = {
  bool: 16, int8: 20, int2: 21, int4: 23, text: 25, oid: 26, json: 114,
  float4: 700, float8: 701, varchar: 1043, date: 1082, time: 1083, timestamp: 1114,
  timestamptz: 1184, interval: 1186, timetz: 1266, numeric: 1700, uuid: 2950, jsonb: 3802,
  // 陣列
  _bool: 1000, _int2: 1005, _int4: 1007, _text: 1009, _varchar: 1015, _int8: 1016,
  _float4: 1021, _float8: 1022, _timestamp: 1115, _date: 1182, _time: 1183,
  _timestamptz: 1185, _interval: 1187, _numeric: 1231, _timetz: 1270, _uuid: 2951,
  _json: 199, _jsonb: 3807,
} as const;

/** int8 / numeric → number(與 JSON.parse 對同一段數字文字的結果相同) */
export const parseNumber: Parser = (v) => Number(v);

/** "2026-11-21 03:04:05.123456+00" → "2026-11-21T03:04:05.123456+00:00"(PG to_json 的格式) */
export const parseTimestamptz: Parser = (v) => {
  if (v === "infinity" || v === "-infinity") return v;
  // PG text 輸出:YYYY-MM-DD HH:MI:SS[.ffffff]±HH[:MI[:SS]][ BC]
  const m = /^(\d{4,}-\d\d-\d\d) (\d\d:\d\d:\d\d(?:\.\d+)?)([+-]\d\d)(?::(\d\d))?(?::(\d\d))?( BC)?$/.exec(v);
  if (!m) return v; // 不認得的格式原樣回傳(不猜)
  const [, d, t, hh, mi, ss, bc] = m;
  if (bc) return v; // 西元前:本站不可能出現,不轉換
  return `${d}T${t}${hh}:${mi ?? "00"}${ss ? `:${ss}` : ""}`;
};

/** "2026-11-21 03:04:05.123456" → "2026-11-21T03:04:05.123456" */
export const parseTimestamp: Parser = (v) => {
  if (v === "infinity" || v === "-infinity" || v.endsWith(" BC")) return v;
  return v.replace(" ", "T");
};

const identity: Parser = (v) => v;

/** PG 陣列文字 → JS 陣列,元素用 elem 解析(null 元素保持 null) */
function arrayOf(elem: Parser): Parser {
  const parseArray = types.getTypeParser(OID._text as unknown as Parameters<typeof types.getTypeParser>[0]) as (v: string) => unknown;
  const mapDeep = (x: unknown): unknown =>
    Array.isArray(x) ? x.map(mapDeep) : x === null ? null : elem(x as string);
  return (v) => mapDeep(parseArray(v));
}

const OVERRIDES: Record<number, Parser> = {
  [OID.int8]: parseNumber,
  [OID.numeric]: parseNumber,
  [OID.timestamptz]: parseTimestamptz,
  [OID.timestamp]: parseTimestamp,
  [OID.date]: identity,
  [OID.timetz]: identity,
  [OID.interval]: identity,
  [OID._int8]: arrayOf(parseNumber),
  [OID._numeric]: arrayOf(parseNumber),
  [OID._timestamptz]: arrayOf(parseTimestamptz),
  [OID._timestamp]: arrayOf(parseTimestamp),
  [OID._date]: arrayOf(identity),
  [OID._timetz]: arrayOf(identity),
  [OID._interval]: arrayOf(identity),
};

/**
 * 給 `new pg.Pool({ types })` 用的型別表。**不改** pg 的全域 `pg.types`(避免影響同行程其他程式)。
 */
export const jsonCompatibleTypes = {
  getTypeParser(oid: number, format?: "text" | "binary"): Parser {
    if (format === "binary") return types.getTypeParser(oid as never, "binary") as Parser;
    return OVERRIDES[oid] ?? (types.getTypeParser(oid as never, "text") as Parser);
  },
};
