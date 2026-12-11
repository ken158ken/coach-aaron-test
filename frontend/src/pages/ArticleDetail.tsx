/**
 * ArticleDetail 頁面 - 文章詳細內容
 * @module pages/ArticleDetail
 * @security 實施前端輸入消毒與驗證
 */

import React, { useState, useEffect, useCallback, useRef } from "react";
import { useParams, Link } from "react-router-dom";
import { motion, useScroll, useSpring, useTransform } from "framer-motion";
import { articleService } from "@/services/content/article.service";
import { courseService } from "@/services/content/course.service";
import { useAuth } from "@/context";
import { useSafeInput, useRatingInput, renderSafeContent, useMediaQuery } from "@/hooks";
import { sanitizeHtml } from "@/utils/sanitizeHtml";
import { useLocalize } from "@/hooks/useLocalize";
import { useLanguage } from "@/context/LanguageContext";
import { Loading } from "@/components/ui";
import StarRating from "@/components/ui/feedback/StarRating";
import { SEOHead } from "@/components/seo";
import { QuickAnswer, KeyPoints, FaqSection } from "@/components/seo/AnswerBlocks";
import { RelatedArticles } from "@/components/articles/RelatedArticles";
import { getInitialData } from "@/ssr/initialData";
import { dataKeys } from "@/ssr/routeData";
import type { Article, ArticleComment, ArticleRating, Course } from "@/types";
import { mediaSrcSet } from "@/lib/imageUrl";

const ArticleDetail: React.FC = () => {
  const { slug } = useParams<{ slug: string }>();
  const { user, isAuthenticated } = useAuth();
  const { t, language } = useLanguage();
  const { loc, pickList, catLabel } = useLocalize();

  // ── SSR 預抓資料 ──
  // 伺服器端與 hydrate 時讀到同一份資料 → 初始 render 樹一致，不會 mismatch。
  // key 帶 slug，client-side 換到別篇文章時不會誤用。
  const ssrArticle = slug
    ? getInitialData<Article>(dataKeys.article(slug))
    : undefined;
  const ssrPopular = getInitialData<{ articles?: Article[] }>(
    dataKeys.articlesPopular(),
  );

  const [article, setArticle] = useState<Article | null>(ssrArticle ?? null);
  const [comments, setComments] = useState<ArticleComment[]>([]);
  const [, setRatings] = useState<ArticleRating[]>([]);
  const [popularArticles, setPopularArticles] = useState<Article[]>(() => {
    if (!ssrArticle || !ssrPopular?.articles) return [];
    return ssrPopular.articles
      .filter((a) => a.article_id !== ssrArticle.article_id)
      .sort((a, b) => (b.view_count || 0) - (a.view_count || 0))
      .slice(0, 5);
  });
  /**
   * 延伸閱讀的候選池 —— 和 popularArticles 同一份資料來源
   * （SSR `articles:popular` / `/api/articles?limit=12`），但**不切 5 筆、
   * 不排除自己**，交給 RelatedArticles 自己挑，SSR 期就能輸出延伸閱讀。
   */
  const [articlePool, setArticlePool] = useState<Article[]>(
    () => ssrPopular?.articles ?? [],
  );
  /** 文末課程 CTA（article.related_course_id；client 端才抓，SSR 不要求） */
  const [relatedCourse, setRelatedCourse] = useState<Course | null>(null);
  const [loading, setLoading] = useState(!ssrArticle);
  /** 首次 fetch 時已有 SSR 資料 → 不要切回 loading，避免水合後閃一下骨架 */
  const skipFirstLoadingRef = useRef(Boolean(ssrArticle));
  /**
   * 這個 slug 已經有資料（SSR 預抓或先前成功載入）。
   * 之後的重抓若「暫時失敗」（網路、限流、以及 Googlebot 算繪時被 robots.txt
   * 擋掉 /api/）一律保留現有內容，不可切成錯誤頁 —— 錯誤頁會輸出 noindex，
   * 2026-12 Search Console 有 22 頁就是這樣被排除（URL 檢查：遭到 noindex 標記排除）。
   */
  const loadedSlugRef = useRef<string | null>(ssrArticle && slug ? slug : null);
  const [error, setError] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [replyingTo, setReplyingTo] = useState<number | null>(null);

  const { rating: userRating, setRating: setUserRating } = useRatingInput(0);

  // Tracing Beam — 閱讀進度金色發光線
  const contentRef = useRef<HTMLDivElement>(null);
  const { scrollYProgress } = useScroll({
    target: contentRef,
    offset: ["start center", "end center"],
  });
  const smoothProgress = useSpring(scrollYProgress, { stiffness: 200, damping: 30 });
  const beamHeightSmooth = useTransform(smoothProgress, [0, 1], ["0%", "100%"]);
  const dotTopSmooth = useTransform(smoothProgress, [0, 1], ["0%", "calc(100% - 12px)"]);
  // 減少動態：不要彈簧追趕的延遲動畫，進度線直接貼著捲動位置（仍保留閱讀進度資訊）
  const beamHeightRaw = useTransform(scrollYProgress, [0, 1], ["0%", "100%"]);
  const dotTopRaw = useTransform(scrollYProgress, [0, 1], ["0%", "calc(100% - 12px)"]);
  const reduceMotion = useMediaQuery("(prefers-reduced-motion: reduce)");
  const beamHeight = reduceMotion ? beamHeightRaw : beamHeightSmooth;
  const dotTop = reduceMotion ? dotTopRaw : dotTopSmooth;

  const {
    value: commentText,
    handleChange: handleCommentChange,
    validation: commentValidation,
    getSanitizedValue: getSanitizedComment,
    reset: resetComment,
  } = useSafeInput("", { maxLength: 2000, minLength: 1, allowNewlines: true, strictMode: true });

  const {
    value: replyText,
    handleChange: handleReplyChange,
    validation: replyValidation,
    getSanitizedValue: getSanitizedReply,
    reset: resetReply,
  } = useSafeInput("", { maxLength: 1000, minLength: 1, allowNewlines: true, strictMode: true });

  const fetchArticle = useCallback(async () => {
    if (!slug) return;
    try {
      if (!skipFirstLoadingRef.current) setLoading(true);
      setError("");
      const data = await articleService.getByIdentifier(slug);
      if (data) {
        setArticle(data);
        loadedSlugRef.current = slug;
        const [ratingsData, commentsData, popularData] = await Promise.all([
          articleService.getRatings(data.article_id),
          articleService.getComments(data.article_id),
          articleService.getAll({ limit: 12 }),
        ]);
        setRatings(ratingsData || []);
        setComments(commentsData || []);
        setArticlePool(popularData.articles || []);
        setPopularArticles(
          (popularData.articles || [])
            .filter((a) => a.article_id !== data.article_id)
            .sort((a, b) => (b.view_count || 0) - (a.view_count || 0))
            .slice(0, 5),
        );
        if (user) {
          const userRatingData = ratingsData?.find(
            (r: ArticleRating) => r.user_id === user.user_id,
          );
          if (userRatingData) setUserRating(userRatingData.rating);
        }
      } else {
        setError(t.articleDetailExtra.notFound);
      }
    } catch (err) {
      console.error("Failed to fetch article:", err);
      if (loadedSlugRef.current !== slug) setError(t.articleDetailExtra.loadFailed);
    } finally {
      setLoading(false);
      skipFirstLoadingRef.current = false;
    }
  }, [slug, user, t]);

  useEffect(() => { fetchArticle(); }, [fetchArticle]);

  // 文末課程 CTA：只有文章掛了 related_course_id 才抓，失敗就不顯示
  const relatedCourseId = article?.related_course_id ?? null;
  useEffect(() => {
    if (!relatedCourseId) {
      setRelatedCourse(null);
      return;
    }
    let cancelled = false;
    courseService
      .getById(Number(relatedCourseId))
      .then((data) => {
        if (!cancelled) setRelatedCourse(data ?? null);
      })
      .catch(() => {
        if (!cancelled) setRelatedCourse(null);
      });
    return () => {
      cancelled = true;
    };
  }, [relatedCourseId]);

  const handleRate = async (rating: number) => {
    if (!isAuthenticated || !article) return;
    try {
      await articleService.rateArticle(article.article_id, rating);
      setUserRating(rating);
      fetchArticle();
    } catch (err) {
      console.error("Failed to rate article:", err);
    }
  };

  const handleComment = async () => {
    if (!isAuthenticated || !article || !commentValidation.isValid) return;
    try {
      setSubmitting(true);
      await articleService.addComment(article.article_id, getSanitizedComment());
      resetComment();
      const commentsData = await articleService.getComments(article.article_id);
      setComments(commentsData || []);
    } catch (err) {
      console.error("Failed to add comment:", err);
    } finally {
      setSubmitting(false);
    }
  };

  const handleReply = async (parentId: number) => {
    if (!isAuthenticated || !article || !replyValidation.isValid) return;
    try {
      setSubmitting(true);
      await articleService.addComment(article.article_id, getSanitizedReply(), parentId);
      resetReply();
      setReplyingTo(null);
      const commentsData = await articleService.getComments(article.article_id);
      setComments(commentsData || []);
    } catch (err) {
      console.error("Failed to add reply:", err);
    } finally {
      setSubmitting(false);
    }
  };

  const formatDate = (dateString?: string) => {
    if (!dateString) return "";
    return new Date(dateString).toLocaleDateString(
      language === "en" ? "en-US" : "zh-TW",
      { year: "numeric", month: "long", day: "numeric" },
    );
  };

  const organizeComments = (flatComments: ArticleComment[]) => {
    const commentMap = new Map<number, ArticleComment & { replies: ArticleComment[] }>();
    const topLevel: (ArticleComment & { replies: ArticleComment[] })[] = [];
    flatComments.forEach((c) => commentMap.set(c.comment_id, { ...c, replies: [] }));
    flatComments.forEach((c) => {
      const node = commentMap.get(c.comment_id)!;
      if (c.parent_comment_id) {
        commentMap.get(c.parent_comment_id)?.replies.push(node);
      } else {
        topLevel.push(node);
      }
    });
    return topLevel;
  };

  const getAuthorName = (comment: ArticleComment) =>
    comment.author?.display_name ||
    comment.users?.display_name ||
    t.articleDetailExtra.defaultUser;

  const renderComment = (
    comment: ArticleComment & { replies?: ArticleComment[] },
    depth = 0,
  ) => {
    if (!comment.is_visible) return null;
    return (
      <div key={comment.comment_id} className={depth > 0 ? "ml-6 border-l border-white/10 pl-4" : ""}>
        <div className="bg-white/3 rounded-lg p-4 mb-3">
          <div className="flex items-center justify-between mb-2">
            <div className="flex items-center gap-2">
              <div className="w-7 h-7 rounded-full bg-white/5 flex items-center justify-center shrink-0">
                <span className="text-white/60 text-xs">{getAuthorName(comment).charAt(0)}</span>
              </div>
              <span className="text-white/80 text-sm">{getAuthorName(comment)}</span>
            </div>
            <span className="text-white/30 text-xs">{formatDate(comment.created_at)}</span>
          </div>
          <p className="text-white/60 text-sm whitespace-pre-wrap">{renderSafeContent(comment.content)}</p>
          {isAuthenticated && depth < 2 && (
            <button
              onClick={() => setReplyingTo(replyingTo === comment.comment_id ? null : comment.comment_id)}
              className="text-white/40 hover:text-white/70 text-xs mt-2 transition-colors"
            >
              {replyingTo === comment.comment_id ? t.article.cancelReply : t.article.reply}
            </button>
          )}
          {replyingTo === comment.comment_id && (
            <div className="mt-3 space-y-2">
              <textarea
                value={replyText}
                onChange={handleReplyChange}
                placeholder={t.article.shareThoughts}
                className={`w-full bg-transparent border rounded-lg px-3 py-2 text-white/80 text-sm focus:outline-none transition-colors resize-none ${
                  !replyValidation.isValid && replyText ? "border-red-500/50" : "border-white/10 focus:border-white/30"
                }`}
                rows={2}
                maxLength={1000}
              />
              <div className="flex justify-between items-center">
                <span className={`text-xs ${!replyValidation.isValid && replyText ? "text-red-400" : "text-white/30"}`}>
                  {!replyValidation.isValid && replyText ? replyValidation.errorMessage : `${replyValidation.charCount} / 1000`}
                </span>
                <button
                  onClick={() => handleReply(comment.comment_id)}
                  disabled={submitting || !replyValidation.isValid}
                  className="px-4 py-1 border border-white/20 text-white/60 text-xs hover:border-white/40 disabled:opacity-40 transition-colors"
                >
                  {submitting ? t.common.loading : t.article.submitReply}
                </button>
              </div>
            </div>
          )}
        </div>
        {comment.replies?.map((reply) => renderComment(reply, depth + 1))}
      </div>
    );
  };

  const articleObj = (article ?? {}) as unknown as Record<string, unknown>;
  const authorName =
    article?.author?.display_name || article?.users?.display_name || "Coach Aaron";

  /** 關鍵字：英文模式讀 article_keywords_en（逗號分隔字串），空值 fallback 中文 */
  const keywordList = loc(articleObj, "article_keywords")
    .split(",")
    .map((k) => k.trim())
    .filter(Boolean);

  // ── AEO 答案塊資料（全空時各元件自己 return null，不會留空區塊） ──
  const answerSummary = loc(articleObj, "answer_summary");
  const keyPointList = pickList(article?.key_points, article?.key_points_en);
  const faqList = pickList(article?.faq, article?.faq_en);

  /**
   * 「更新於」只在與發佈日**不同天**時才顯示。
   * 用 formatDate 後的字串比對（而非 ISO slice），避免 UTC 與 +08 的跨日誤判。
   */
  const publishedLabel = formatDate(article?.published_at || article?.created_at);
  const updatedLabel = formatDate(article?.updated_at);
  const showUpdated = Boolean(updatedLabel) && updatedLabel !== publishedLabel;

  // ── SEO ──
  // 必須在任何 early return 之前建立，否則 loading / error 狀態下
  // Helmet 收不到任何標籤，伺服器端就會輸出空 title（原本的 bug）。
  const seoTitle =
    loc(articleObj, "article_title") ||
    (slug ? slug.replace(/[-_]+/g, " ").trim() : t.article.pageLabel);
  const seoHead = (
    <SEOHead
      title={seoTitle}
      description={
        loc(articleObj, "article_description") || seoTitle
      }
      keywords={keywordList}
      image={article?.article_thumbnail_url}
      url={`/articles/${article?.article_slug || article?.article_id || slug || ""}`}
      type="article"
      // 只有真的拿到文章才輸出 Article JSON-LD，
      // 避免在 fallback 狀態下產生 headline 是 slug 的假結構化資料
      isArticle={Boolean(article)}
      noIndex={Boolean(error) || (!loading && !article)}
      publishedTime={article?.published_at || article?.created_at}
      modifiedTime={article?.updated_at}
      author={authorName}
      category={catLabel(article?.article_category)}
      // AEO：answer_summary → Article.abstract；faq → FAQPage JSON-LD
      abstract={answerSummary || undefined}
      faq={faqList.length > 0 ? faqList : undefined}
      breadcrumbs={[
        { name: t.article.pageLabel, url: "/articles" },
        {
          name: seoTitle,
          url: `/articles/${article?.article_slug || article?.article_id || slug || ""}`,
        },
      ]}
    />
  );

  if (loading) {
    return (
      <>
        {seoHead}
        <Loading text={t.common.loading} />
      </>
    );
  }

  if (error || !article) {
    return (
      <>
        {seoHead}
        <div className="min-h-screen bg-transparent flex items-center justify-center">
          <div className="text-center">
            <p className="text-white/50 mb-4">{error || t.article.noContent}</p>
            <Link to="/articles" className="text-[#d4d4d4] hover:underline">{t.article.backToList}</Link>
          </div>
        </div>
      </>
    );
  }

  const organizedComments = organizeComments(comments);

  return (
    <div className="min-h-screen bg-transparent relative">
      {seoHead}

      {/* ── Full-width Banner ── */}
      <div
        className={`banner-area relative w-full flex items-end pt-20${(article.article_banner_url || article.article_thumbnail_url) ? " hero-has-photo" : ""}`}
        style={{
          height: "clamp(280px, 55vw, 580px)",
          maskImage: "linear-gradient(to bottom, black 80%, transparent 100%)",
          WebkitMaskImage: "linear-gradient(to bottom, black 80%, transparent 100%)",
        }}
      >
        {/* Background — 有圖用圖，沒圖用 banner-fallback 動態背景 */}
        <div
          className={`absolute inset-0 -z-10${!(article.article_banner_url || article.article_thumbnail_url) ? " banner-fallback" : ""}`}
          style={
            (article.article_banner_url || article.article_thumbnail_url)
              ? {
                  background: `linear-gradient(to bottom, rgba(10,10,10,0.25), rgba(10,10,10,0.90)), url(${article.article_banner_url || article.article_thumbnail_url}) center/cover no-repeat`,
                }
              : undefined
          }
        />

        {/* Banner Content */}
        <div className="w-full px-6 sm:px-12 pb-10 sm:pb-14 relative z-10">
          <div className="max-w-300 mx-auto">
            {/* Breadcrumb */}
            <Link
              to="/articles"
              className="inline-block text-white/40 hover:text-white/70 text-xs sm:text-sm tracking-widest uppercase mb-4 transition-colors"
            >
              ← Knowledge
            </Link>

            {/* Category Tag */}
            {article.article_category && (
              <div className="mb-3 sm:mb-4">
                {/* 分類 → 主題頁（AEO 主題叢集的內部連結） */}
                <Link
                  to={`/articles/topic/${encodeURIComponent(article.article_category)}`}
                  className="inline-block px-3 py-1 border border-white/40 text-white text-xs tracking-[2px] uppercase hover:border-white transition-colors"
                >
                  {catLabel(article.article_category)}
                </Link>
              </div>
            )}

            {/* Title */}
            <h1 className="silver-heading text-3xl sm:text-5xl md:text-6xl font-black tracking-[2px] sm:tracking-[4px] mb-4 sm:mb-5 leading-tight">
              {loc(articleObj, "article_title")}
            </h1>

            {/* Meta */}
            <div className="flex flex-wrap gap-4 sm:gap-6 text-white/55 text-sm">
              <span>{authorName}</span>
              <span>{publishedLabel}</span>
              {showUpdated && (
                <span>
                  {t.answerBlocks.updatedAt} {updatedLabel}
                </span>
              )}
              {article.view_count > 0 && <span>{article.view_count} {t.article.views}</span>}
              {article.rating_count > 0 && (
                <span>★ {article.rating_average.toFixed(1)} ({article.rating_count} {t.article.ratings})</span>
              )}
              {article.is_featured && <span className="text-yellow-400">★ {t.article.featured}</span>}
            </div>
          </div>
        </div>
      </div>

      {/* ── Main Layout: 2fr / 1fr ── */}
      <div className="detail-body px-4 sm:px-6 lg:px-12 relative z-10 -mt-6 pb-20">
        <div className="max-w-300 mx-auto grid grid-cols-1 lg:grid-cols-[2fr_1fr] gap-8 lg:gap-12">

          {/* ── Left: Article Content ── */}
          <div ref={contentRef} className="relative space-y-10">
            {/* Tracing Beam — 左側閱讀進度金色發光線 */}
            <div className="hidden lg:block absolute -left-5 top-0 bottom-0 w-px pointer-events-none">
              {/* Track */}
              <div className="absolute inset-0 bg-white/8 rounded-full" />
              {/* Beam fill */}
              <motion.div
                className="absolute top-0 left-0 right-0 origin-top rounded-full"
                style={{
                  height: beamHeight,
                  background: "linear-gradient(to bottom, transparent, rgba(197,160,89,0.6) 40%, rgba(197,160,89,0.9) 60%, transparent)",
                }}
              />
              {/* Glowing dot */}
              <motion.div
                className="absolute -translate-x-1/2 left-1/2 w-2.5 h-2.5 rounded-full bg-luxe-gold"
                style={{
                  top: dotTop,
                  boxShadow: "0 0 8px 2px rgba(197,160,89,0.7)",
                }}
              />
            </div>

            {/* 快速回答（AEO）—— answer_summary 為空時完全不渲染 */}
            <QuickAnswer summary={answerSummary} />

            {/* Article Body */}
            <section className="bg-white/2 border border-white/5 rounded-lg p-6 sm:p-10">
              <div
                className="prose max-w-none"
                dangerouslySetInnerHTML={{
                  __html: sanitizeHtml(loc(articleObj, "article_content")) || `<p>${t.article.noContent}</p>`,
                }}
              />

              {/* Keywords */}
              {keywordList.length > 0 && (
                <div className="mt-8 pt-6 border-t border-white/10 flex flex-wrap gap-2">
                  {keywordList.map((kw, idx) => (
                    <span key={idx} className="px-3 py-1 bg-white/5 text-white/50 text-xs rounded-full">
                      #{kw}
                    </span>
                  ))}
                </div>
              )}
            </section>

            {/* 重點整理（AEO） */}
            <KeyPoints points={keyPointList} />

            {/* 常見問題（AEO；同一份資料也餵給 SEOHead 產 FAQPage JSON-LD） */}
            <FaqSection items={faqList} />

            {/* 延伸閱讀 —— 候選池沿用熱門文章清單，SSR 期就有輸出 */}
            <RelatedArticles
              relatedIds={article.related_article_ids}
              keywords={article.article_keywords}
              category={article.article_category}
              excludeArticleId={article.article_id}
              pool={articlePool}
            />

            {/* 文末課程 CTA（related_course_id） */}
            {relatedCourse && (
              <section className="detail-card rounded-lg p-6 sm:p-8">
                <p className="text-white/30 text-xs uppercase tracking-widest mb-4">
                  {t.answerBlocks.courseCtaLabel}
                </p>
                <div className="flex flex-col sm:flex-row gap-5">
                  {(relatedCourse.course_thumbnail_url || relatedCourse.thumbnail) && (
                    <img
                      src={relatedCourse.course_thumbnail_url || relatedCourse.thumbnail}
                      srcSet={mediaSrcSet(relatedCourse.course_thumbnail_url || relatedCourse.thumbnail)}
                      sizes="(min-width: 640px) 192px, 100vw"
                      alt={loc(
                        relatedCourse as unknown as Record<string, unknown>,
                        "course_title",
                      )}
                      loading="lazy"
                      className="w-full sm:w-48 aspect-16/10 object-cover rounded-md shrink-0"
                    />
                  )}
                  <div className="flex-1 min-w-0">
                    <h2 className="text-lg sm:text-xl font-light text-white mb-2">
                      {loc(
                        relatedCourse as unknown as Record<string, unknown>,
                        "course_title",
                      )}
                    </h2>
                    <p className="text-white/60 text-sm leading-relaxed line-clamp-3 mb-4">
                      {loc(
                        relatedCourse as unknown as Record<string, unknown>,
                        "course_description",
                      )}
                    </p>
                    <Link
                      to={`/courses/${relatedCourse.course_id}`}
                      className="inline-block px-5 py-2 border border-white/30 text-white text-sm tracking-widest hover:border-white transition-colors"
                    >
                      {t.answerBlocks.courseCtaButton} →
                    </Link>
                  </div>
                </div>
              </section>
            )}

            {/* Comments Section */}
            <section className="bg-white/2 border border-white/5 rounded-lg p-6 sm:p-10">
              <div className="flex flex-wrap items-center justify-between gap-4 mb-6 pb-3 border-b border-white/10">
                <h2 className="text-xl sm:text-2xl font-light text-white">
                  {t.article.comments} ({comments.filter((c) => c.is_visible).length})
                </h2>
                {/* Rating Stars */}
                <div className="flex items-center gap-2">
                  <span className="text-white/30 text-xs">{t.article.rateThis}</span>
                  {/* DaisyUI rating（radio，可鍵盤操作）；未登入時停用並提示登入 */}
                  <StarRating
                    value={userRating}
                    size="md"
                    name={`article-rating-${article.article_id}`}
                    label={t.article.rateThis}
                    onChange={handleRate}
                    disabled={!isAuthenticated}
                    itemTitle={(n) => (!isAuthenticated ? t.article.loginToRate : `${n} ★`)}
                  />
                  {article.rating_count > 0 && (
                    <span className="text-white/30 text-xs">
                      {article.rating_average.toFixed(1)} ({article.rating_count})
                    </span>
                  )}
                </div>
              </div>

              {/* Add Comment */}
              {isAuthenticated ? (
                <div className="mb-8 space-y-2">
                  <textarea
                    value={commentText}
                    onChange={handleCommentChange}
                    placeholder={t.article.shareThoughts}
                    className={`w-full bg-transparent border rounded-lg px-4 py-3 text-white/80 text-sm focus:outline-none transition-colors resize-none ${
                      !commentValidation.isValid && commentText
                        ? "border-red-500/50 focus:border-red-500"
                        : "border-white/10 focus:border-white/30"
                    }`}
                    rows={3}
                    maxLength={2000}
                  />
                  <div className="flex justify-between items-center text-xs">
                    <span className={!commentValidation.isValid && commentText ? "text-red-400" : "text-transparent"}>
                      {commentValidation.errorMessage}
                    </span>
                    <span className={commentValidation.remainingChars < 100 ? "text-yellow-500" : "text-white/30"}>
                      {commentValidation.charCount} / 2000
                    </span>
                  </div>
                  <button
                    onClick={handleComment}
                    disabled={submitting || !commentValidation.isValid}
                    className="px-6 py-2 border border-white/30 text-white text-sm tracking-widest hover:border-white disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
                  >
                    {submitting ? t.common.loading : t.article.submitComment}
                  </button>
                </div>
              ) : (
                <p className="text-white/40 text-sm mb-8">
                  <Link to="/login" className="text-[#d4d4d4] hover:underline">{t.login.submit}</Link>{" "}{t.article.loginToComment}
                </p>
              )}

              {/* Comment List */}
              <div className="space-y-4">
                {organizedComments.length > 0 ? (
                  organizedComments.map((c) => renderComment(c))
                ) : (
                  <p className="text-white/30 text-center py-8 text-sm">{t.article.noComments}</p>
                )}
              </div>
            </section>
          </div>

          {/* ── Right: Sticky Info Card ── */}
          <div className="detail-sidebar lg:sticky lg:top-28 h-fit space-y-5">

            {/* Author Card — 深/淺樣式見 index.css .detail-card（內聯 style 會蓋死淺色覆寫，勿改回） */}
            <div
              className="detail-card rounded-lg p-6 sm:p-8"
            >
              <p className="text-white/30 text-xs uppercase tracking-widest mb-3">{t.article.author}</p>
              <div className="flex items-center gap-3 mb-4">
                <div className="w-10 h-10 rounded-full bg-white/5 flex items-center justify-center shrink-0">
                  <span className="text-white/60 text-sm">{authorName.charAt(0)}</span>
                </div>
                <span className="text-white/80 font-light">{authorName}</span>
              </div>
              <div className="space-y-2 text-sm text-white/50">
                <div>{formatDate(article.published_at || article.created_at)}</div>
                {article.view_count > 0 && <div>{article.view_count} {t.article.views}</div>}
              </div>
            </div>

            {/* Popular Articles Card */}
            <div className="detail-card rounded-lg p-6">
              <p className="text-white/30 text-xs uppercase tracking-widest mb-4">{t.article.popularArticles}</p>
              {popularArticles.length > 0 ? (
                <div className="space-y-4">
                  {popularArticles.map((a, idx) => (
                    <Link
                      key={a.article_id}
                      to={`/articles/${a.article_slug || a.article_id}`}
                      className="flex gap-3 group"
                    >
                      <span className="text-white/20 text-xs font-mono w-4 shrink-0 pt-0.5">{idx + 1}</span>
                      <div className="min-w-0">
                        <p className="text-white/70 text-sm leading-snug group-hover:text-white/90 transition-colors line-clamp-2">
                          {loc(a as unknown as Record<string, unknown>, "article_title")}
                        </p>
                        {a.view_count > 0 && (
                          <p className="text-white/30 text-xs mt-1">{a.view_count} {t.article.views}</p>
                        )}
                      </div>
                    </Link>
                  ))}
                </div>
              ) : (
                <p className="text-white/30 text-sm">{t.common.noData}</p>
              )}
            </div>

            {/* Back Button */}
            <Link
              to="/articles"
              className="block w-full py-3 border border-white/20 text-white/50 text-sm tracking-widest text-center hover:border-white/40 hover:text-white/70 transition-colors"
            >
              ← {t.article.backToList}
            </Link>
          </div>

        </div>
      </div>
    </div>
  );
};

export default ArticleDetail;
