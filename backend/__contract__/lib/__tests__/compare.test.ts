/**
 * 對照比對規則的自我測試(npm run test:contract-lib)。
 * 重點:整表比對改成「與列順序無關」、加了 ignoreColumns / 副作用無序之後,**比對沒有被放鬆**——
 * 列序以外的任何差異(一欄的值、多一列、少一列、重複列、uuid 對應錯、型別、鍵順序、時間差 > 5 秒)照樣抓得到。
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { newCtx, compareRowSets, canonicalSort, normalize, deepDiff, dropIgnored, setFreshSince, freshLocalTimes } from "../compare.js";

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

// ───────────── 規則 7(W6 檔案儲存):自家網址前綴 + 新鮮時間戳 ─────────────
const OLDB = "https://contractref.supabase.co/storage/v1/object/public/";
const NEWB = "https://aaron-coach.example.test/media/";
const mctxs = () => [newCtx(RUN, KNOWN, [OLDB]), newCtx(RUN, KNOWN, [NEWB])] as const;
const TS1 = String(RUN + 1500), TS2 = String(RUN + 1502); // 本次執行當下的 Date.now()

test("規則 7a:各邊只換自己的前綴 —— NEW 寫出舊網址要抓到", () => {
  const [a, b] = mctxs();
  assert.deepEqual(deepDiff(normalize({ u: `${OLDB}course-images/1/a.webp` }, a), normalize({ u: `${NEWB}course-images/1/a.webp` }, b)), []);
  const [c, d] = mctxs();
  assert.equal(deepDiff(normalize({ u: `${OLDB}course-images/1/a.webp` }, c), normalize({ u: `${OLDB}course-images/1/a.webp` }, d)).length, 1);
  const [e, f] = mctxs();
  assert.equal(deepDiff(normalize({ u: `${OLDB}course-images/1/a.webp` }, e), normalize({ u: `${NEWB}course-images/1/b.webp` }, f)).length, 1, "路徑不同照樣抓");
});

test("規則 7b:新鮮時間戳 + 亂數依出現順序編號;舊時間戳、位置錯配都抓得到", () => {
  const [a, b] = mctxs();
  const o = { url: `${OLDB}lp-images/1/${TS1}.webp`, path: `1/${TS1}.webp`, v: `${OLDB}thumbnails/2.webp?v=${TS1}` };
  const n = { url: `${NEWB}lp-images/1/${TS2}.webp`, path: `1/${TS2}.webp`, v: `${NEWB}thumbnails/2.webp?v=${TS2}` };
  assert.deepEqual(deepDiff(normalize(o, a), normalize(n, b)), []);
  // 同一個時間戳在 OLD 出現兩次、NEW 卻是兩個不同時間戳 → 編號不同 → 抓到
  const [c, d] = mctxs();
  const n2 = { url: `${NEWB}lp-images/1/${TS2}.webp`, path: `1/${String(RUN + 1999)}.webp`, v: n.v };
  assert.ok(deepDiff(normalize(o, c), normalize(n2, d)).length > 0);
  // 不是本次執行的時間戳(固定資料 1700000000000)→ 不正規化,照樣逐字比
  const [e, f] = mctxs();
  assert.equal(deepDiff(normalize({ p: "temp_1700000000000_abc123.webp" }, e), normalize({ p: "temp_1700000000001_abc123.webp" }, f)).length, 1);
  // 亂數部分黏在時間戳後面(`{ts}{rand4}`、`{ts}-{rand6}`、`{ts}_{rand6}`)整段視為一個記號
  const [g, h] = mctxs();
  assert.deepEqual(deepDiff(normalize([`12/cover_${TS1}a1b2.webp`, `c/${TS1}-x9y8z7.png`], g), normalize([`12/cover_${TS2}zzzz.webp`, `c/${TS2}-000000.png`], h)), []);
  // OLD 兩處是同一個檔名記號、NEW 兩處是不同記號 → 第二個值不同
  const [i, j] = mctxs();
  assert.equal(deepDiff(normalize([`a/${TS1}-aaaaaa.png`, `a/${TS1}-aaaaaa.png`], i), normalize([`a/${TS2}-bbbbbb.png`, `a/${TS2}-cccccc.png`], j)).length, 1);
});

test("規則 7b:pairNewFiles 依內容配對 —— 內容不同或樣式不同就對不上", async () => {
  const { pairNewFiles } = await import("../media.js");
  const [a, b] = mctxs();
  const seed = new Set<string>();
  pairNewFiles(seed, [{ path: `public/lp-images/1/${TS1}.webp`, sha256: "x", bytes: 1 }, { path: `public/lp-images/1/${String(RUN + 9)}.webp`, sha256: "y", bytes: 1 }],
    [{ path: `public/lp-images/1/${String(RUN + 7)}.webp`, sha256: "y", bytes: 1 }, { path: `public/lp-images/1/${TS2}.webp`, sha256: "x", bytes: 1 }], a, b);
  assert.equal(normalize(`1/${TS1}.webp`, a), normalize(`1/${TS2}.webp`, b), "內容 x 的兩個檔配成同一號");
  assert.equal(normalize(`1/${String(RUN + 9)}.webp`, a), normalize(`1/${String(RUN + 7)}.webp`, b), "內容 y 的兩個檔配成同一號");
  assert.notEqual(normalize(`1/${TS1}.webp`, a), normalize(`1/${String(RUN + 7)}.webp`, b));
});

test("規則 8:字串裡執行當下的 zh-TW 本地時間 → <NOW>;舊時間照樣逐字", () => {
  const now = new Date(), fmt = (d: Date) => d.toLocaleString("zh-TW", { timeZone: "Asia/Taipei" });
  const a = `# 文章\n\n匯出時間:${fmt(now)} 共 3 筆`, b = `# 文章\n\n匯出時間:${fmt(new Date(now.getTime() + 1000))} 共 3 筆`;
  assert.equal(freshLocalTimes(a), freshLocalTimes(b));
  assert.match(freshLocalTimes(a), /<NOW>/);
  const old = "建立於 2025/1/2 上午9:03:04";
  assert.equal(freshLocalTimes(old), old);
  assert.notEqual(freshLocalTimes(`共 3 筆 ${fmt(now)}`), freshLocalTimes(`共 4 筆 ${fmt(now)}`));
});
