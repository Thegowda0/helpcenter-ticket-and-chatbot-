import { HttpError } from "../http/errors";

const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const HASH = /^[a-f0-9]{64}$/;
const SEARCH_BUCKET_MS = 15 * 60 * 1000;

function validateVisitorHash(value: string): void {
  if (!HASH.test(value)) {
    throw new HttpError(400, "knowledge_analytics_key_invalid", "A valid anonymous analytics key is required.");
  }
}

function normalizeNow(now: string): { iso: string; date: string; timestamp: number } {
  const timestamp = Date.parse(now);
  if (!Number.isFinite(timestamp)) {
    throw new HttpError(400, "knowledge_analytics_time_invalid", "The analytics timestamp is invalid.");
  }
  const iso = new Date(timestamp).toISOString();
  return { iso, date: iso.slice(0, 10), timestamp };
}

export async function recordKnowledgeArticleView(
  database: D1Database,
  slug: string,
  visitorKeyHash: string,
  now = new Date().toISOString(),
): Promise<{ recorded: boolean }> {
  validateVisitorHash(visitorKeyHash);
  if (!SLUG.test(slug)) throw new HttpError(404, "knowledge_article_not_found", "This article could not be found.");
  const article = await database.prepare(
    "SELECT article_id FROM support_knowledge_articles WHERE slug=? AND status='published' LIMIT 1",
  ).bind(slug).first<{ article_id: string }>();
  if (!article) throw new HttpError(404, "knowledge_article_not_found", "This article could not be found.");
  const time = normalizeNow(now);
  const result = await database.prepare(`INSERT OR IGNORE INTO support_knowledge_article_views
    (view_id,article_id,visitor_key_hash,view_date,created_at) VALUES (?,?,?,?,?)`)
    .bind(crypto.randomUUID(), article.article_id, visitorKeyHash, time.date, time.iso).run();
  return { recorded: Number(result.meta?.changes ?? 0) > 0 };
}

export async function recordKnowledgeSearchActivity(
  database: D1Database,
  visitorKeyHash: string,
  resultCount: number,
  now = new Date().toISOString(),
): Promise<{ recorded: boolean; hadResults: boolean; bucketStart: string }> {
  validateVisitorHash(visitorKeyHash);
  if (!Number.isInteger(resultCount) || resultCount < 0 || resultCount > 50) {
    throw new HttpError(400, "knowledge_analytics_result_count_invalid", "Search result count must be a whole number between 0 and 50.");
  }
  const time = normalizeNow(now);
  const bucketStart = new Date(Math.floor(time.timestamp / SEARCH_BUCKET_MS) * SEARCH_BUCKET_MS).toISOString();
  const hadResults = resultCount > 0;
  const result = await database.prepare(`INSERT INTO support_knowledge_search_activity
    (activity_id,visitor_key_hash,bucket_start,event_date,had_results,created_at,updated_at)
    VALUES (?,?,?,?,?,?,?)
    ON CONFLICT(visitor_key_hash,bucket_start) DO UPDATE SET
      had_results=excluded.had_results, updated_at=excluded.updated_at`)
    .bind(crypto.randomUUID(), visitorKeyHash, bucketStart, bucketStart.slice(0, 10), hadResults ? 1 : 0, time.iso, time.iso).run();
  return { recorded: Number(result.meta?.changes ?? 0) > 0, hadResults, bucketStart };
}

export interface KnowledgeAnalytics {
  days: number;
  from: string;
  to: string;
  summary: {
    articleViews: number;
    searchSessions: number;
    zeroResultSearches: number;
    zeroResultRate: number;
  };
  daily: Array<{ date: string; articleViews: number; searchSessions: number; zeroResultSearches: number }>;
  topArticles: Array<{ articleId: string; slug: string; title: string; views: number }>;
}

export async function getKnowledgeAnalytics(
  database: D1Database,
  days = 30,
  now = new Date().toISOString(),
): Promise<KnowledgeAnalytics> {
  if (![7, 30, 90].includes(days)) {
    throw new HttpError(400, "knowledge_analytics_days_invalid", "Choose a reporting period of 7, 30 or 90 days.");
  }
  const time = normalizeNow(now);
  const from = new Date(Date.parse(`${time.date}T00:00:00.000Z`) - (days - 1) * 86400000).toISOString().slice(0, 10);
  const [summary, viewRows, searchRows, articleRows] = await Promise.all([
    database.prepare(`SELECT
      (SELECT COUNT(*) FROM support_knowledge_article_views WHERE view_date>=?) AS articleViews,
      (SELECT COUNT(*) FROM support_knowledge_search_activity WHERE event_date>=?) AS searchSessions,
      (SELECT COUNT(*) FROM support_knowledge_search_activity WHERE event_date>=? AND had_results=0) AS zeroResultSearches`)
      .bind(from, from, from).first<{ articleViews: number; searchSessions: number; zeroResultSearches: number }>(),
    database.prepare(`SELECT view_date AS date,COUNT(*) AS total FROM support_knowledge_article_views
      WHERE view_date>=? GROUP BY view_date ORDER BY view_date`).bind(from).all<{ date: string; total: number }>(),
    database.prepare(`SELECT event_date AS date,COUNT(*) AS total,
      SUM(CASE WHEN had_results=0 THEN 1 ELSE 0 END) AS zeroResults
      FROM support_knowledge_search_activity WHERE event_date>=?
      GROUP BY event_date ORDER BY event_date`).bind(from).all<{ date: string; total: number; zeroResults: number }>(),
    database.prepare(`SELECT a.article_id AS articleId,a.slug,a.title,COUNT(v.view_id) AS views
      FROM support_knowledge_article_views v
      JOIN support_knowledge_articles a ON a.article_id=v.article_id
      WHERE v.view_date>=?
      GROUP BY a.article_id,a.slug,a.title
      ORDER BY views DESC,a.title ASC LIMIT 10`).bind(from)
      .all<{ articleId: string; slug: string; title: string; views: number }>(),
  ]);
  if (!summary || !viewRows.success || !searchRows.success || !articleRows.success) {
    throw new HttpError(503, "knowledge_analytics_unavailable", "Knowledge Base analytics could not be loaded.");
  }
  const viewsByDay = new Map(viewRows.results.map(row => [row.date, Number(row.total)]));
  const searchesByDay = new Map(searchRows.results.map(row => [row.date, {
    total: Number(row.total), zeroResults: Number(row.zeroResults),
  }]));
  const daily: KnowledgeAnalytics["daily"] = [];
  for (let offset = 0; offset < days; offset++) {
    const date = new Date(Date.parse(`${from}T00:00:00.000Z`) + offset * 86400000).toISOString().slice(0, 10);
    const searches = searchesByDay.get(date);
    daily.push({
      date,
      articleViews: viewsByDay.get(date) ?? 0,
      searchSessions: searches?.total ?? 0,
      zeroResultSearches: searches?.zeroResults ?? 0,
    });
  }
  const articleViews = Number(summary.articleViews);
  const searchSessions = Number(summary.searchSessions);
  const zeroResultSearches = Number(summary.zeroResultSearches);
  return {
    days, from, to: time.date,
    summary: {
      articleViews, searchSessions, zeroResultSearches,
      zeroResultRate: searchSessions ? Math.round(zeroResultSearches / searchSessions * 1000) / 10 : 0,
    },
    daily,
    topArticles: articleRows.results.map(row => ({ ...row, views: Number(row.views) })),
  };
}

export interface PopularKnowledgeArticle {
  articleId: string;
  slug: string;
  title: string;
  summary: string;
  category: string;
  updatedAt: string;
  views: number;
  readingTimeMinutes: number;
}

/**
 * Public homepage ranking. Counts only anonymous, deduplicated article views;
 * when no usage history exists, updated time provides a stable fallback order.
 */
export async function listPopularPublishedKnowledgeArticles(
  database: D1Database,
  limit = 6,
  offset = 0,
): Promise<PopularKnowledgeArticle[]> {
  const safeLimit = Number.isFinite(limit) ? Math.max(1, Math.min(100, Math.trunc(limit))) : 6;
  const safeOffset = Number.isFinite(offset) ? Math.max(0, Math.min(100000, Math.trunc(offset))) : 0;
  const result = await database.prepare(`SELECT
      a.article_id AS articleId,a.slug,a.title,a.summary,a.category,a.updated_at AS updatedAt,
      a.body_markdown AS bodyMarkdown,COUNT(v.view_id) AS views
    FROM support_knowledge_articles a
    LEFT JOIN support_knowledge_popular_articles curated ON curated.article_id=a.article_id
    LEFT JOIN support_knowledge_article_views v ON v.article_id=a.article_id
    WHERE a.status='published'
    GROUP BY a.article_id,a.slug,a.title,a.summary,a.category,a.updated_at,a.body_markdown,
      curated.article_id,curated.sort_order
    ORDER BY
      CASE WHEN curated.article_id IS NULL THEN 1 ELSE 0 END ASC,
      CASE WHEN curated.article_id IS NULL THEN 2147483647 ELSE curated.sort_order END ASC,
      views DESC,a.updated_at DESC,a.title ASC
    LIMIT ? OFFSET ?`).bind(safeLimit,safeOffset).all<{
      articleId: string; slug: string; title: string; summary: string; category: string;
      updatedAt: string; bodyMarkdown: string; views: number;
    }>();
  if (!result.success) {
    throw new HttpError(503, "knowledge_popular_unavailable", "Popular help articles could not be loaded.");
  }
  return result.results.map(row => ({
    articleId: row.articleId,
    slug: row.slug,
    title: row.title,
    summary: row.summary,
    category: row.category,
    updatedAt: row.updatedAt,
    views: Number(row.views),
    readingTimeMinutes: Math.max(1, Math.ceil(String(row.bodyMarkdown || "").trim().split(/\s+/).filter(Boolean).length / 200)),
  }));
}
