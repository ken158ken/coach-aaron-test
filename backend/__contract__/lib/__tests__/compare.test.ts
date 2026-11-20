/**
 * 對照比對規則的自我測試(npm run test:contract-lib)。
 * 重點:整表比對改成「與列順序無關」、加了 ignoreColumns / 副作用無序之後,**比對沒有被放鬆**——
 * 列序以外的任何差異(一欄的值、多一列、少一列、重複列、uuid 對應錯、型別、鍵順序、時間差 > 5 秒)照樣抓得到。
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { newCtx, compareRowSets, canonicalSort, normalize, deepDiff, dropIgnored, setFreshSince } from "../compare.js";

const RUN = Date.parse("2026-11-21T10:00:00Z");
setFreshSince(RUN);
const KNOWN = new Set(["00000000-0000-4000-8000-000000000001"]);
const ctxs = () => [newCtx(RUN, KNOWN), newCtx(RUN, KNOWN)] as const;
const cmp = (o: unknown[], n: unknown[], ignore: string[] = []) => { const [a, b] = ctxs(); return compareRowSets(o, n, a, b, "$", ignore); };

const NOW1 = "2026-11-21T10:00:01.100000+00:00";
const NOW2 = "2026-11-21T10:00:01.103000+00:00";
const OLD_TS = "2026-01-01T00:00:00+00:00";
const U_A = "7a1b2c3d-0000-4000-8000-00000000000a"; // 新產生(不在固定資料)
const U_B = "0b1b2c3d-0000-4000-8000-00000000000b";
const U_C = "f31b2c3d-0000-4000-8000-00000000000c";

const fixed = [
  { id: "00000000-0000-4000-8000-000000000001", title: "固定", created_at: OLD_TS },
];

test("新 uuid 主鍵的列位置不同 → 視為相同(原本 1/8~1/4 誤判的情況)", () => {
  // OLD 新列 uuid 開頭 7 → 排在固定列後;NEW 新列 uuid 開頭 0 → 排在前面
  const o = [...fixed, { id: U_A, title: "新", created_at: NOW1 }];
  const n = [{ id: U_B, title: "新", created_at: NOW2 }, ...fixed];
  assert.deepEqual(cmp(o, n), []);
});

test("同樣位置不同,但新列的一欄不同 → 抓到", () => {
  const o = [...fixed, { id: U_A, title: "新", created_at: NOW1 }];
  const n = [{ id: U_B, title: "新!", created_at: NOW2 }, ...fixed];
  assert.ok(cmp(o, n).length > 0);
});

test("固定列被改了一欄 → 抓到", () => {
  const o = [...fixed, { id: U_A, title: "新", created_at: NOW1 }];
  const n = [{ ...fixed[0], title: "被改" }, { id: U_B, title: "新", created_at: NOW2 }];
  assert.ok(cmp(o, n).length > 0);
});

test("多一列 / 少一列 / 重複列 → 抓到", () => {
  const row = { id: 5, v: "x" };
  assert.ok(cmp([row], [row, { id: 6, v: "x" }]).length > 0);
  assert.ok(cmp([row, { id: 6, v: "x" }], [row]).length > 0);
  assert.ok(cmp([row, { id: 6, v: "y" }], [row, row]).length > 0);
});

test("serial id 配對錯(id 對調到別的使用者)→ 抓到(沒有 ignoreColumns 時)", () => {
  const o = [{ id: 1, user_id: 5 }, { id: 2, user_id: 3 }];
  const n = [{ id: 1, user_id: 3 }, { id: 2, user_id: 5 }];
  assert.ok(cmp(o, n).length > 0);
  // 指定 ignoreColumns 只忽略 id → 相同;但 user_id 不同仍抓得到
  assert.deepEqual(cmp(o, n, ["id"]), []);
  assert.ok(cmp(o, [{ id: 1, user_id: 3 }, { id: 2, user_id: 9 }], ["id"]).length > 0);
});

test("uuid 在兩表之間的對應錯 → 抓到(編號依排序後順序共用 ctx)", () => {
  const [a, b] = ctxs();
  // 回應本體先編號:OLD 新對話 U_A、NEW 新對話 U_B → 都是 <UUID#1>
  normalize({ id: U_A }, a); normalize({ id: U_B }, b);
  const convO = [{ id: U_A, t: "x" }], convN = [{ id: U_B, t: "x" }];
  assert.deepEqual(compareRowSets(convO, convN, a, b, "$"), []);
  // 成員表:NEW 把成員掛到另一個新 uuid(U_C)→ 對應錯
  const partO = [{ id: 1, conversation_id: U_A }], partN = [{ id: 1, conversation_id: U_C }];
  assert.ok(compareRowSets(partO, partN, a, b, "$").length > 0);
});

test("執行當下的時間差 > 5 秒 → 抓到;固定時間差 1 微秒 → 抓到", () => {
  assert.ok(cmp([{ id: 1, at: NOW1 }], [{ id: 1, at: "2026-11-21T10:00:09+00:00" }]).length > 0);
  assert.ok(cmp([{ id: 1, at: OLD_TS }], [{ id: 1, at: "2026-01-01T00:00:00.000001+00:00" }]).length > 0);
});

test("型別不同(1 vs \"1\")、鍵順序不同 → 抓到", () => {
  assert.ok(cmp([{ id: 1, n: 1 }], [{ id: 1, n: "1" }]).length > 0);
  assert.ok(cmp([{ id: 1, n: 1 }], [{ n: 1, id: 1 }]).length > 0);
});

test("ignoreColumns 只刪那一欄:同列其他欄不同仍抓到", () => {
  const o = [{ id: 1, sort_order: 1732150000612, title: "a" }];
  assert.deepEqual(cmp(o, [{ id: 1, sort_order: 1732150000609, title: "a" }], ["sort_order"]), []);
  assert.ok(cmp(o, [{ id: 1, sort_order: 1732150000609, title: "b" }], ["sort_order"]).length > 0);
  assert.ok(cmp(o, [{ id: 1, sort_order: 1732150000609, title: "a" }]).length > 0, "沒指定就照比");
});

test("副作用無序:順序不同 → 相同;內容不同 → 抓到;ignore 只刪指定路徑", () => {
  const e = (uid: number, id: number) => ({ kind: "realtime", method: "POST", path: "/api/broadcast", detail: { messages: [{ topic: `user:${uid}`, payload: { id, user_id: uid } }] } });
  const prep = (effs: unknown[], ctx: ReturnType<typeof newCtx>) => normalize(canonicalSort(effs.map((x) => dropIgnored(x, ["$.detail.messages[*].payload.id"])), ctx), ctx);
  const [a, b] = ctxs();
  assert.deepEqual(deepDiff(prep([e(5, 1), e(3, 2)], a), prep([e(3, 1), e(5, 2)], b)), []);
  const [c, d] = ctxs();
  assert.ok(deepDiff(prep([e(5, 1), e(3, 2)], c), prep([e(3, 1), e(9, 2)], d)).length > 0);
});
