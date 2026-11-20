/**
 * 把基準版(改寫前)每一條「字面值 select + 字面值表名」的查詢鏈,丟給 PostgREST(oracle)以 limit=0 試跑,
 * 列出在**雲端真實 schema** 上會失敗的查詢(欄位 / 關係不存在)——也就是正式站現在就壞著的地方。
 *   cd backend && node --import tsx __contract__/tools/probe-selects.ts
 * 只讀,不寫任何資料。
 */
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { REPO_DIR, pgrst } from "../lib/devenv.js";
import { ensureBaseline, BASELINE_DIR } from "../lib/apps.js";

ensureBaseline();
// 用基準版的原始碼掃(改寫後的檔已經沒有 from() 鏈)
const json = execFileSync(process.execPath, [join(REPO_DIR, "scripts", "check-db-calls.mjs"), "--json", "--root", BASELINE_DIR], { encoding: "utf8", maxBuffer: 64 << 20 });
const { files } = JSON.parse(json) as { files: Array<{ file: string; chains: Array<{ line: number; table: string; select: string | null; methods: string[] }> }> };
let ok = 0, skipped = 0;
const bad: string[] = [];
for (const f of files) {
  for (const c of f.chains) {
    if (c.table.startsWith("‹") || c.select === null || c.select.startsWith("‹")) { skipped++; continue; }
    const sel = c.select.replace(/\s+/g, "") || "*";
    const r = await pgrst(`/${c.table}?select=${encodeURIComponent(sel)}&limit=0`);
    if (r.status === 200) ok++;
    else {
      let msg = r.text;
      try { const j = JSON.parse(r.text); msg = `${j.code} ${j.message}${j.hint ? `(${j.hint})` : ""}`; } catch { /* 非 JSON */ }
      bad.push(`${f.file}:${c.line}  ${c.table}  select(${c.select.replace(/\s+/g, " ").trim()})\n    → ${msg}`);
    }
  }
}
console.log(`字面值 select 查詢:通過 ${ok}、失敗 ${bad.length}、無法靜態試跑(動態表名 / 動態 select)${skipped}\n`);
for (const b of bad) console.log("✗ " + b);
