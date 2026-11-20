/**
 * @fileoverview 壞輸入的狀態碼(刻意差異 KD-20,既有問題 P-22)
 *
 * 舊程式:路由的 catch 一律 500 —— 連「id 不是數字 / uuid 格式錯」「找不到要更新的那一列」「slug 重複」「空的 PATCH」
 * 這類**用戶端**造成的錯誤也回 500(log 噪音、前端分不出是不是伺服器壞了)。
 * 新程式:catch 裡用 `res.status(dbErrorStatus(err))`,只把下面這幾類改成 4xx,其餘(連線 / 逾時 / 程式錯誤 / 外部 API)照舊 500;
 * 回應本體(`{ error: 原訊息 }`)不變,只換狀態碼。
 *
 *   400  壞輸入:22P02(int / uuid 格式)、22007 / 22008(時間格式)、22003(數值超出範圍)、2201W / 2201X(LIMIT / OFFSET 負數)、23502(NOT NULL)、
 *        23514(CHECK)、23503(參照的資料不存在)、21000(同一批裡同一列兩次)、空的 PATCH(EmptyPatchError)
 *   404  `db.one()` 0 列(要更新 / 刪除 / 讀取的那一列不存在)
 *   409  23505(唯一值重複,例:slug、手機號碼)
 *
 * @module utils/httpStatus
 */
import { DbError } from "../db/index.js";

/** PATCH / PUT 沒有任何可更新的欄位(取代 `throw new Error("…沒有任何欄位")`;舊程式 = PostgREST 空 PATCH → 500) */
export class EmptyPatchError extends Error {
  constructor(message = "沒有任何可更新的欄位") {
    super(message);
    this.name = "EmptyPatchError";
  }
}

const BAD_INPUT = new Set(["22P02", "22007", "22008", "22003", "2201W", "2201X", "23502", "23514", "23503", "21000"]);

export function dbErrorStatus(err: unknown): number {
  if (err instanceof EmptyPatchError) return 400;
  if (err instanceof DbError) {
    if (err.kind === "no_rows") return 404;
    if (err.code === "23505") return 409;
    if (BAD_INPUT.has(err.code)) return 400;
  }
  return 500;
}
