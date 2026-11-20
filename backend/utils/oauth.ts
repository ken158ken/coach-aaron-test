/**
 * OAuth 共用工具
 *
 * 提供社交登入流程中共用的功能：
 * - JWT Token 產生與 Cookie 設定
 * - 使用者查找與建立
 * - 社交帳號關聯管理
 *
 * @module utils/oauth
 */

import jwt from "jsonwebtoken";
import { Response } from "express";
import { db } from "../db/index.js";
import { logger } from "./logger.js";

/**
 * OAuth Exchange — 使用最小 JWT（僅含 userId）取代 in-memory Map
 *
 * Vercel Serverless 無狀態，in-memory 資料無法跨 instance 共享。
 * 改用極短 JWT（~150 chars），僅包含 userId + purpose，
 * exchange 端點再從資料庫查詢完整使用者資料。
 */

/**
 * 產生最小 OAuth exchange token（僅含 userId）
 *
 * @param userId - 使用者 ID
 * @returns 短 JWT（~150 字元）
 */
export function generateExchangeCode(userId: number): string {
  return jwt.sign({ sub: userId, p: "ox" }, process.env.JWT_SECRET || "", {
    expiresIn: "60s",
  });
}

/**
 * 驗證並解析 exchange token，回傳 userId
 *
 * @param token - exchange JWT
 * @returns userId 或 null
 */
export function verifyExchangeToken(token: string): number | null {
  try {
    const decoded = jwt.verify(
      token,
      process.env.JWT_SECRET || "",
    ) as unknown as { sub: number; p: string };
    if (decoded.p !== "ox") return null;
    return decoded.sub;
  } catch {
    return null;
  }
}

/**
 * 社交帳號個人資料介面
 */
export interface SocialProfile {
  provider: "google" | "line";
  providerUserId: string;
  email?: string;
  displayName?: string;
  avatarUrl?: string;
  // Google 專用
  googleGivenName?: string;
  googleFamilyName?: string;
  googleLocale?: string;
  googleEmailVerified?: boolean;
  googleHd?: string;
  // LINE 專用
  lineStatusMessage?: string;
  linePictureUrl?: string;
  // Token
  accessToken?: string;
  refreshToken?: string;
  tokenExpiresAt?: string;
  idToken?: string;
  // 原始資料
  rawProfile?: Record<string, unknown>;
}

/**
 * 設定 JWT Cookie 並回傳使用者資訊
 *
 * @param res - Express Response
 * @param user - 使用者資料
 * @param isAdmin - 是否為管理員
 */
export function setAuthCookie(
  res: Response,
  user: {
    user_id: number;
    username: string;
    email: string;
    display_name: string;
    avatar_url?: string;
    avatar_base64?: string;
    sex?: boolean;
  },
  isAdmin: boolean,
): void {
  const token = jwt.sign(
    {
      userId: user.user_id,
      username: user.username,
      email: user.email,
      displayName: user.display_name,
      sex: user.sex,
      isAdmin,
    },
    process.env.JWT_SECRET || "",
    { expiresIn: "7d" },
  );

  const cookieOptions: import("express").CookieOptions = {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: process.env.NODE_ENV === "production" ? "lax" : "strict",
    maxAge: 7 * 24 * 60 * 60 * 1000,
    path: "/",
  };

  if (process.env.COOKIE_DOMAIN) {
    cookieOptions.domain = process.env.COOKIE_DOMAIN;
  }

  res.cookie("token", token, cookieOptions);
}

/**
 * 檢查使用者是否為管理員
 *
 * @param email - 使用者 Email
 * @returns 是否為管理員
 */
export async function checkIsAdmin(email: string): Promise<boolean> {
  try {
    // 舊程式 `.single()` 不看 error:0 列 / 多列 / 失敗 都 = false(失敗由下面的 catch 接)
    const data = await db.maybeOne(
      `SELECT * FROM admin_whitelist WHERE email = $1 AND is_active = true`,
      [email ?? null],
    );
    return !!data;
  } catch {
    return false;
  }
}

/**
 * 透過社交帳號查找已綁定的使用者
 *
 * @param provider - 提供者名稱 ('google' | 'line')
 * @param providerUserId - 提供者的使用者 ID
 * @returns 關聯的使用者資料，或 null
 */
export async function findUserBySocialAccount(
  provider: string,
  providerUserId: string,
): Promise<Record<string, unknown> | null> {
  try {
    // 舊程式兩條 `.single()` 都不看 error:查不到 / 失敗 = null(失敗由下面的 catch 接)
    const socialAccount = await db.maybeOne<{ user_id: number }>(
      `SELECT user_id FROM user_social_accounts WHERE provider = $1 AND provider_user_id = $2`,
      [provider ?? null, providerUserId ?? null],
    );

    if (!socialAccount) return null;

    const user = await db.maybeOne(
      `SELECT * FROM users WHERE user_id = $1 AND is_active = true AND deleted_at IS NULL`,
      [socialAccount.user_id],
    );

    return user;
  } catch {
    return null;
  }
}

/**
 * 透過 Email 查找使用者
 *
 * @param email - 電子郵件
 * @returns 使用者資料，或 null
 */
export async function findUserByEmail(
  email: string,
): Promise<Record<string, unknown> | null> {
  try {
    const data = await db.maybeOne(
      `SELECT * FROM users WHERE email = $1 AND is_active = true AND deleted_at IS NULL`,
      [email ?? null],
    );
    return data;
  } catch {
    return null;
  }
}

/**
 * 建立新使用者（社交登入）
 *
 * @param profile - 社交帳號個人資料
 * @returns 新建立的使用者，或 null
 */
export async function createUserFromSocial(
  profile: SocialProfile,
): Promise<Record<string, unknown> | null> {
  try {
    const username =
      profile.displayName ||
      profile.email?.split("@")[0] ||
      `user_${Date.now()}`;

    let data: Record<string, unknown>;
    try {
      data = await db.one(
        `INSERT INTO users (username, email, password_hash, display_name, avatar_url, email_verified, auth_provider)
         VALUES ($1, $2, $3, $4, $5, $6, $7)
         RETURNING *`,
        [
          username,
          profile.email ||
            `${profile.provider}_${profile.providerUserId}@oauth.local`,
          "", // 社交登入不需要密碼
          profile.displayName || username,
          profile.avatarUrl || null,
          // 註：users.sex 欄位已於 migration 025 移除，這裡不可再帶（會 42703 導致註冊失敗）
          profile.provider === "google" && profile.googleEmailVerified === true,
          profile.provider,
        ],
      );
    } catch (error) {
      logger.error("建立社交使用者失敗", error as Error, {
        provider: profile.provider,
        email: profile.email,
      });
      return null;
    }

    // 為新使用者建立所有課程的售價可見性記錄（預設 false）
    if (data?.user_id) {
      try {
        const allCourses = await db.many<{ course_id: number }>(`SELECT course_id FROM courses WHERE deleted_at IS NULL`);

        if (allCourses && allCourses.length > 0) {
          const rows = allCourses.map((c: { course_id: number }) => ({
            user_id: data.user_id,
            course_id: c.course_id,
            show_price: false,
          }));
          await db.query(
            `INSERT INTO user_course_price_visibility (user_id, course_id, show_price)
             SELECT user_id, course_id, show_price
               FROM json_populate_recordset(null::user_course_price_visibility, $1::json)
             ON CONFLICT (user_id, course_id) DO UPDATE
               SET user_id = EXCLUDED.user_id, course_id = EXCLUDED.course_id, show_price = EXCLUDED.show_price`,
            [db.json(rows)],
          );
        }
      } catch (visErr) {
        logger.error("建立售價可見性記錄失敗（OAuth）", visErr as Error);
      }
    }

    return data;
  } catch (err) {
    logger.error("建立社交使用者例外", err as Error);
    return null;
  }
}

/**
 * 建立或更新社交帳號綁定記錄
 *
 * @param userId - 使用者 ID
 * @param profile - 社交帳號個人資料
 */
export async function upsertSocialAccount(
  userId: number,
  profile: SocialProfile,
): Promise<void> {
  try {
    const record = {
      user_id: userId,
      provider: profile.provider,
      provider_user_id: profile.providerUserId,
      provider_email: profile.email || null,
      provider_display_name: profile.displayName || null,
      provider_avatar_url: profile.avatarUrl || null,
      // Google 專用
      google_given_name: profile.googleGivenName || null,
      google_family_name: profile.googleFamilyName || null,
      google_locale: profile.googleLocale || null,
      google_email_verified: profile.googleEmailVerified ?? null,
      google_hd: profile.googleHd || null,
      // LINE 專用
      line_status_message: profile.lineStatusMessage || null,
      line_picture_url: profile.linePictureUrl || null,
      // Token
      access_token: profile.accessToken || null,
      refresh_token: profile.refreshToken || null,
      token_expires_at: profile.tokenExpiresAt || null,
      id_token: profile.idToken || null,
      // 原始資料
      raw_profile: profile.rawProfile || null,
      // 更新登入時間
      last_login_at: new Date().toISOString(),
    };

    // .upsert(record, { onConflict: "user_id,provider" }):DO UPDATE SET = record 給的每一欄(規範 §6.3)
    try {
      await db.query(
        `INSERT INTO user_social_accounts (
           user_id, provider, provider_user_id, provider_email, provider_display_name, provider_avatar_url,
           google_given_name, google_family_name, google_locale, google_email_verified, google_hd,
           line_status_message, line_picture_url,
           access_token, refresh_token, token_expires_at, id_token,
           raw_profile, last_login_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18::jsonb, $19)
         ON CONFLICT (user_id, provider) DO UPDATE SET
           user_id = EXCLUDED.user_id, provider = EXCLUDED.provider, provider_user_id = EXCLUDED.provider_user_id,
           provider_email = EXCLUDED.provider_email, provider_display_name = EXCLUDED.provider_display_name,
           provider_avatar_url = EXCLUDED.provider_avatar_url,
           google_given_name = EXCLUDED.google_given_name, google_family_name = EXCLUDED.google_family_name,
           google_locale = EXCLUDED.google_locale, google_email_verified = EXCLUDED.google_email_verified,
           google_hd = EXCLUDED.google_hd,
           line_status_message = EXCLUDED.line_status_message, line_picture_url = EXCLUDED.line_picture_url,
           access_token = EXCLUDED.access_token, refresh_token = EXCLUDED.refresh_token,
           token_expires_at = EXCLUDED.token_expires_at, id_token = EXCLUDED.id_token,
           raw_profile = EXCLUDED.raw_profile, last_login_at = EXCLUDED.last_login_at`,
        [
          record.user_id, record.provider, record.provider_user_id, record.provider_email,
          record.provider_display_name, record.provider_avatar_url,
          record.google_given_name, record.google_family_name, record.google_locale,
          record.google_email_verified, record.google_hd,
          record.line_status_message, record.line_picture_url,
          record.access_token, record.refresh_token, record.token_expires_at, record.id_token,
          record.raw_profile === null ? null : db.json(record.raw_profile),
          record.last_login_at,
        ],
      );
    } catch (error) {
      logger.error("Upsert 社交帳號失敗", error as Error, {
        userId,
        provider: profile.provider,
      });
    }
  } catch (err) {
    logger.error("Upsert 社交帳號例外", err as Error);
  }
}

/**
 * 更新使用者的 auth_provider 欄位
 *
 * @param userId - 使用者 ID
 * @param provider - 新的認證提供者
 */
export async function updateAuthProvider(
  userId: number,
  provider: string,
): Promise<void> {
  try {
    // 查詢該使用者已綁定的社交帳號數量
    // 舊程式兩條都不看 error:失敗 = 0 個社群帳號 / 沒有使用者資料
    const socialAccounts = await db
      .many<{ provider: string }>(`SELECT provider FROM user_social_accounts WHERE user_id = $1`, [userId])
      .catch(() => null);

    const user = await db
      .maybeOne<{ password_hash: string | null; auth_provider: string | null }>(
        `SELECT password_hash, auth_provider FROM users WHERE user_id = $1`,
        [userId],
      )
      .catch(() => null);

    let authProvider = provider;
    const hasPassword = user?.password_hash && user.password_hash.length > 0;
    const socialCount = socialAccounts?.length || 0;

    // 如果有密碼且有社交帳號，或者有多個社交帳號，設為 'multiple'
    if ((hasPassword && socialCount > 0) || socialCount > 1) {
      authProvider = "multiple";
    }

    await db.query(`UPDATE users SET auth_provider = $2 WHERE user_id = $1`, [userId, authProvider]);
  } catch (err) {
    logger.error("更新 auth_provider 失敗", err as Error, { userId });
  }
}

/**
 * 完整的社交登入處理流程
 *
 * 1. 查找已綁定的社交帳號
 * 2. 如有，更新社交資料並登入
 * 3. 如無，查找相同 Email 的使用者
 * 4. 如有相同 Email，綁定並登入
 * 5. 如無，建立新使用者 + 社交帳號
 *
 * @param res - Express Response
 * @param profile - 社交帳號資料
 * @param frontendUrl - 前端 URL（登入後重導向）
 */
export async function handleSocialLogin(
  res: Response,
  profile: SocialProfile,
  frontendUrl: string,
): Promise<void> {
  try {
    // Step 1: 查找已綁定的社交帳號
    let user = await findUserBySocialAccount(
      profile.provider,
      profile.providerUserId,
    );

    if (user) {
      // 已綁定的帳號 → 更新社交資料並登入
      logger.info("社交登入 - 已綁定使用者", {
        provider: profile.provider,
        userId: user.user_id,
      });

      await upsertSocialAccount(user.user_id as number, profile);
      // 舊程式不看 error:更新失敗不影響登入
      await db
        .query(`UPDATE users SET last_login_at = $2 WHERE user_id = $1`, [user.user_id, new Date().toISOString()])
        .catch(() => undefined);
    } else if (profile.email) {
      // Step 2: 尋找相同 Email 的使用者
      user = await findUserByEmail(profile.email);

      if (user) {
        // 只有「provider 已驗證該 email 擁有權」才自動綁定到現有帳號，
        // 否則等於讓任何能在 provider 端填入他人 email 的人接管既有帳號。
        // Google：以 email_verified claim 為準；其他 provider 保守起見不自動綁定。
        const emailVerifiedByProvider =
          profile.provider === "google" && profile.googleEmailVerified === true;

        if (!emailVerifiedByProvider) {
          logger.warn("社交登入 - 拒絕未驗證 email 的自動綁定", {
            provider: profile.provider,
            email: profile.email,
          });
          res.redirect(`${frontendUrl}/login?error=email_not_verified`);
          return;
        }

        // 相同 Email 且已驗證 → 自動綁定
        logger.info("社交登入 - 自動綁定至現有帳號", {
          provider: profile.provider,
          userId: user.user_id,
          email: profile.email,
        });

        await upsertSocialAccount(user.user_id as number, profile);
        await updateAuthProvider(user.user_id as number, profile.provider);
        // 舊程式不看 error:更新失敗不影響登入
        await db
          .query(`UPDATE users SET last_login_at = $2 WHERE user_id = $1`, [user.user_id, new Date().toISOString()])
          .catch(() => undefined);
      }
    }

    if (!user) {
      // Step 3: 建立新使用者
      logger.info("社交登入 - 建立新使用者", {
        provider: profile.provider,
        email: profile.email,
      });

      user = await createUserFromSocial(profile);
      if (!user) {
        logger.error("社交登入 - 建立使用者失敗");
        res.redirect(`${frontendUrl}/login?error=create_failed`);
        return;
      }

      await upsertSocialAccount(user.user_id as number, profile);
    }

    // Step 4: 產生最小 exchange JWT（僅含 userId，~150 字元）並重導向至前端
    // Vercel Serverless 無狀態，不能用 in-memory Map，改用極短 JWT
    const exchangeToken = generateExchangeCode(user.user_id as number);

    logger.info("社交登入成功 - 產生 exchange token", {
      provider: profile.provider,
      userId: user.user_id,
      email: user.email,
    });

    const redirectUrl = `${frontendUrl}/login?auth_code=${exchangeToken}&provider=${encodeURIComponent(profile.provider)}`;
    res.redirect(redirectUrl);
  } catch (err) {
    logger.error("社交登入處理失敗", err as Error, {
      provider: profile.provider,
    });
    res.redirect(`${frontendUrl}/login?error=server_error`);
  }
}
