/**
 * 搜尋路由
 * @module routes/search
 * @description 全站內容搜尋 API
 */

import { Router, Request, Response } from "express";
import { db, likePattern } from "../db/index.js";
import { sanitizeSearchQuery, logSecurityEvent } from "../utils/sanitizer.js";

const router = Router();

interface SearchResult {
  id: string | number;
  type: "course" | "article" | "comment" | "review";
  title: string;
  description?: string;
  thumbnail?: string;
  url: string;
  highlight?: string;
}

/**
 * 全站搜尋
 * GET /api/search?q=關鍵字
 */
router.get("/", async (req: Request, res: Response): Promise<void> => {
  try {
    const rawQuery = req.query.q as string;
    if (!rawQuery || rawQuery.trim().length === 0) {
      res.json({ results: [], total: 0 });
      return;
    }

    // 輸入消毒
    const query = sanitizeSearchQuery(rawQuery);
    if (query.length < 2) {
      res.json({ results: [], total: 0 });
      return;
    }

    const results: SearchResult[] = [];

    // KD-01:原程式查不存在的欄位(courses.id/title…、articles.id/title…)→ 錯誤被吞、永遠空結果。
    // 改成真實欄位;回應的 JSON 鍵維持原程式組出來的形狀。
    // 只搜「公開頁面本來就看得到的」資料(同 GET /api/courses、/api/articles、評價 / 留言列表的過濾條件),
    // 避免修好之後反而把草稿 / 已刪除 / 隱藏的內容露出來。原本無 order → 加主鍵排序讓結果穩定。
    const pattern = likePattern(query);

    // 搜尋課程
    const courses = await db.many<{
      course_id: number;
      course_title: string;
      course_description: string | null;
      course_thumbnail_url: string | null;
    }>(
      `SELECT course_id, course_title, course_description, course_thumbnail_url
         FROM courses
        WHERE status = 'published' AND deleted_at IS NULL
          AND (course_title ILIKE $1 OR course_description ILIKE $1)
        ORDER BY course_id ASC
        LIMIT 5`,
      [pattern],
    );

    for (const course of courses) {
      results.push({
        id: course.course_id,
        type: "course",
        title: course.course_title,
        description: course.course_description?.substring(0, 100) + "...",
        thumbnail: course.course_thumbnail_url as string,
        url: `/courses/${course.course_id}`,
      });
    }

    // 搜尋文章
    const articles = await db.many<{
      article_id: number;
      article_title: string;
      article_description: string | null;
      article_slug: string | null;
      article_thumbnail_url: string | null;
    }>(
      `SELECT article_id, article_title, article_description, article_slug, article_thumbnail_url
         FROM articles
        WHERE status = 'published' AND deleted_at IS NULL
          AND (article_title ILIKE $1 OR article_content ILIKE $1 OR article_description ILIKE $1)
        ORDER BY article_id ASC
        LIMIT 5`,
      [pattern],
    );

    for (const article of articles) {
      results.push({
        id: article.article_id,
        type: "article",
        title: article.article_title,
        description: article.article_description?.substring(0, 100) + "...",
        thumbnail: article.article_thumbnail_url as string,
        url: `/articles/${article.article_slug}`,
      });
    }

    // 搜尋課程評價(courses 是多對一 → 物件,不是陣列)
    const reviews = await db.many<{
      review_id: number;
      comment: string | null;
      rating: number;
      course_id: number;
      courses: { course_title: string } | null;
    }>(
      `SELECT r.review_id, r.comment, r.rating, r.course_id,
              (SELECT to_jsonb(x) FROM (
                 SELECT courses.course_title FROM courses WHERE courses.course_id = r.course_id
               ) x) AS courses
         FROM course_reviews r
        WHERE r.comment ILIKE $1
          AND r.is_visible = true AND r.deleted_at IS NULL
          AND EXISTS (SELECT 1 FROM courses c
                       WHERE c.course_id = r.course_id AND c.status = 'published' AND c.deleted_at IS NULL)
        ORDER BY r.review_id ASC
        LIMIT 5`,
      [pattern],
    );

    for (const review of reviews) {
      const courseTitle = review.courses?.course_title || "課程";
      results.push({
        id: review.review_id,
        type: "review",
        title: `課程評價: ${courseTitle}`,
        description: review.comment?.substring(0, 100) + "...",
        url: `/courses/${review.course_id}`,
        highlight: `⭐ ${review.rating}/5`,
      });
    }

    // 搜尋文章留言(articles 是多對一 → 物件)
    const comments = await db.many<{
      comment_id: number;
      content: string;
      article_id: number;
      articles: { article_title: string; article_slug: string | null } | null;
    }>(
      `SELECT ac.comment_id, ac.content, ac.article_id,
              (SELECT to_jsonb(x) FROM (
                 SELECT articles.article_title, articles.article_slug FROM articles WHERE articles.article_id = ac.article_id
               ) x) AS articles
         FROM article_comments ac
        WHERE ac.content ILIKE $1
          AND ac.is_visible = true AND ac.deleted_at IS NULL
          AND EXISTS (SELECT 1 FROM articles a
                       WHERE a.article_id = ac.article_id AND a.status = 'published' AND a.deleted_at IS NULL)
        ORDER BY ac.comment_id ASC
        LIMIT 5`,
      [pattern],
    );

    for (const comment of comments) {
      const articleInfo = comment.articles;
      results.push({
        id: comment.comment_id,
        type: "comment",
        title: `文章留言: ${articleInfo?.article_title || "文章"}`,
        description: comment.content?.substring(0, 100) + "...",
        url: `/articles/${articleInfo?.article_slug || comment.article_id}`,
      });
    }

    // 記錄搜尋
    logSecurityEvent("SEARCH", {
      query: query,
      resultsCount: results.length,
      ip: req.ip,
    });

    res.json({
      results,
      total: results.length,
      query: query,
    });
  } catch (error) {
    console.error("搜尋失敗:", error);
    res.status(500).json({ error: "搜尋失敗" });
  }
});

export default router;
