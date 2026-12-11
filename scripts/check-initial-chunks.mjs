/**
 * 建置後檢查：前台首屏（index.html 的 modulepreload / entry script / stylesheet）不得載入後台重套件
 *
 * 用法：node scripts/check-initial-chunks.mjs frontend/dist/client/index.html
 *       （vercel-build.sh 在 inline-css 之前呼叫；違規 → exit 1，建置失敗）
 *
 * 背景（2026-12-11）：Vite 8 / Rolldown 的 manualChunks 會連相依一起分組，main 因此靜態 import
 *   BlockNote、Mantine、tiptap、FullCalendar、dicebear 所在的 chunk —— 每位前台訪客首屏下載約
 *   5 MB JS，inline-css 又把 Mantine 的 222 KB CSS 內嵌進每一頁 HTML。這支檢查防止再犯。
 *
 * 規則：
 *   1. 首屏檔案內容不得出現 FORBIDDEN 任一字串（各套件特有、前台不會用到的識別字）
 *   2. 首屏 JS gzip 總量 ≤ BUDGET_GZIP_KB
 */
import { readFileSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { gzipSync } from "node:zlib";

const FORBIDDEN = [
  ["blocknote", "BlockNote 筆記本編輯器"],
  ["fc-daygrid", "FullCalendar"],
  ["dicebear", "dicebear 頭像產生器"],
  ["tiptap", "tiptap 富文本編輯器"],
  ["emoji-mart", "emoji-mart"],
  ["driver-popover", "driver.js 新手導覽"],
];
const BUDGET_GZIP_KB = 600;

const htmlPath = process.argv[2];
if (!htmlPath || !existsSync(htmlPath)) {
  console.error("usage: node scripts/check-initial-chunks.mjs <dist/client/index.html>");
  process.exit(2);
}
const outDir = dirname(htmlPath);
const html = readFileSync(htmlPath, "utf-8");
const refs = new Set([
  ...[...html.matchAll(/<link\b[^>]*\bhref="(\/assets\/[^"]+\.(?:js|css))"/g)].map((m) => m[1]),
  ...[...html.matchAll(/<script\b[^>]*\bsrc="(\/assets\/[^"]+\.js)"/g)].map((m) => m[1]),
]);

let failed = false;
let jsGzip = 0;
for (const ref of refs) {
  const file = join(outDir, ref);
  if (!existsSync(file)) continue;
  const buf = readFileSync(file);
  if (ref.endsWith(".js")) jsGzip += gzipSync(buf).length;
  const text = buf.toString("utf-8");
  for (const [needle, label] of FORBIDDEN) {
    if (text.includes(needle)) {
      console.error(`check-initial-chunks: ❌ 首屏檔案 ${ref} 含「${needle}」(${label})—— 後台套件被拉進前台首屏`);
      failed = true;
    }
  }
}
const kb = Math.round(jsGzip / 1024);
if (kb > BUDGET_GZIP_KB) {
  console.error(`check-initial-chunks: ❌ 首屏 JS gzip ${kb} KB > 預算 ${BUDGET_GZIP_KB} KB`);
  failed = true;
}
console.log(`check-initial-chunks: ${refs.size} 個首屏檔案,JS gzip ${kb} KB(預算 ${BUDGET_GZIP_KB} KB)${failed ? "" : " ✓"}`);
process.exit(failed ? 1 : 0);
