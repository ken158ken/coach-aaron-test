/**
 * Articles 頁面 - 文章列表
 * @module pages/Articles
 * @theme luxe (LUXE 高端主題)
 */

import React, { useState, useEffect } from "react";
import { Link } from "react-router-dom";
import { motion } from "framer-motion";
import { articleService } from "@/services/content/article.service";
import { PageHeader, Loading } from "@/components/ui";
import { SEOHead } from "@/components/seo";
import { useScrollReveal, getStaggerClass } from "@/hooks/useScrollReveal";
import { useLanguage } from "@/context/LanguageContext";
import { useLocalize } from "@/hooks/useLocalize";
import { getInitialData } from "@/ssr/initialData";
import { dataKeys } from "@/ssr/routeData";
import type { Article, ArticlesResponse } from "@/types";
import { mediaSrcSet } from "@/lib/imageUrl";

/** 分類篩選選項：中文原值當 key，_en 供顯示時本地化 */
interface CategoryOption {
  article_category: string;
  article_category_en?: string | null;
}

/** 從文章清單萃取不重複的分類（保留 _en 以便標籤本地化） */
function extractCategories(list: Article[]): CategoryOption[] {
  const map = new Map<string, CategoryOption>();
  list.forEach((a) => {
    if (!a.article_category || map.has(a.article_category)) return;
    map.set(a.article_category, {
      article_category: a.article_category,
      article_category_en: a.article_category_en,
    });
  });
  return [...map.values()];
}

/**
 * Articles - 公開文章列表頁面
 *
 * @returns {JSX.Element} 文章列表頁面
 */
const Articles: React.FC = () => {
  const { t, language } = useLanguage();
  const { loc, catLabel } = useLocalize();
  // ── SSR 預抓資料（僅第一頁、未篩選分類） ──
  const ssrList = getInitialData<ArticlesResponse>(dataKeys.articlesList());
  const ssrArticles = Array.isArray(ssrList?.articles) ? ssrList.articles : [];

  const [articles, setArticles] = useState<Article[]>(ssrArticles);
  const [loading, setLoading] = useState(ssrArticles.length === 0);
  const [error, setError] = useState("");
  const [currentPage, setCurrentPage] = useState(1);
  const [totalPages, setTotalPages] = useState(ssrList?.totalPages || 1);
  const [selectedCategory, setSelectedCategory] = useState<string>("");
  /**
   * 分類清單。
   * article_category = 資料庫中文原值 → 篩選 / API query 一律用它，切語言不受影響。
   * article_category_en = 顯示用英文標籤，交給 loc() 依語言挑選（空值自動 fallback 中文）。
   */
  const [categories, setCategories] = useState<CategoryOption[]>(() =>
    extractCategories(ssrArticles),
  );
  /** 主題頁連結：字典的正式分類在前，其餘（清單裡出現、字典沒有的）接在後面 */
  const topicSlugs = [
    ...new Set([
      ...Object.keys(t.categoryLabels || {}),
      ...categories.map((c) => c.article_category),
    ]),
  ];
  const articlesRef = useScrollReveal();
  const [hoveredIndex, setHoveredIndex] = useState<number | null>(null);

  useEffect(() => {
    fetchArticles();
  }, [currentPage, selectedCategory]);

  const fetchArticles = async () => {
    try {
      setLoading(true);
      setError("");
      const res = await articleService.getAll({
        page: currentPage,
        limit: 9,
        category: selectedCategory || undefined,
      });

      if (res && res.articles && Array.isArray(res.articles)) {
        setArticles(res.articles);
        setTotalPages(res.totalPages || 1);

        // 從文章中提取分類
        const cats = extractCategories(res.articles);
        if (cats.length > 0 && categories.length === 0) {
          setCategories(cats);
        }
      } else {
        setArticles([]);
        setError(t.articlesExtra.loadFailed);
      }
    } catch (err) {
      console.error("Failed to fetch articles:", err);
      setArticles([]);
      setError(t.articlesExtra.loadFailed);
    } finally {
      setLoading(false);
    }
  };

  const formatDate = (dateString?: string) => {
    if (!dateString) return "";
    return new Date(dateString).toLocaleDateString(
      language === "en" ? "en-US" : "zh-TW",
      { year: "numeric", month: "long", day: "numeric" },
    );
  };

  // SEO Meta 標籤 — 必須在 early return 之前建立，
  // 否則 loading 狀態下伺服器端輸出的 title 會是空的
  const seoHead = (
    <SEOHead
      title={t.article.pageLabel}
      description={t.articlesExtra.seoDescription}
      keywords={t.articlesExtra.seoKeywords}
      url="/articles"
      breadcrumbs={[{ name: t.article.pageLabel, url: "/articles" }]}
    />
  );

  if (loading && articles.length === 0) {
    return (
      <div className="min-h-screen bg-transparent relative">
        {seoHead}
        <div className="relative z-10 flex items-center justify-center min-h-screen">
          <Loading text={t.common.loading} />
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-transparent relative">
      {seoHead}

      {/* 主要內容 */}
      <div className="relative z-10 pt-20 sm:pt-24 pb-12 sm:pb-16 px-4">
        <div className="studio-container">
          <PageHeader label="Knowledge" title={t.article.pageLabel} subtitle={t.articlesExtra.subtitle} />
          {/* Category Filter */}
          {categories.length > 0 && (
            <div className="flex gap-2 overflow-x-auto pb-2 mb-6 sm:mb-8 hide-scrollbar">
              <button
                onClick={() => { setSelectedCategory(""); setCurrentPage(1); }}
                className={`page-filter-pill shrink-0 ${selectedCategory === "" ? "active" : ""}`}
              >
                {t.common.all}
              </button>
              {categories.map((cat) => (
                <button
                  key={cat.article_category}
                  onClick={() => { setSelectedCategory(cat.article_category); setCurrentPage(1); }}
                  className={`page-filter-pill shrink-0 ${selectedCategory === cat.article_category ? "active" : ""}`}
                >
                  {catLabel(cat.article_category)}
                </button>
              ))}
            </div>
          )}

          {/* 主題頁連結列 —— 篩選 chips 是純前端 state（不會換 URL、爬蟲看不到），
              所以另外給每個分類一條真正的連結到 /articles/topic/:category，
              讓主題叢集可被索引。刻意不動上面 chips 的既有篩選行為。 */}
          {/* 2026-12-11：連結清單 = 字典裡的正式分類（sales / mindset / retention）∪ 目前清單出現的分類。
              原本只取「第一頁 9 篇」出現過的分類，第一頁剛好沒有續約經營文章時
              /articles/topic/retention 在列表頁就沒有連結（Search Console：已找到－尚未建立索引）。 */}
          {topicSlugs.length > 0 && (
            <div className="mb-6 sm:mb-8 flex flex-wrap items-center justify-center gap-x-3 gap-y-1.5 text-xs sm:text-sm">
              <span className="text-muted">{t.articleTopic.allTopics}</span>
              {topicSlugs.map((slug) => (
                <Link
                  key={slug}
                  to={`/articles/topic/${encodeURIComponent(slug)}`}
                  className="text-gold/80 hover:text-gold underline decoration-gold/30 underline-offset-4 transition-colors"
                >
                  {catLabel(slug)}
                </Link>
              ))}
            </div>
          )}

          {/* Error Message */}
          {error && (
            <div className="mb-6 sm:mb-8 p-3 sm:p-4 bg-red-900/20 border border-red-500/30 rounded-lg text-sm sm:text-base text-red-400 text-center">
              {error}
            </div>
          )}

          {/* Articles Grid — Focus Cards */}
          {articles.length > 0 ? (
            <div
              ref={articlesRef}
              className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-3 sm:gap-4 lg:gap-5"
              onMouseLeave={() => setHoveredIndex(null)}
            >
              {articles.map((article, index) => (
                <motion.div
                  key={article.article_id}
                  onMouseEnter={() => setHoveredIndex(index)}
                  initial={{
                    opacity: 1,
                    filter: "blur(0px) brightness(1)",
                    scale: 1,
                  }}
                  animate={{
                    opacity: hoveredIndex === null || hoveredIndex === index ? 1 : 0.45,
                    filter: hoveredIndex === null || hoveredIndex === index ? "blur(0px) brightness(1)" : "blur(1.5px) brightness(0.55)",
                    scale: hoveredIndex === index ? 1.02 : 1,
                  }}
                  transition={{ duration: 0.2 }}
                  className={`scroll-reveal ${getStaggerClass(index)}`}
                >
                <Link
                  to={`/articles/${article.article_slug || article.article_id}`}
                  className="group block h-full"
                >
                  <article className="article-card-item bg-surface rounded-lg overflow-hidden border border-gold/10 hover:border-gold/40 hover:shadow-xl hover:shadow-gold/10 transition-all duration-300 h-full flex flex-col">
                    {/* Thumbnail */}
                    {article.article_thumbnail_url ? (
                      <div className="aspect-16/10 overflow-hidden">
                        <img
                          src={article.article_thumbnail_url}
                          srcSet={mediaSrcSet(article.article_thumbnail_url)}
                          /* 第一張卡圖是行動版 LCP:提高優先權;第三張起畫面外 → lazy */
                          {...(index === 0 ? { fetchpriority: "high" } : {})}
                          loading={index < 2 ? "eager" : "lazy"}
                          decoding="async"
                          sizes="(min-width: 1024px) 33vw, (min-width: 640px) 50vw, 100vw"
                          alt={loc(article as unknown as Record<string, unknown>, "article_title")}
                          className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-300"
                        />
                      </div>
                    ) : (
                      <div className="no-thumb aspect-16/10 bg-[#c5a059]/10 flex items-center justify-center">
                        <span className="text-3xl sm:text-4xl text-gold/30">
                          📝
                        </span>
                      </div>
                    )}

                    {/* Content */}
                    <div className="p-3 sm:p-4 flex-1 flex flex-col">
                      {/* Category & Featured */}
                      <div className="flex items-center gap-2 mb-1.5 sm:mb-2">
                        {article.article_category && (
                          <span className="cat-label text-[10px] sm:text-xs text-gold">
                            {catLabel(article.article_category)}
                          </span>
                        )}
                        {article.is_featured && (
                          <span className="text-[10px] sm:text-xs text-yellow-500">
                            ★ {t.article.featured}
                          </span>
                        )}
                      </div>

                      {/* Title */}
                      <h2 className="text-sm sm:text-base font-light text-white/90 mb-1.5 sm:mb-2 group-hover:text-gold transition-colors line-clamp-2">
                        {loc(article as unknown as Record<string, unknown>, "article_title")}
                      </h2>

                      {/* Description */}
                      {article.article_description && (
                        <p className="text-muted text-xs sm:text-sm mb-2 sm:mb-3 flex-1 line-clamp-1 sm:line-clamp-2">
                          {loc(article as unknown as Record<string, unknown>, "article_description")}
                        </p>
                      )}

                      {/* Meta */}
                      <div className="flex items-center justify-between text-[10px] sm:text-xs text-muted mt-auto gap-2">
                        <span className="whitespace-nowrap">
                          {formatDate(article.published_at || article.created_at)}
                        </span>
                        <div className="flex items-center gap-2 sm:gap-4">
                          <span className="whitespace-nowrap">
                            {article.view_count || 0} {t.common.views}
                          </span>
                          {article.rating_count > 0 && (
                            <span className="whitespace-nowrap hidden sm:inline">
                              ★ {article.rating_average.toFixed(1)} ({article.rating_count})
                            </span>
                          )}
                        </div>
                      </div>
                    </div>
                  </article>
                </Link>
                </motion.div>
              ))}
            </div>
          ) : (
            <div className="text-center py-12 sm:py-16">
              <p className="text-sm sm:text-base text-muted">{t.common.noData}</p>
            </div>
          )}

          {/* Pagination */}
          {totalPages > 1 && (
            <div className="flex justify-center items-center gap-1.5 sm:gap-2 mt-8 sm:mt-12">
              <button
                onClick={() => setCurrentPage((p) => Math.max(1, p - 1))}
                disabled={currentPage === 1}
                className="px-3 sm:px-4 py-1.5 sm:py-2 rounded-lg bg-surface text-sm sm:text-base text-white/90 disabled:opacity-50 disabled:cursor-not-allowed hover:bg-[rgba(197,160,89,0.2)] hover:border-gold/50 hover:scale-105 border border-transparent transition-all duration-300"
              >
                {t.common.prev}
              </button>
              <span className="px-3 sm:px-4 py-1.5 sm:py-2 text-xs sm:text-sm text-muted">
                {currentPage} / {totalPages}
              </span>
              <button
                onClick={() => setCurrentPage((p) => Math.min(totalPages, p + 1))}
                disabled={currentPage === totalPages}
                className="px-3 sm:px-4 py-1.5 sm:py-2 rounded-lg bg-surface text-sm sm:text-base text-white/90 disabled:opacity-50 disabled:cursor-not-allowed hover:bg-[rgba(197,160,89,0.2)] hover:border-gold/50 hover:scale-105 border border-transparent transition-all duration-300"
              >
                {t.common.next}
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

export default Articles;
