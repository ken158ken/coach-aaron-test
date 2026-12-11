import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import path from "path";

/**
 * SSR 建置時把 BlockNote 編輯器換成空殼。
 *
 * SSR 分支用 `inlineDynamicImports: true`，會把
 * `React.lazy(() => import("./NoteBlockEditor"))` 攤平成靜態 import ——
 * 於是 @blocknote + @mantine + emoji-mart（未壓縮約 3 MB）會在
 * `require("entry-server.cjs")` 當下就執行，即使訪客根本沒去 /notes。
 * 除了體積與冷啟動，更麻煩的是風險面：BlockNote 只要有一版開始在
 * module scope 摸 `document`，掛掉的就是**整站 SSR** 而不只是筆記本頁。
 *
 * 換成空殼不影響行為 —— `PageEditor` 有 `mounted` gate，伺服器端本來就
 * 只會吐 Suspense fallback，編輯器一律等到瀏覽器 hydrate 後才載入。
 *
 * ⚠️ 只在 SSR 建置掛這顆 plugin；client 建置必須拿到真的編輯器。
 */
function ssrStubNoteEditor(rootDir: string): Plugin {
  const stub = path.resolve(
    rootDir,
    "src/components/notes/NoteBlockEditor.ssr-stub.tsx",
  );
  return {
    name: "ssr-stub-note-editor",
    enforce: "pre",
    resolveId(source, importer) {
      if (
        source === "./NoteBlockEditor" &&
        importer &&
        importer.includes(`components${path.sep}notes${path.sep}`)
      ) {
        return stub;
      }
      return null;
    },
  };
}

/**
 * 把 JS 的預載降成低優先權，讓 render-blocking 的主 CSS 先拿到頻寬。
 *
 * 背景（PageSpeed 行動版，慢速 4G + 4x CPU，FCP 4.8s / LCP 5.4s）：
 * Vite 會在 <head> 自動插入 entry 的 <script type="module"> 與一串
 * <link rel="modulepreload">（vendor-misc / vendor-react / vendor-motion /
 * vendor-gsap / vendor-date，連 entry 約 500 KB gzip）。瀏覽器給
 * modulepreload 的預設優先權是 High，於是它們跟 <link rel=stylesheet>
 * （唯一真正阻擋算繪的資源）平起平坐搶頻寬 —— 實測 42 KB 的主 CSS
 * 花了 1,870 ms 才下載完，不是因為它大，是因為被 JS 擠住。
 *
 * 本站是 SSR：HTML 送達時首屏內容已經齊了，要畫出第一屏只差 CSS（與 LCP
 * 圖）；JS 只負責 hydrate，晚幾百毫秒到完全沒差。所以讓 JS 讓路。
 *
 * 做法：給所有 modulepreload 與 entry script 加上 `fetchpriority="low"`。
 *   - module script 本來就隱含 defer，加這個屬性**不改變執行順序**，
 *     只改下載排程；hydration 正確性不受影響。
 *   - 不碰 <link rel="stylesheet">（要它維持高優先權，它才是關鍵路徑），
 *     也不碰 <link rel="preload" as="image">（LCP 圖由 Helmet 在 runtime
 *     注入，根本不在這份模板裡）。
 *   - 只對 src 指向 /assets/ 的 script 動手，所以模板裡那行
 *     `/src/entry-client.tsx`（api/ssr.js 靠整行字面比對來移除它）永遠
 *     不會被改到 —— build 後 Vite 早已把它改寫成 /assets/main-*.js，
 *     那個 replace 本來就是 no-op，但仍維持零風險。
 *
 * ⚠️ `order: "post"` 不可省：Vite 自己的 vite:build-html 要先把資產標籤
 *    插進 HTML，我們才看得到那些 modulepreload。
 * ⚠️ 只在 client build 掛（`apply: "build"` + 呼叫處的 isSsrBuild 分岔）。
 *    SSR build 的 input 是 entry-server.tsx，不產出 HTML，掛了也不會跑。
 */
function lowPriorityJsPreload(): Plugin {
  // 已有 fetchpriority 就不重複加；結尾 `>` 或 `/>` 都吃
  const addLowPriority = (tag: string) =>
    /\bfetchpriority\s*=/i.test(tag)
      ? tag
      : tag.replace(/\s*\/?>$/, ' fetchpriority="low">');

  return {
    name: "low-priority-js-preload",
    apply: "build",
    transformIndexHtml: {
      order: "post",
      handler(html) {
        return (
          html
            // <link rel="modulepreload" crossorigin href="/assets/vendor-*.js">
            .replace(
              /<link\b[^>]*\brel=["']modulepreload["'][^>]*>/gi,
              addLowPriority,
            )
            // <script type="module" crossorigin src="/assets/main-*.js"></script>
            .replace(
              /<script\b[^>]*\bsrc=["']\/assets\/[^"']+["'][^>]*>/gi,
              (tag) => (/\btype=["']module["']/i.test(tag) ? addLowPriority(tag) : tag),
            )
        );
      },
    },
  };
}

export default defineConfig(({ command, isSsrBuild }) => {
  const isDevServer = command === "serve";

  return {
    plugins: [
      tailwindcss(),
      react(),
      ...(isSsrBuild
        ? [ssrStubNoteEditor(__dirname)]
        : [lowPriorityJsPreload()]),
    ],
    resolve: {
      alias: {
        "@": path.resolve(__dirname, "./src"),
      },
    },
    server: {
      port: 5173,
      open: true,
    },
    build: isSsrBuild
      ? {
          // SSR 構建配置
          outDir: "dist/server",
          ssr: true,
          rollupOptions: {
            input: path.resolve(__dirname, "src/entry-server.tsx"),
            output: {
              // 使用 CJS 格式，讓 api/ssr.js 用 require() 載入
              // 避免 ESM dynamic import() 被 @vercel/nft 追蹤依賴
              format: "cjs",
              entryFileNames: "[name].cjs",
              // 所有動態 import 內聯到單一檔案，避免 chunk 依賴追蹤
              inlineDynamicImports: true,
            },
          },
        }
      : {
          // 客戶端構建配置
          outDir: "dist/client",
          // 產出的 .map 約 12 MB，會被部署到 Vercel 並公開完整原始碼。
          // 需要線上除錯時改回 "hidden"（仍產生 map 但不寫入 //# sourceMappingURL）。
          sourcemap: false,
          cssCodeSplit: true,
          chunkSizeWarningLimit: 600,
          rollupOptions: {
            input: {
              main: path.resolve(__dirname, "index.html"),
            },
            output: {
              /**
               * 分組（2026-12-11 改寫：manualChunks → codeSplitting.groups，只留首屏共用的三組）
               *
               * ⚠️ 只能存在於「客戶端」分支：SSR 分支使用 `inlineDynamicImports: true`，
               *    兩者互斥。現有的 isSsrBuild 三元分岔天然隔離了兩者，請維持這個結構。
               *
               * 為什麼不再手動切 vendor-notes / vendor-editor / vendor-avatar / vendor-calendar…：
               *   Vite 8 改用 Rolldown，`manualChunks` 被轉成 codeSplitting 群組，而群組預設
               *   `includeDependenciesRecursively: true` —— 被分進某組的模組，連它的相依（包括
               *   前台也在用的小套件）都一起被拉進那組。結果 main 反過來「靜態」import
               *   vendor-avatar（1.4 MB）、vendor-notes（1 MB，還帶 222 KB 的 Mantine CSS）、
               *   vendor-calendar、vendor-editor：每位前台訪客首屏 modulepreload 約 4 MB JS，
               *   inline-css 又把 vendor-notes 的 CSS 內嵌進每一頁 HTML（每頁 600 KB+ 的主因）。
               *   PSI 行動版「未使用的 JavaScript 約 1 MB」也是它。
               *
               *   改法：後台／編輯器／筆記本／日曆這些只在 React.lazy 頁面用到的套件，交給
               *   Rolldown 依動態 import 邊界自動切（共用部分它會自己產生 common chunk，
               *   不會重複打包）；只把「首屏一定會用、版本穩定、值得長期快取」的套件明確分組。
               *   驗收：建置後 index.html 的 modulepreload / stylesheet 不得出現 BlockNote、
               *   Mantine、tiptap、FullCalendar、dicebear（scripts/check-initial-chunks.mjs）。
               */
              codeSplitting: {
                groups: [
                  {
                    name: "vendor-react",
                    test: /[\\/]node_modules[\\/](react|react-dom|scheduler)[\\/]/,
                    priority: 30,
                  },
                  {
                    name: "vendor-router",
                    test: /[\\/]node_modules[\\/](react-router|react-router-dom|@remix-run[\\/]router)[\\/]/,
                    priority: 20,
                  },
                  {
                    name: "vendor-motion",
                    test: /[\\/]node_modules[\\/](framer-motion|motion-dom|motion-utils)[\\/]/,
                    priority: 10,
                  },
                ],
              },
            },
          },
        },
    ssr: {
      /**
       * SSR 執行時配置
       *
       * Dev 模式 (serve): 僅打包 ESM-only 套件，其他保持 external
       *   → React CJS 模組需要 external 才能正常運作
       *
       * Build 模式 (build): noExternal: true 打包所有套件
       *   → entry-server.js 自包含，不需要 node_modules
       *   → Vercel 函式不追蹤依賴，大幅縮減大小
       */
      noExternal: isDevServer
        ? ["gsap", "react-helmet-async"]
        : true,
    },
  };
});
