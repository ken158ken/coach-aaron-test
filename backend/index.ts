/**
 * Coach Aaron Backend Server
 * Express + TypeScript + PostgreSQL(純 PG;plans/66)
 *
 * @module index
 */

// ⚠️ dotenv 必須在最頂部載入，確保所有 import 都能讀取環境變數
import dotenv from "dotenv";
dotenv.config();

import express, { Express, Request, Response, NextFunction } from "express";
import cors from "cors";
import cookieParser from "cookie-parser";
import { registerRoutes } from "./routes/index.js";
import { validateEnv } from "./utils/env.js";
import { logger } from "./utils/logger.js";
import {
  sanitizeInput,
  detectSuspiciousRequest,
} from "./middleware/sanitize.js";
import { apiLimiter } from "./middleware/rateLimiter.js";
import { createMediaHandler } from "./storage/mediaHttp.js";

/**
 * 驗證並取得環境變數
 */
const env = validateEnv();

const app: Express = express();
const PORT: number = env.PORT;

/**
 * 允許的 CORS origins
 */
const allowedOrigins: string[] = [
  "http://localhost:5173",
  "http://localhost:3000",
  env.FRONTEND_URL || "",
  "https://coach-aaron-test.vercel.app", // 生產環境域名
].filter(Boolean);

/**
 * 本專案自己的 Vercel 網域（正式 + preview 部署）。
 * preview URL 形如 `coach-aaron-test-<hash>-<scope>.vercel.app`。
 * 只認 `coach-aaron` 前綴，避免放行任何第三方 `*.vercel.app`（帶 credentials 尤其危險）。
 */
const isOwnVercelOrigin = (origin: string): boolean =>
  /^https:\/\/coach-aaron[a-z0-9-]*\.vercel\.app$/.test(origin);

/**
 * Middleware 設定
 */

// 信任 proxy（Vercel 環境需要）
app.set("trust proxy", 1);

// 公開檔供應 /media/<公開 bucket>/<路徑>(取代 Supabase Storage 公開網址;storage/mediaHttp.ts)。
// 掛在 CORS / body parser / 限流之前:純靜態檔、只有 GET / HEAD。正式環境由部署 adapter 直接掛同一支(見 docs/檔案儲存.md)。
app.use("/media", createMediaHandler());

// CORS 設定
app.use(
  cors({
    origin: (
      origin: string | undefined,
      callback: (err: Error | null, allow?: boolean) => void,
    ) => {
      // 允許沒有 origin 的請求（如 Postman、伺服器端請求）
      if (!origin) return callback(null, true);

      // 只允許本專案自己的 Vercel 網域（正式 + preview），不放行任意 *.vercel.app
      if (isOwnVercelOrigin(origin)) {
        return callback(null, true);
      }

      if (allowedOrigins.includes(origin)) {
        callback(null, true);
      } else {
        logger.warn("CORS 拒絕來源", { origin });
        // 不允許的來源：靜默不反射 ACAO（回 false），不要 throw 造成 500
        logger.warn("CORS 拒絕來源", { origin });
        callback(null, false);
      }
    },
    credentials: true,
  }),
);

app.use(express.json({ limit: "10mb" }));
app.use(cookieParser());

// 安全性回應標頭（手寫，避免額外相依；涵蓋常見 OWASP 建議）
app.use((_req, res, next) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "SAMEORIGIN");
  res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
  res.setHeader("X-XSS-Protection", "0"); // 現代瀏覽器已棄用，明確關閉舊式過濾器
  res.setHeader(
    "Permissions-Policy",
    "geolocation=(), microphone=(), camera=(), payment=()",
  );
  // API 是 JSON，不該被收錄成搜尋結果；但 robots.txt 不能再 Disallow /api/
  // （Googlebot 算繪頁面時要能抓公開 API，否則頁面 hydrate 後拿不到資料，
  //  2026-12 Search Console 22 頁因此被判 noindex）→ 改用標頭排除收錄。
  res.setHeader("X-Robots-Tag", "noindex");
  // 這是 API 伺服器（前端由 Vercel 靜態 + SSR 提供），HSTS 交給 Vercel；
  // 此處只補 API 回應該有的保護標頭
  next();
});

// 安全性中介軟體
app.use(sanitizeInput);
app.use(detectSuspiciousRequest);

// 全域 Rate Limiting（較寬鬆）
app.use("/api", apiLimiter);

// 所有 /api/* 路由集中掛載（見 routes/index.ts）
registerRoutes(app);

/**
 * 健康檢查端點
 */
app.get("/api/health", (_req: Request, res: Response) => {
  res.json({
    status: "ok",
    timestamp: new Date().toISOString(),
    environment: env.NODE_ENV,
    version: "1.1.0-oauth",
    routes: [
      "/api/auth",
      "/api/auth/google",
      "/api/auth/line",
      "/api/courses",
      "/api/videos",
      "/api/articles",
      "/api/landing",
    ],
  });
});

/**
 * 全域錯誤處理
 */
app.use((err: Error, req: Request, res: Response, _next: NextFunction) => {
  logger.error("伺服器錯誤", err, {
    path: req.path,
    method: req.method,
    ip: req.ip,
  });

  res.status(500).json({
    error:
      env.NODE_ENV === "production" ? "伺服器錯誤，請稍後再試" : err.message,
  });
});

/**
 * 404 路由處理
 */
app.use((req: Request, res: Response) => {
  logger.warn("404 找不到路由", {
    path: req.path,
    method: req.method,
  });
  res.status(404).json({ error: "找不到該路由" });
});

/**
 * 伺服器啟動
 * Vercel serverless 環境會匯出 app，本地環境則啟動伺服器
 */
if (!process.env.VERCEL) {
  // 本地開發環境
  app.listen(PORT, () => {
    logger.info("🚀 伺服器啟動成功", {
      port: PORT,
      environment: env.NODE_ENV,
      corsOrigins: allowedOrigins,
    });
  });
}

// Vercel serverless 環境和本地都匯出 app
export default app;
