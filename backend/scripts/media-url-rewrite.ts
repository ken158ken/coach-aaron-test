/**
 * 切換日工具:把資料庫內容裡寫死的舊 Supabase Storage 網址全庫改寫成自家 /media/ 網址(plans/66 §A.5、docs/檔案儲存.md §5)。
 *
 *   # 先 dry-run(預設;不寫入),看統計、抽樣、改寫後還會剩什麼
 *   DATABASE_URL=… node --import tsx scripts/media-url-rewrite.ts --ref <專案代號> --to https://aaron-coach.com/media/
 *   # 確認後真的寫入(單一交易;寫完再全庫掃一次 supabase.co)
 *   DATABASE_URL=… node --import tsx scripts/media-url-rewrite.ts --ref <專案代號> --to https://aaron-coach.com/media/ --apply --report /tmp/rewrite.json
 *   # 部署映像內:node backend/dist/scripts/media-url-rewrite.js …(同參數)
 *   # 退回(反向):--reverse(新網址 → https://<ref>.supabase.co/storage/v1/object/public/…)
 *
 * 參數:--ref(必填,不寫死)、--to(預設 PUBLIC_MEDIA_BASE 或 ${SITE_URL}/media/)、--schema(預設 public)、
 *       --apply、--reverse、--sample N(每欄抽樣數,預設 3)、--report 檔案(JSON)、--allow-http(只給對照環境)、--quiet、
 *       --fire-triggers(預設寫入時以 session_replication_role = replica 關掉 trigger,保留各表 updated_at;需 superuser / DB 擁有者)
 * 掃描範圍:schema 內所有 BASE TABLE 的 text / varchar / char / json / jsonb / 文字陣列欄位(含 json 巢狀字串、HTML / Markdown 內嵌網址)。
 * 可重複執行:改過的網址不再含 supabase.co,第二次跑 = 0 筆。
 * 結束碼:0 = 改寫後(dry-run 為「預計改寫後」)全庫沒有任何 supabase.co;2 = 還有殘留(列在報表);1 = 錯誤。
 */
import { writeFileSync } from "node:fs";
import { db } from "../db/index.js";
import { mediaPublicBase } from "../utils/imageUrl.js";
import { listTextColumns, rowsContaining, updateByCtid, type TextColumn } from "./lib/dbScan.js";
import { rewriteText, validateRef, validateTarget, type RewriteHit } from "./lib/mediaUrlRewrite.js";

const argv = process.argv.slice(2);
const arg = (k: string) => { const i = argv.indexOf(k); return i >= 0 ? argv[i + 1] : undefined; };
const flag = (k: string) => argv.includes(k);

interface ColumnStat {
  column: string;
  type: string;
  rowsWithSupabaseBefore: number;
  rowsChanged: number;
  urlsRewritten: number;
  byKind: Record<string, number>;
  rowsWithSupabaseAfter: number;
  samples: Array<{ before: string; after: string }>;
  residual: Array<{ url: string; reason: string }>;
}

function snippet(s: string, needle: string): string {
  const i = s.toLowerCase().indexOf(needle.toLowerCase());
  const from = Math.max(0, i - 40);
  return (from > 0 ? "…" : "") + s.slice(from, i + needle.length + 120) + (i + needle.length + 120 < s.length ? "…" : "");
}

export async function runRewrite(opts: { ref: string; to: string; schema: string; apply: boolean; reverse: boolean; sample: number; fireTriggers?: boolean; log: (s: string) => void }) {
  const needle = opts.reverse ? opts.to : "supabase.co";
  const { columns, skipped } = await listTextColumns(opts.schema);
  const tables = [...new Set(columns.map((c) => c.table))];
  const names = [...new Set(columns.map((c) => c.column))];
  const stats: Record<string, ColumnStat> = {};
  const otherResidual: Array<{ column: string; snippet: string }> = [];

  const work = async (q: typeof db) => {
    for (const col of columns) {
      const rows = await rowsContaining(q, col, needle, tables, names);
      if (rows.length === 0) continue;
      const key = `${col.table}.${col.column}`;
      const st: ColumnStat = stats[key] = { column: key, type: col.type, rowsWithSupabaseBefore: rows.length, rowsChanged: 0, urlsRewritten: 0, byKind: {}, rowsWithSupabaseAfter: 0, samples: [], residual: [] };
      for (const r of rows) {
        const { out, hits } = rewriteText(r.v, { ref: opts.ref, to: opts.to, reverse: opts.reverse });
        for (const h of hits as RewriteHit[]) {
          if (h.to) { st.urlsRewritten++; st.byKind[h.kind] = (st.byKind[h.kind] ?? 0) + 1; }
          else if (st.residual.length < 20) st.residual.push({ url: h.from, reason: h.reason ?? "" });
        }
        if (out !== r.v) {
          st.rowsChanged++;
          if (st.samples.length < opts.sample) st.samples.push({ before: snippet(r.v, needle), after: snippet(out, opts.reverse ? "supabase.co" : opts.to) });
          if (opts.apply) await updateByCtid(q, col, r.ctid, out, tables, names);
        }
        // 改寫後(或預計改寫後)仍含 supabase.co:列殘留(包含別的專案代號、/rest/v1 等非 Storage 網址、一般文字提到 supabase.co)
        if (!opts.reverse && /supabase\.co/i.test(out)) {
          st.rowsWithSupabaseAfter++;
          if (otherResidual.length < 50) otherResidual.push({ column: key, snippet: snippet(out, "supabase.co") });
        }
      }
    }
  };

  if (opts.apply) {
    await db.tx(async (t) => {
      // 改網址不是內容變更:不要觸發各表的 updated_at trigger(sitemap lastmod、「最後更新」顯示會被洗掉)。
      // session_replication_role = replica 只在這個交易內生效;需要 superuser / DB 擁有者(切換日用匯入時的帳號跑)。
      if (!opts.fireTriggers) {
        try {
          await t.query("SET LOCAL session_replication_role = replica");
        } catch (e) {
          throw new Error(`無法關閉 trigger(${(e as Error).message})——請用 DB 擁有者 / superuser 連線執行;確定要讓 updated_at 被改寫才加 --fire-triggers`);
        }
      }
      await work(t as typeof db);
    });
  }
  else await work(db);

  // 寫入後全庫再掃一次(實際狀態)
  let finalResidual: Array<{ column: string; rows: number }> = [];
  if (opts.apply && !opts.reverse) {
    for (const col of columns as TextColumn[]) {
      const rows = await rowsContaining(db, col, "supabase.co", tables, names);
      if (rows.length) finalResidual.push({ column: `${col.table}.${col.column}`, rows: rows.length });
    }
  } else {
    finalResidual = Object.values(stats).filter((s) => s.rowsWithSupabaseAfter > 0).map((s) => ({ column: s.column, rows: s.rowsWithSupabaseAfter }));
  }

  const list = Object.values(stats);
  const totals = {
    columnsScanned: columns.length,
    columnsWithHits: list.length,
    rowsBefore: list.reduce((a, s) => a + s.rowsWithSupabaseBefore, 0),
    rowsChanged: list.reduce((a, s) => a + s.rowsChanged, 0),
    urlsRewritten: list.reduce((a, s) => a + s.urlsRewritten, 0),
    residualRows: finalResidual.reduce((a, s) => a + s.rows, 0),
  };
  opts.log(`${opts.apply ? "已寫入" : "dry-run(未寫入)"}${opts.reverse ? "(反向)" : ""}:掃 ${totals.columnsScanned} 欄,${totals.columnsWithHits} 欄有命中;` +
    `含 ${opts.reverse ? "新網址" : "supabase.co"} 的列 ${totals.rowsBefore} → 改寫 ${totals.rowsChanged} 列 / ${totals.urlsRewritten} 個網址;` +
    `${opts.apply ? "寫入後" : "預計改寫後"}仍含 supabase.co 的列:${totals.residualRows}`);
  for (const s of list) {
    opts.log(`  ${s.column}(${s.type}):含 ${s.rowsWithSupabaseBefore} 列 → 改 ${s.rowsChanged} 列、${s.urlsRewritten} 個網址 ${JSON.stringify(s.byKind)}${s.rowsWithSupabaseAfter ? `;殘留 ${s.rowsWithSupabaseAfter} 列` : ""}`);
    for (const x of s.samples) opts.log(`      改前 ${x.before}\n      改後 ${x.after}`);
    for (const r of s.residual) opts.log(`      ✗ 不改:${r.url}(${r.reason})`);
  }
  if (finalResidual.length) {
    opts.log("殘留(要人工處理):");
    for (const r of finalResidual) opts.log(`  ${r.column}:${r.rows} 列`);
    for (const r of otherResidual.slice(0, 20)) opts.log(`    ${r.column}:${r.snippet}`);
  }
  if (skipped.length) opts.log(`略過的欄位:${skipped.join("、")}`);
  return { totals, columns: list, finalResidual, otherResidual, skipped };
}

async function main() {
  const refRaw = arg("--ref");
  if (!refRaw) throw new Error("缺 --ref <Supabase 專案代號>(不寫死)");
  const ref = validateRef(refRaw);
  const to = validateTarget(arg("--to") ?? mediaPublicBase(), flag("--allow-http"));
  const report = await runRewrite({
    ref, to, schema: arg("--schema") ?? "public", apply: flag("--apply"), reverse: flag("--reverse"), fireTriggers: flag("--fire-triggers"),
    sample: Number(arg("--sample") ?? 3), log: flag("--quiet") ? () => undefined : (s) => console.log(s),
  });
  const out = arg("--report");
  if (out) writeFileSync(out, JSON.stringify({ ref, to, at: new Date().toISOString(), apply: flag("--apply"), reverse: flag("--reverse"), ...report }, null, 2));
  await db.close();
  if (report.totals.residualRows > 0) process.exitCode = 2;
}

const isMain = process.argv[1] && /media-url-rewrite\.(ts|js)$/.test(process.argv[1]);
if (isMain) {
  main().catch(async (e) => {
    console.error("✗", (e as Error).message);
    await db.close().catch(() => undefined);
    process.exitCode = 1;
  });
}
