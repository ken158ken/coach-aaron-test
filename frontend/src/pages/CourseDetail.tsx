/**
 * CourseDetail 頁面 - 課程詳細內容
 * @module pages/CourseDetail
 */

import React, { useState, useEffect, useCallback, useRef } from "react";
import { useParams, Link, useNavigate } from "react-router-dom";
import { useAuth } from "@/context";
import {
  useUser,
  useSafeInput,
  useRatingInput,
  renderSafeContent,
  useLocalize,
} from "@/hooks";
import { useLanguage } from "@/context/LanguageContext";
import { courseService } from "@/services";
import { normalizeCourse } from "@/services/content/course.service";
import { sanitizeHtml } from "@/utils/sanitizeHtml";
import { Loading } from "@/components/ui";
import StarRating from "@/components/ui/feedback/StarRating";
import { SEOHead } from "@/components/seo";
import { QuickAnswer, KeyPoints, FaqSection } from "@/components/seo/AnswerBlocks";
import { RelatedArticles } from "@/components/articles/RelatedArticles";
import { getInitialData } from "@/ssr/initialData";
import { dataKeys } from "@/ssr/routeData";
import type { Course, CourseReview } from "@/types";

const CourseDetail: React.FC = () => {
  const { id } = useParams<{ id: string }>();
  const { user, isAuthenticated } = useAuth();
  const { hasPurchasedCourse, loadingPurchases } = useUser();
  const navigate = useNavigate();
  const { t, language } = useLanguage();
  const { loc, pickList } = useLocalize();
  // ── SSR 預抓資料（key 帶 :id，client-side 換課程時不會誤用） ──
  // ⚠️ SSR 預抓的是 API 原始列（course_description / course_content…），頁面讀的是
  //    courseService 正規化後的別名（description / content / level…）。原本沒正規化 →
  //    伺服器端 HTML 缺「課程簡介」「課程介紹」整段本文（爬蟲只看到標題），hydrate 重抓後才補上。
  const ssrRaw = id ? getInitialData<Course>(dataKeys.course(id)) : undefined;
  const ssrCourse = ssrRaw ? normalizeCourse(ssrRaw) : undefined;

  const [course, setCourse] = useState<Course | null>(ssrCourse ?? null);
  const [reviews, setReviews] = useState<CourseReview[]>([]);
  const [loading, setLoading] = useState(!ssrCourse);
  /** 首次 fetch 已有 SSR 資料 → 不切回 loading，避免水合後閃骨架 */
  const skipFirstLoadingRef = useRef(Boolean(ssrCourse));
  /**
   * 這個 課程 id 已經有資料（SSR 預抓或先前成功載入）。
   * 之後的重抓若「暫時失敗」（網路、限流、以及 Googlebot 算繪時被 robots.txt
   * 擋掉 /api/）一律保留現有內容，不可切成錯誤頁 —— 錯誤頁會輸出 noindex，
   * 2026-12 Search Console 有 22 頁就是這樣被排除（URL 檢查：遭到 noindex 標記排除）。
   */
  const loadedIdRef = useRef<string | null>(ssrCourse && id ? id : null);
  const [error, setError] = useState("");
  const [submitting, setSubmitting] = useState(false);

  const {
    value: reviewComment,
    setValue: setReviewComment,
    handleChange: handleCommentChange,
    validation: commentValidation,
    getSanitizedValue: getSanitizedComment,
    reset: resetComment,
  } = useSafeInput("", { maxLength: 2000, allowNewlines: true, strictMode: true });

  const {
    rating: userRating,
    setRating: setUserRating,
    hoverRating,
    setHoverRating,
    isValid: isRatingValid,
    reset: resetRating,
  } = useRatingInput(0);

  const fetchCourse = useCallback(async () => {
    if (!id) return;
    try {
      if (!skipFirstLoadingRef.current) setLoading(true);
      setError("");
      const data = await courseService.getById(Number(id));
      if (data) {
        setCourse(data);
        loadedIdRef.current = id;
        try {
          const reviewsData = await courseService.getReviews(Number(id));
          setReviews(reviewsData || []);
          if (user && reviewsData) {
            const existingReview = reviewsData.find(
              (r: CourseReview) => r.user_id === user.user_id,
            );
            if (existingReview) {
              setUserRating(existingReview.rating);
              setReviewComment(existingReview.comment || "");
            } else {
              resetRating();
              resetComment();
            }
          }
        } catch {
          setReviews([]);
        }
      } else {
        setError(t.courseDetailExtra.notFound);
      }
    } catch (err) {
      console.error("Failed to fetch course:", err);
      if (loadedIdRef.current !== id) setError(t.common.error);
    } finally {
      setLoading(false);
      skipFirstLoadingRef.current = false;
    }
  }, [id, user, t]);

  useEffect(() => { fetchCourse(); }, [fetchCourse]);

  const handleSubmitReview = async () => {
    if (!isAuthenticated || !course || !isRatingValid) return;
    if (!commentValidation.isValid && reviewComment.trim()) return;
    try {
      setSubmitting(true);
      const sanitizedComment = getSanitizedComment();
      await courseService.addReview(course.course_id!, userRating, sanitizedComment || undefined);
      await fetchCourse();
    } catch (err) {
      console.error("Failed to submit review:", err);
    } finally {
      setSubmitting(false);
    }
  };

  const formatPrice = () => {
    if (!course?.show_price) return t.course.inquirePrice;
    if (!course?.price) return t.course.free;
    return `NT$ ${course.price.toLocaleString()}`;
  };

  const levelLabels: Record<string, string> = {
    beginner: t.course.beginner,
    intermediate: t.course.intermediate,
    advanced: t.course.advanced,
  };

  const formatDate = (dateString?: string) => {
    if (!dateString) return "";
    return new Date(dateString).toLocaleDateString(language === "en" ? "en-US" : "zh-TW", {
      year: "numeric", month: "long", day: "numeric",
    });
  };

  // ── SEO ──
  // 必須在 early return 之前建立，否則 loading / error 狀態下伺服器端輸出空 title。
  // 優先序：seo_* 專用欄位（032 migration 新增；目前僅能由
  // database/scripts/seed_course_seo.mjs 或 SQL 維護，CourseEditor 尚無對應輸入框）
  // → 產品真實文案 fallback，seo_* 為 NULL 時行為與舊版完全相同。
  const courseObj = (course ?? {}) as unknown as Record<string, unknown>;
  const courseName =
    loc(courseObj, "course_title") ||
    (id ? `${t.course.pageLabel} #${id}` : t.course.pageLabel);
  const seoTitle = loc(courseObj, "seo_title") || courseName;
  // ── AEO 答案塊（全空時各元件 return null） ──
  const answerSummary = loc(courseObj, "answer_summary");
  const keyPointList = pickList(course?.key_points, course?.key_points_en);
  const faqList = pickList(course?.faq, course?.faq_en);
  /** 課程難度的本地化標籤（→ Course.educationalLevel） */
  const levelLabel = course?.course_level
    ? levelLabels[course.course_level] || course.course_level
    : undefined;
  const seoKeywordsRaw =
    loc(courseObj, "seo_keywords") || loc(courseObj, "course_keywords");
  const courseUrl = `/courses/${course?.id ?? course?.course_id ?? id ?? ""}`;
  const seoHead = (
    <SEOHead
      title={seoTitle}
      description={
        loc(courseObj, "seo_description") ||
        loc(courseObj, "course_description") ||
        seoTitle
      }
      keywords={
        seoKeywordsRaw
          ? seoKeywordsRaw.split(",").map((k: string) => k.trim())
          : course?.keywords || t.courseDetailExtra.fallbackKeywords
      }
      image={course?.course_thumbnail_url || course?.thumbnail}
      url={courseUrl}
      // 只有真的拿到課程才用 product 型別（才會輸出 Course JSON-LD），
      // 避免 fallback 狀態下產生 name 是「線上課程 #1」的假結構化資料
      type={course ? "product" : "website"}
      noIndex={Boolean(error) || (!loading && !course)}
      // AEO：answer_summary → Course.abstract；faq → FAQPage；難度 → educationalLevel
      abstract={answerSummary || undefined}
      faq={faqList.length > 0 ? faqList : undefined}
      educationalLevel={levelLabel}
      price={typeof course?.price === "number" ? course.price : undefined}
      showPrice={Boolean(course?.show_price)}
      breadcrumbs={[
        { name: t.course.pageLabel, url: "/courses" },
        // 麵包屑用產品真實名稱，不用 SEO 標題（結構化資料應反映實際頁面層級）
        { name: courseName, url: courseUrl },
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

  if (error || !course) {
    return (
      <>
        {seoHead}
        <div className="min-h-screen bg-transparent flex items-center justify-center">
          <div className="text-center">
            <p className="text-white/60 mb-4">{error || t.courseDetailExtra.notFound}</p>
            <Link to="/courses" className="text-[#d4d4d4] hover:underline">{t.course.backToList}</Link>
          </div>
        </div>
      </>
    );
  }

  const hasReviewed = user && reviews.some((r) => r.user_id === user.user_id);

  return (
    <div className="min-h-screen bg-transparent relative">
      {seoHead}

      {/* ── Full-width Banner ── */}
      <div
        className={`banner-area relative w-full flex items-end pt-20${(course.course_banner_url || course.thumbnail) ? " hero-has-photo" : ""}`}
        style={{
          height: "clamp(280px, 55vw, 580px)",
          maskImage: "linear-gradient(to bottom, black 80%, transparent 100%)",
          WebkitMaskImage: "linear-gradient(to bottom, black 80%, transparent 100%)",
        }}
      >
        {/* Background — 有圖用圖，沒圖用 banner-fallback 動態背景 */}
        <div
          className={`absolute inset-0 -z-10${!(course.course_banner_url || course.thumbnail) ? " banner-fallback" : ""}`}
          style={
            (course.course_banner_url || course.thumbnail)
              ? {
                  background: `linear-gradient(to bottom, rgba(10,10,10,0.3), rgba(10,10,10,0.88)), url(${course.course_banner_url || course.thumbnail}) center/cover no-repeat`,
                }
              : undefined
          }
        />

        {/* Banner Content */}
        <div className="w-full px-6 sm:px-12 pb-10 sm:pb-14 relative z-10">
          <div className="max-w-300 mx-auto">
            {/* Breadcrumb */}
            <Link
              to="/courses"
              className="inline-block text-white/40 hover:text-white/70 text-xs sm:text-sm tracking-widest uppercase mb-4 transition-colors"
            >
              ← Courses
            </Link>

            {/* Level Tag */}
            {course.level && (
              <div className="mb-3 sm:mb-4">
                <span className="inline-block px-3 py-1 border border-white/40 text-white text-xs tracking-[2px] uppercase">
                  {levelLabels[course.level] || course.level}
                </span>
              </div>
            )}

            {/* Title */}
            <h1
              className="silver-heading text-3xl sm:text-5xl md:text-6xl font-black tracking-[3px] sm:tracking-[5px] uppercase mb-4 sm:mb-5 leading-tight"
            >
              {loc(course as unknown as Record<string, unknown>, "course_title")}
            </h1>

            {/* Meta */}
            <div className="flex flex-wrap gap-4 sm:gap-6 text-white/60 text-sm sm:text-base">
              {course.lessonsCount && <span>📖 {course.lessonsCount} {t.course.lessons}</span>}
              {course.duration && <span>⏱️ {course.duration}</span>}
              {course.ratingAverage !== undefined && course.ratingCount! > 0 && (
                <span>⭐ {course.ratingAverage.toFixed(1)} ({course.ratingCount} {t.course.reviews})</span>
              )}
              {course.totalEnrolled !== undefined && (
                <span>👥 {course.totalEnrolled} {t.course.enrolled}</span>
              )}
            </div>
          </div>
        </div>
      </div>

      {/* ── Main Layout: 2fr / 1fr ── */}
      <div className="detail-body px-4 sm:px-6 lg:px-12 relative z-10 -mt-6 pb-20">
        <div className="max-w-300 mx-auto grid grid-cols-1 lg:grid-cols-[2fr_1fr] gap-8 lg:gap-12">

          {/* ── Left: Content ── */}
          <div className="space-y-10">

            {/* 快速回答（AEO）—— answer_summary 為空時完全不渲染 */}
            <QuickAnswer summary={answerSummary} />

            {/* Description */}
            {course.description && (
              <section className="bg-white/2 border border-white/5 rounded-lg p-6 sm:p-10">
                <h2 className="text-xl sm:text-2xl font-light text-white mb-4 pb-3 border-b border-white/10">{t.course.intro}</h2>
                <p className="text-white/60 leading-relaxed text-sm sm:text-base">
                  {loc(course as unknown as Record<string, unknown>, "course_description")}
                </p>
              </section>
            )}

            {/* Full Content */}
            {course.content && (
              <section className="bg-white/2 border border-white/5 rounded-lg p-6 sm:p-10">
                <h2 className="text-xl sm:text-2xl font-light text-white mb-4 pb-3 border-b border-white/10">{t.course.courseContent}</h2>
                <div
                  className="prose max-w-none"
                  dangerouslySetInnerHTML={{ __html: sanitizeHtml(loc(course as unknown as Record<string, unknown>, "course_content") || course.content) }}
                />
              </section>
            )}

            {/* What You'll Learn */}
            <section className="bg-white/2 border border-white/5 rounded-lg p-6 sm:p-10">
              <h2 className="text-xl sm:text-2xl font-light text-white mb-6 pb-3 border-b border-white/10">{t.course.whatYouLearn}</h2>
              <ul className="space-y-3">
                {[
                  t.course.learnItem1,
                  t.course.learnItem2,
                  t.course.learnItem3,
                  t.course.learnItem4,
                  t.course.learnItem5,
                  t.course.learnItem6,
                ].map((item, idx) => (
                  <li key={idx} className="flex items-center gap-3 text-white/60 text-sm sm:text-base">
                    <span className="text-white/80 text-base">✓</span>
                    {item}
                  </li>
                ))}
              </ul>
            </section>

            {/* 重點整理（AEO） */}
            <KeyPoints points={keyPointList} />

            {/* 常見問題（AEO；同一份資料餵 SEOHead 產 FAQPage JSON-LD） */}
            <FaqSection items={faqList} />

            {/* 相關文章 —— 沒有 SSR 候選池，元件自己抓 /api/articles?limit=50 */}
            <RelatedArticles
              relatedIds={course.related_article_ids}
              keywords={course.course_keywords}
              category={course.course_category}
              max={3}
              heading={t.answerBlocks.relatedArticlesTitle}
            />

            {/* Reviews */}
            <section className="bg-white/2 border border-white/5 rounded-lg p-6 sm:p-10">
              <h2 className="text-xl sm:text-2xl font-light text-white mb-6 pb-3 border-b border-white/10">
                {t.course.studentReviews} ({reviews.length})
              </h2>

              {/* Review Form */}
              <div className="bg-white/5 rounded-lg p-5 sm:p-6 mb-8">
                {loadingPurchases ? (
                  <p className="text-center text-white/50 py-4">{t.common.loading}</p>
                ) : !isAuthenticated ? (
                  <div className="text-center py-4">
                    <p className="text-white/50 mb-4">{t.course.loginToReview}</p>
                    <Link to="/login" className="inline-block px-6 py-2 border border-white/30 text-white text-sm tracking-widest hover:border-white transition-colors">
                      {t.nav.login}
                    </Link>
                  </div>
                ) : !hasPurchasedCourse(course.course_id!) ? (
                  <div className="text-center py-4">
                    <p className="text-white/50 mb-4">{t.course.purchaseToReview}</p>
                    <button
                      onClick={() => navigate(`/checkout?course=${course.course_id}`)}
                      className="px-6 py-2 border border-white/30 text-white text-sm tracking-widest hover:border-white transition-colors"
                    >
                      {t.course.buyNow}
                    </button>
                  </div>
                ) : (
                  <div>
                    <h3 className="text-base font-medium text-white/90 mb-4">
                      {hasReviewed ? t.course.updateReview : t.course.rateThis}
                    </h3>
                    <div className="space-y-4">
                      <div className="flex items-center gap-2">
                        <span className="text-white/50 text-sm mr-1">{t.course.ratingLabel}</span>
                        {[1, 2, 3, 4, 5].map((star) => (
                          <button
                            key={star}
                            type="button"
                            onClick={() => setUserRating(star)}
                            onMouseEnter={() => setHoverRating(star)}
                            onMouseLeave={() => setHoverRating(0)}
                            className={`text-2xl sm:text-3xl transition-colors ${
                              star <= (hoverRating || userRating) ? "text-yellow-400" : "text-white/20 hover:text-yellow-400/50"
                            }`}
                          >★</button>
                        ))}
                        {userRating > 0 && (
                          <span className="ml-2 text-white/50 text-sm">{userRating} / 5</span>
                        )}
                      </div>
                      <div className="space-y-1">
                        <textarea
                          value={reviewComment}
                          onChange={handleCommentChange}
                          placeholder={t.courseDetailExtra.reviewPlaceholder}
                          className={`w-full bg-transparent border rounded-lg px-4 py-3 text-white/80 text-sm focus:outline-none resize-none transition-colors ${
                            !commentValidation.isValid && reviewComment
                              ? "border-red-500/50 focus:border-red-500"
                              : "border-white/10 focus:border-white/30"
                          }`}
                          rows={3}
                          maxLength={2000}
                        />
                        <div className="flex justify-between text-xs">
                          <span className={!commentValidation.isValid && reviewComment ? "text-red-400" : "text-transparent"}>
                            {commentValidation.errorMessage}
                          </span>
                          <span className={commentValidation.remainingChars < 100 ? "text-yellow-500" : "text-white/30"}>
                            {commentValidation.charCount} / 2000
                          </span>
                        </div>
                      </div>
                      <button
                        onClick={handleSubmitReview}
                        disabled={submitting || !isRatingValid || (!commentValidation.isValid && reviewComment.trim() !== "")}
                        className="px-6 py-2 border border-white/30 text-white text-sm tracking-widest hover:border-white disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
                      >
                        {submitting ? t.course.submittingReview : hasReviewed ? t.course.updateReviewBtn : t.course.submitReview}
                      </button>
                    </div>
                  </div>
                )}
              </div>

              {/* Review List */}
              {reviews.length > 0 ? (
                <div className="space-y-4">
                  {reviews.map((review) => (
                    <div key={review.review_id} className="bg-white/3 rounded-lg p-5 sm:p-6">
                      <div className="flex items-center justify-between mb-3">
                        <div className="flex items-center gap-3">
                          <div className="w-9 h-9 rounded-full bg-white/5 flex items-center justify-center shrink-0">
                            {review.users?.avatar_url ? (
                              <img src={review.users.avatar_url} alt="" className="w-full h-full rounded-full object-cover" />
                            ) : (
                              <span className="text-white/70 text-sm">{review.users?.display_name?.charAt(0) || "U"}</span>
                            )}
                          </div>
                          <span className="text-white/80 text-sm">{review.users?.display_name || t.course.anonymous}</span>
                        </div>
                        <StarRating
                          value={review.rating}
                          size="xs"
                          label={`${t.course.ratingLabel} ${review.rating} / 5`}
                        />
                      </div>
                      {review.comment && (
                        <p className="text-white/60 text-sm leading-relaxed">{renderSafeContent(review.comment)}</p>
                      )}
                      <span className="text-white/30 text-xs mt-2 block">{formatDate(review.created_at)}</span>
                    </div>
                  ))}
                </div>
              ) : (
                <p className="text-white/40 text-center py-8 text-sm">{t.course.noReviews}</p>
              )}
            </section>
          </div>

          {/* ── Right: Purchase Card (sticky) ── */}
          <div className="detail-sidebar lg:sticky lg:top-28 h-fit">
            <div className="detail-card detail-card--elevated rounded-lg p-6 sm:p-8 relative overflow-hidden">
              {/* Price */}
              <span className="block text-3xl sm:text-4xl font-bold text-white mb-6 tracking-wider">
                {formatPrice()}
              </span>

              {/* Buy Button */}
              {isAuthenticated ? (
                <button
                  onClick={() => navigate(`/checkout?course=${course.course_id}`)}
                  className="buy-btn w-full py-4 font-bold tracking-[3px] uppercase text-sm transition-colors relative overflow-hidden group"
                >
                  <span className="relative z-10">{t.course.buyNow}</span>
                  <span className="absolute inset-0 -translate-x-full group-hover:translate-x-full transition-transform duration-500 bg-linear-to-r from-transparent via-black/10 to-transparent skew-x-[-30deg]" />
                </button>
              ) : (
                <Link to="/login" className="block">
                  <button className="buy-btn--ghost w-full py-4 font-bold tracking-[3px] uppercase text-sm transition-colors">
                    {t.course.loginToBuy}
                  </button>
                </Link>
              )}

              {/* Includes List */}
              <ul className="mt-8 space-y-4">
                {[
                  course.lessonsCount ? `${course.lessonsCount} ${t.course.includesVideos}` : t.course.includesVideos,
                  t.course.includesPdf,
                  t.course.includesUnlimited,
                  t.course.includesCommunity,
                ].map((item, idx) => (
                  <li key={idx} className="flex items-center gap-3 text-white/60 text-sm">
                    <span className="text-white/80">✓</span>
                    {item}
                  </li>
                ))}
              </ul>

              {/* Rating Summary */}
              {course.ratingAverage !== undefined && course.ratingCount! > 0 && (
                <div className="mt-8 pt-6 border-t border-white/10 text-center">
                  <div className="text-2xl font-bold text-white mb-1">{course.ratingAverage.toFixed(1)}</div>
                  {/* DaisyUI rating 半顆星：4.3 → 4.5 顆，比整數四捨五入更貼近平均 */}
                  <div className="flex justify-center mb-1">
                    <StarRating
                      value={course.ratingAverage}
                      half
                      size="md"
                      label={`${t.course.ratingLabel} ${course.ratingAverage.toFixed(1)} / 5`}
                    />
                  </div>
                  <div className="text-white/40 text-xs">{course.ratingCount} {t.course.reviews}</div>
                </div>
              )}
            </div>
          </div>

        </div>
      </div>
    </div>
  );
};

export default CourseDetail;
