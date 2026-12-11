# 2026-12-11 切換後:Google 未索引、PageSpeed、前台動效(分支 post-cutover-seo-speed-fx)

## 1. 量測方式

- 本機 Lighthouse 12(headless Chromium,Playwright chromium-1234)。行動 = Lighthouse 預設(Moto G Power、慢速 4G 模擬、CPU 4x),
  桌面 = `--preset=desktop`。行動每頁 3 次取中位數;「後」的桌面各 1 次。
- 對象:`dev/scripts/local-preview.sh` 起的預覽容器(拋棄式資料庫副本),前面加 nginx gzip(`local-preview.sh gzip`,
  模擬 Cloudflare 壓縮;正式站 Cloudflare 回 brotli,實際傳輸會再小一點)。
  - 前:`aaron-coach/web-seopreview:base`(= 591c2e5,正式站同一份程式碼)
  - 後:`aaron-coach/web-seopreview:v4`(本分支,含動效合併)
- **限制**:卡片 / Banner 的圖片網址是絕對網址 `https://aaron-coach.com/media/...`,本機量測時實際抓的是**正式站**;
  正式站還沒有 `?w=` 縮圖功能 → 本機量到的圖片仍是原圖大小。上線後縮圖生效,行動版 LCP 應再好一些。
- 量測時 hello 負載偏高(load 15~20),TBT 有雜訊;前後在同一台、同一時段量。
- 原始報告:`lighthouse-before/`、`lighthouse-after/`(行動版第 1 次,gzip 過的 Lighthouse HTML);摘要 `before.tsv`、`after.tsv`。

## 2. 分數(效能分數中位數)

| 頁面 | 行動 前 | 行動 後 | 桌面 前 | 桌面 後 | 行動 LCP 前→後 | 行動 TBT 前→後 | 行動 CLS 前→後 |
|---|---|---|---|---|---|---|---|
| 首頁 `/` | 52 | **83** | 92 | 99 | 10.1s → 4.5s | 823 → 87 ms | 0.008 → 0.001 |
| 課程列表 `/courses` | 49 | **82** | 92 | 98 | 10.0s → 4.9s | 1337 → 96 ms | 0 → 0 |
| 一門課 `/courses/4` | 42 | **83** | 72 | 99 | 10.4s → 4.7s | 351 → 0 ms | **0.902 → 0** |
| 文章列表 `/articles` | 67 | **82** | 91 | 97 | 11.0s → 5.0s | 336 → 20 ms | 0 → 0 |
| 一篇文章 `/articles/sales-01` | 73 | **81** | 92 | 98 | 10.4s → 5.1s | 157 → 22 ms | 0 → 0.001 |
| 登入 `/login` | 66 | **82** | 92 | 98 | 10.4s → 4.4s | 121 → 22 ms | 0 → 0 |

SEO 分數各頁 100(登入頁 66 是刻意的 noindex);最佳做法 96;無障礙 91~100(前後相同)。
傳輸總量(行動):首頁 2,004 KB → 968 KB、課程列表 2,133 → 748 KB、文章 1,706 → 847 KB。

對照協調者提供的 PageSpeed Insights 實測(12-11 23:05,正式站):首頁行動 73、文章頁行動 68、/courses 行動 96。
PSI 與本機 Lighthouse 數值不會一樣(網路、機器不同);正式上線後請另行用 PSI 複量。

## 3. 主要瓶頸與修正

| 瓶頸 | 根因 | 修正(commit) |
|---|---|---|
| 首屏 JS 5 MB(gzip 1.5 MB)、未使用 JS 約 1 MB | Vite 8 / Rolldown 的 `manualChunks` 連相依一起分組,main 反過來靜態 import vendor-avatar(1.4 MB)/ notes / editor / calendar | `codeSplitting.groups` 只留 react / router / motion,後台套件交給動態 import 自動切 → 首屏 gzip 約 0.45 MB;`scripts/check-initial-chunks.mjs` 建置時把關(cea1db0、68dd983) |
| 每頁 HTML 600~750 KB | ① inline-css 把 BlockNote/Mantine 的 222 KB CSS 也內嵌(同上根因)② 品牌 mark 路徑 40 KB × 導覽列 + 頁尾 ③ 首頁 `__INITIAL_DATA__` 帶每門課完整內文中英兩份(45 KB)④ 模板說明註解 | ① 隨上一項消失 ② RDP 簡化成 5 KB(512px 比對肉眼無差)③ SSR 預抓 `omitFields` ④ 建置時移除 → 平均 654 KB → 372 KB(gzip 約 76 KB)(cea1db0、68dd983) |
| LCP 被大量預載 JS 拖累(Lighthouse Lantern 模擬:LCP 前發出的請求都算依賴) | 同第一項 | 同第一項 |
| 課程頁 CLS 0.9、SSR 缺本文 | SSR 預抓資料沒經 `normalizeCourse`,伺服器端沒輸出「課程簡介 / 課程介紹」,hydrate 後才插入把版面推下去 | SSR 資料先正規化(f02d517) |
| 圖片未依尺寸 | `/media` 只有原圖 | `/media/...?w=320/480/640/960/1280` 即時縮 WebP(白名單、LRU 快取、測試)+ 卡片 srcset/sizes(e45f986) |
| 詳情頁 LCP 圖「要求探索」 | Banner 是 CSS background,解析 CSS 後才開始抓 | `BannerImage` 改真正的 `<img fetchpriority=high srcset>`,外觀相同;列表第一張卡圖 high、第三張起 lazy(e100cf2) |
| 換版後舊 /assets 立刻 404 | 每版只有自己的雜湊檔 | 部署 repo 分支:封存前幾版 assets 14 天,adapter 找不到時去封存找(見 §5) |

未做(說明):
- **主 CSS 仍整份內嵌(302 KB raw / 約 40 KB gzip)**:全站(含後台)Tailwind 工具類 + DaisyUI。改外連會多一次阻斷往返(過去實測 770 ms);
  抽關鍵 CSS 工程大、回歸風險高,這次不做。「未使用的 CSS 約 40 KB」來自這裡。
- 字型:已是自架 woff2 + preload,沒有再動。
- 第三方腳本:前台首屏沒有第三方腳本(/lessons/1 內文嵌了 Loom,屬內容)。
- 快取標頭:/assets 與 /fonts 已是 1 年 immutable;/media 依 bucket 規則;HTML s-maxage=600(adapter 微快取 + CF)。維持不變。

## 4. Google 未索引(Search Console URL 檢查,12-11 以 API 逐一檢查 sitemap 50 個網址;`gsc-inspect-20261211.tsv`)

| 狀態 | 數量 | 網址 |
|---|---|---|
| 已提交並建立索引 | 14 | / /courses /articles /lessons /videos /about /contact /pages /terms /articles/mindset-12 /articles/topic/sales /courses/6 /courses/5 /page/aaron-consult |
| **遭到「noindex」標記排除** | 22 | 文章 19 篇中 18 篇、/articles/topic/mindset、/courses/4、/courses/3、/lessons/1 |
| 已找到 - 目前尚未建立索引 | 11 | /privacy、/articles/retention-04、retention-02、sales-04、/articles/topic/retention、/courses/9、2、8、7、/page/2026-spring-bootcamp、/page/corporate-wellness |
| Google 無法辨識的網址 | 3 | /articles/mindset-06、/courses/1、/page/editorial-demo |

### 根因
1. **noindex 22 頁(最大問題)**:SSR 輸出的 HTML 是 `index, follow`,但 Googlebot 會執行 JS 算繪;
   `robots.txt` 有 `Disallow: /api/`,算繪時頁面 hydrate 後重抓 `/api/articles/...` 被擋 → 詳情頁把「抓取失敗」當成錯誤頁,
   **清掉本文並輸出 `noindex, nofollow`**。本機用 Playwright 擋 `/api/` 完整重現(本文剩約 100 字、robots 變 noindex)。
   - 修正(c564ab3):五個詳情頁(文章 / 課程 / 影片 / 主題 / 活動頁)已有資料時重抓失敗一律保留內容;`robots.txt` 不再擋 `/api/`;
     所有 API 回應改帶 `X-Robots-Tag: noindex`。修後同一測試:robots = index、本文完整。
2. **已找到 - 尚未建立索引 / 無法辨識(14 頁)**:Google 排不到抓取順位。全站大量 noindex + 每頁 HTML 偏大 + 部分頁內部連結少:
   - `/page/*` 四個活動頁在 HTML 裡**零站內連結**(/pages 清單只在 hydrate 後才出現)→ /pages 改 SSR 預抓輸出連結(21d6aed)
   - `/articles/topic/retention` 在 /articles 沒有連結(主題連結只取第一頁 9 篇的分類)→ 列出全部主題(21d6aed)
   - 課程頁 SSR 缺本文(f02d517)、HTML 瘦身(cea1db0)
3. **2 頁轉址 / 1 頁替代頁面**:http→https(12-11 起 301)與 www→apex(308),正常,不用處理。
4. 其他檢查結果:canonical 全部自指且與 sitemap 一致;標題 / 描述 50 頁無重複;每頁一個 h1;
   結構化資料首頁 Organization/Person/WebSite、文章 Article、課程 Course、列表 BreadcrumbList;
   網站沒有分語言網址(英文是同網址切換),所以不需要 hreflang;sitemap 50 頁涵蓋所有公開頁、lastmod 來自資料庫(/videos 沒有 lastmod,屬可接受)。

### 上線後要做(需要使用者在 Search Console 操作)
見回報;摘要:「網頁索引 → 遭到 noindex 標記排除 → 驗證修正」一次處理 22 頁;另外手動「要求建立索引」優先順序見回報清單。

## 5. 部署 repo(~/aaron-coach)分支 post-cutover-seo-speed-fx(worktree:~/aaron-coach-deploy-wt)

- 換版保留前幾版 `/assets` 14 天:`scripts/lib.sh aaron_archive_assets`(autodeploy 起 green 前、deploy.sh compose up 前,把「正在跑的版本 + 新版」
  的 assets 解到 `~/aaron-data/assets-archive`,`tar -m` 續命,刪 14 天沒續命的檔);compose 唯讀掛 `/data/assets-archive`;
  `server/index.mjs` 本版沒有的檔名才去封存找。本機以 base 映像的舊雜湊檔驗證:200 + immutable;不存在的檔仍 404。
- `scripts/smoke.sh`:not-found 樣本 `/wp-admin/x.php` → `/this-page-does-not-exist-smoke`;新增「不存在的 /assets → 404」。

## 6. 預覽

```bash
bash ~/aaron-coach-pg/dev/scripts/local-preview.sh db                     # 拋棄式 PG 副本(從 aaron-db 唯讀 pg_dump)
AARON_DEPLOY=~/aaron-coach-deploy-wt bash ~/aaron-coach-pg/dev/scripts/local-preview.sh build ~/aaron-coach-pg v4
bash ~/aaron-coach-pg/dev/scripts/local-preview.sh up v4 aaron-seo-preview 18930   # http://127.0.0.1:18930/(只在 hello 本機)
bash ~/aaron-coach-pg/dev/scripts/local-preview.sh gzip aaron-seo-preview 18940    # Lighthouse 量測用
AARON_DEPLOY=~/aaron-coach-deploy-wt bash ~/aaron-coach-pg/dev/scripts/local-preview.sh smoke aaron-seo-preview
```

## 7. 登入後頁面驗證(預覽環境,不輸入任何密碼)

用預覽容器**自己的**(每次 `up` 隨機產生、與正式站無關)JWT_SECRET 在容器內簽一張 1 小時測試 token(副本資料庫的
管理員 user 2 與一般會員 user 12),Playwright 帶 cookie 逛頁面;寫入類 API(POST/PUT/PATCH/DELETE)一律在瀏覽器端攔下回 204。
- 會員:/dashboard /member /notifications /chat /notes /my-bookings(桌機 + 手機)— 全部正常渲染、無 pageerror
- 管理員:/admin /admin/courses /admin/articles /admin/notes /admin/google-calendar /admin/users /admin/articles/new /admin/courses/4/edit — 同上
- 後台重套件的 lazy chunk(NoteBlockEditor、AdminGoogleCalendar、ArticleEditor、CourseEditor、MemberCenter、NotesWorkspace)在瀏覽器 `import()` 全部成功
- 測試中途碰到 API 限流(同一 IP 100 次/分)出現 429 → 等一分鐘重測通過,屬測試節奏問題
