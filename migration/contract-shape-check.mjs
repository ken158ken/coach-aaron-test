// =====================================================================
// contract-shape-check.mjs — 真資料對照的「資料形狀刻意差異」再驗證(realdata-contract.sh run 之後自動跑)
//
//   node migration/contract-shape-check.mjs <contract-latest.json>
//
// runner 對宣告了 knownDiff 的案例接受任何差異;真資料模式下 KD-23(平手順序)/ KD-03(超過最後一頁)是由資料形狀觸發、
// 自動沿用的(backend/__contract__/realdata/cases.ts applyDataShapeKd)→ 這裡逐案確認差異**真的只是**那一種:
//   KD-23 字串匯出(md / csv / txt):行的多重集合相同;html:<tr> 列的多重集合相同(列序號欄除外)且列以外的骨架相同
//   KD-23 JSON 清單:差異只出現在清單元素內、而且該端點的排序欄從未出現在差異裡(= 交換的列排序鍵相同;runner 每案例最多記 30 筆差異)
//   KD-03:OLD 500 + $.error、NEW 200 + 清單為空陣列
// 輸出只有端點 / 格式 / 計數(不含資料值)。有任何案例對不上 → 結束碼 1。
// =====================================================================
import { readFileSync } from "node:fs";

const r = JSON.parse(readFileSync(process.argv[2], "utf8"));
// 各清單端點的排序欄(主鍵 tie-breaker 之前;routes/*.ts)
const SORT_COL = { "GET /api/articles": "published_at", "GET /api/articles/admin/all": "created_at", "GET /api/landing/projects": "updated_at" };
const kdOf = (c) => String(c.knownDiff ?? "").split(" ")[0];
const rowsOf = (s) => {
  const rs = s.match(/<tr>[\s\S]*?<\/tr>/g) || [];
  return [s.replace(/<tr>[\s\S]*?<\/tr>/g, "<ROW>"), rs.map((x) => x.replace(/^<tr><td>\d+<\/td>/, "<tr><td>#</td>")).sort().join("\n")];
};
const res = { "KD-23 字串": 0, "KD-23 JSON": 0, "KD-03": 0 };
const bad = [];
for (const c of r.results.filter((x) => x.verdict === "KNOWN_DIFF")) {
  const ids = kdOf(c).split("+");
  const d = c.diffs ?? [];
  const where = `${c.endpoint}${(c.path.match(/format=\w+/) ?? [""])[0] ? " " + c.path.match(/format=\w+/)[0] : ""}`;
  const isStr = d.length === 1 && d[0].path === "$" && typeof d[0].old === "string" && typeof d[0].new === "string";
  if (ids.includes("KD-03") && c.oldStatus === 500 && c.newStatus === 200) {
    // OLD:500 + {error};NEW:200 + 空清單(陣列鍵 = []);其餘只有 total / page 之類的頂層數字鍵
    const okShape = d.some((x) => x.path === "$.error") && d.some((x) => Array.isArray(x.new) && x.new.length === 0)
      && d.every((x) => ["HTTP 狀態碼", "$.error"].includes(x.path) || (/^\$\.[A-Za-z_]+$/.test(x.path) && (typeof x.new === "number" || (Array.isArray(x.new) && x.new.length === 0))));
    if (okShape) { res["KD-03"]++; continue; }
    bad.push(`KD-03 形狀不符:${where}`); continue;
  }
  if (!ids.includes("KD-23")) continue;
  if (isStr) {
    const html = /format=html/.test(c.path);
    const [so, ro] = html ? rowsOf(d[0].old) : ["", d[0].old.split("\n").sort().join("\n")];
    const [sn, rn] = html ? rowsOf(d[0].new) : ["", d[0].new.split("\n").sort().join("\n")];
    if (so === sn && ro === rn) res["KD-23 字串"]++; else bad.push(`KD-23 字串內容不只是順序不同:${where}`);
    continue;
  }
  const inList = d.every((x) => /^\$\.[a-z_]+\[\d+\]\./.test(x.path));
  const col = SORT_COL[c.endpoint];
  const sortTouched = !col || d.some((x) => x.path.endsWith("." + col));
  if (d.length && inList && !sortTouched) res["KD-23 JSON"]++;
  else bad.push(`KD-23 JSON 不只是平手列交換:${where}(${[...new Set(d.map((x) => x.path.replace(/\[\d+\]/g, "[i]")))].slice(0, 4).join(", ")})`);
}
console.log(`資料形狀刻意差異再驗證:${Object.entries(res).map(([k, v]) => `${k} ${v}`).join("、")};不符 ${bad.length}`);
for (const b of bad) console.log("  ✗ " + b);
process.exit(bad.length ? 1 : 0);
