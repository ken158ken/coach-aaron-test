/**
 * 建置後處理：把 index.html 內「同步 stylesheet」改成內嵌 <style>
 *
 * 用法：node scripts/inline-css.mjs frontend/dist/client/index.html
 *
 * 為什麼：
 *   公開頁是 SSR，首屏只需要 CSS；PSI 行動版「會阻斷算繪的要求」主要就是
 *   /assets/main-*.css（42KB gzip，慢速 4G 約 770ms）。內嵌後省掉一次往返與
 *   一個 render-blocking 請求。代價是 HTML 變大（gzip 後約 +45KB），但 SPA
 *   路由切換不會重抓 HTML，CSS 跨頁快取在這個站幾乎沒有價值。
 *
 * 範圍：只處理 href 以 /assets/ 開頭、檔案存在於 outputDir 的 <link rel="stylesheet">；
 *   其他 link（字型 preload、manifest…）不動。CSS 檔本身保留（lazy chunk 仍可能引用）。
 *
 * 注意：這份 index.html 之後會被 vercel-build.sh 複製成 SSR 模板與 app-shell，
 *   所以內嵌必須在那一步之前執行。CSS 內含 </style> 的機率為零，但仍防禦性逸出。
 */
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";

const htmlPath = process.argv[2];
if (!htmlPath) {
  console.error("usage: node scripts/inline-css.mjs <dist/client/index.html>");
  process.exit(1);
}
const outDir = dirname(htmlPath);
let html = readFileSync(htmlPath, "utf-8");
let inlined = 0;
let bytes = 0;

html = html.replace(
  /<link\s+rel="stylesheet"([^>]*?)href="(\/assets\/[^"]+\.css)"([^>]*)>/g,
  (tag, _pre, href, _post) => {
    const file = join(outDir, href);
    if (!existsSync(file)) return tag;
    const css = readFileSync(file, "utf-8").replace(/<\/style/gi, "<\\/style");
    inlined += 1;
    bytes += css.length;
    return `<style data-inlined="${href}">${css}</style>`;
  },
);

// 順便拿掉模板裡的說明註解(index.html 有約 4 KB 給維護者看的註解,原本隨每一頁 HTML 送出)。
// 保留 SSR 佔位符 <!--ssr-head--> / <!--ssr-outlet-->(之後 sed 與 api/ssr.js 要靠它們)。
const beforeStrip = html.length;
html = html.replace(/<!--(?!ssr-head-->|ssr-outlet-->)[\s\S]*?-->/g, "");
console.log(`inline-css: stripped ${beforeStrip - html.length} bytes of HTML comments`);
if (!html.includes("<!--ssr-head-->") || !html.includes("<!--ssr-outlet-->")) {
  console.error("inline-css: ❌ SSR 佔位符不見了");
  process.exit(1);
}

writeFileSync(htmlPath, html);
console.log(`inline-css: ${inlined} stylesheet(s) inlined, ${bytes} bytes → ${htmlPath}`);
if (inlined === 0) {
  console.warn("inline-css: ⚠️ 沒有任何 stylesheet 被內嵌，請檢查 index.html 的 link 格式");
}
