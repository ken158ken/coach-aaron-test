/**
 * 環境變數驗證與型別安全
 *
 * 確保所有必要的環境變數都已設定且格式正確。
 *
 * @module utils/env
 */

import { logger } from "./logger.js";

/**
 * 環境變數介面
 */
export interface EnvConfig {
  // 資料庫(純 PostgreSQL;aaron_app 角色)與檔案根目錄(plans/66 §A.7)
  DATABASE_URL: string;
  MEDIA_ROOT: string;

  // JWT
  JWT_SECRET: string;

  // Server
  PORT: number;
  NODE_ENV: "development" | "production" | "test";

  // CORS
  FRONTEND_URL?: string;

  // OAuth (optional)
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;
  LINE_CHANNEL_ID?: string;
  LINE_CHANNEL_SECRET?: string;
  OAUTH_CALLBACK_BASE_URL?: string;
}

/**
 * 驗證 URL 格式
 */
const isValidUrl = (url: string): boolean => {
  try {
    new URL(url);
    return true;
  } catch {
    return false;
  }
};

/**
 * 驗證並解析環境變數
 */
export const validateEnv = (): EnvConfig => {
  const errors: string[] = [];

  // 必要的環境變數
  const required = {
    DATABASE_URL: process.env.DATABASE_URL,
    MEDIA_ROOT: process.env.MEDIA_ROOT,
    JWT_SECRET: process.env.JWT_SECRET,
  };

  // 檢查必要變數
  Object.entries(required).forEach(([key, value]) => {
    if (!value) {
      errors.push(`❌ 缺少必要環境變數: ${key}`);
    }
  });

  // 格式驗證(值本身含密碼 → 錯誤訊息不印值)
  if (required.DATABASE_URL && !/^postgres(ql)?:\/\//.test(required.DATABASE_URL)) {
    errors.push("❌ DATABASE_URL 格式錯誤(要 postgres://…)");
  }
  if (required.MEDIA_ROOT && !required.MEDIA_ROOT.startsWith("/")) {
    errors.push(`❌ MEDIA_ROOT 必須是絕對路徑: ${required.MEDIA_ROOT}`);
  }
  if (process.env.PUBLIC_MEDIA_BASE && !isValidUrl(process.env.PUBLIC_MEDIA_BASE)) {
    errors.push(`❌ PUBLIC_MEDIA_BASE 格式錯誤: ${process.env.PUBLIC_MEDIA_BASE}`);
  }

  if (process.env.FRONTEND_URL && !isValidUrl(process.env.FRONTEND_URL)) {
    errors.push(`❌ FRONTEND_URL 格式錯誤: ${process.env.FRONTEND_URL}`);
  }

  // JWT_SECRET 長度檢查
  if (required.JWT_SECRET && required.JWT_SECRET.length < 32) {
    errors.push(`❌ JWT_SECRET 長度不足（至少 32 字元）`);
  }

  // 如果有錯誤，拋出異常
  if (errors.length > 0) {
    errors.forEach((error) => logger.error(error));
    logger.error("請檢查 .env 檔案或環境變數設定");
    throw new Error("環境變數驗證失敗");
  }

  // 返回型別安全的環境變數
  const config: EnvConfig = {
    DATABASE_URL: required.DATABASE_URL!,
    MEDIA_ROOT: required.MEDIA_ROOT!,
    JWT_SECRET: required.JWT_SECRET!,
    PORT: parseInt(process.env.PORT || "5000", 10),
    NODE_ENV: (process.env.NODE_ENV as EnvConfig["NODE_ENV"]) || "development",
    FRONTEND_URL: process.env.FRONTEND_URL,
  };

  // 記錄成功訊息
  const hasGoogle = !!(
    process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET
  );
  const hasLine = !!(
    process.env.LINE_CHANNEL_ID && process.env.LINE_CHANNEL_SECRET
  );

  logger.info("✅ 環境變數驗證通過", {
    port: config.PORT,
    environment: config.NODE_ENV,
    mediaRoot: config.MEDIA_ROOT,
    oauth: {
      google: hasGoogle ? "已設定" : "未設定",
      line: hasLine ? "已設定" : "未設定",
    },
  });

  return config;
};
