import { HttpError } from "../http/errors";

const ARTICLE_ID = /^[A-Za-z0-9._:-]{1,128}$/;
const MAX_CURATED = 100;

export interface CuratedPopularArticle {
  articleId: string;
  slug: string;
  title: string;
  summary: string;
  viewCount: number;
  readingTimeMinutes: number;
  sortOrder: number;
}

function mapArticle(row: {
  articleId: string;
  slug: string;
  title: string;
  summary: string;
  bodyMarkdown: string;
  viewCount: number;
  sortOrder?: number;
}): CuratedPopularArticle {
  const words = String(row.bodyMarkdown || "").trim().split(/\\s+/).filter(Boolean).length;
  return {
    articleId: row.articleId,
    slug: row.slug,
    title: row.title,
    summary: row.summary,
    viewCount: Number(row.viewCount || 0),
    readingTimeMinutes: Math.max(1, Math.ceil(words / 200)),
    sortOrder: Number(row.sortOrder ?? 0),
  };
}

export async function listCuratedPopularArticles(database: D1Database): Promise<CuratedPopularArticle[]> {
  const result = await database.prepare(`SELECT
      a.article_id AS articleId,a.slug,a.title,a.summary,a.body_markdown AS bodyMarkdown,
      p.sort_order AS sortOrder,COUNT(v.view_id) AS viewCount
    FROM support_knowledge_popular_articles p
    JOIN support_knowledge_articles a ON a.article_id=p.article_id
    LEFT JOIN support_knowledge_article_views v ON v.article_id=a.article_id
    WHERE a.status='published'
    GROUP BY a.article_id,a.slug,a.title,a.summary,a.body_markdown,p.sort_order
    ORDER BY p.sort_order ASC,a.title ASC`).all<{
      articleId: string; slug: string; title: string; summary: string; bodyMarkdown: string;
      viewCount: number; sortOrder: number;
    }>();
  if (!result.success) throw new HttpError(503, "knowledge_popular_admin_unavailable", "Curated Popular articles could not be loaded.");
  return result.results.map(mapArticle);
}

export async function searchPublishedArticlesForPopular(
  database: D1Database,
  rawQuery: string,
): Promise<CuratedPopularArticle[]> {
  const query = typeof rawQuery === "string" ? rawQuery.trim() : "";
  if (query.length < 2 || query.length > 120) {
    throw new HttpError(400, "knowledge_popular_search_invalid", "Search must be between 2 and 120 characters.");
  }
  const result = await database.prepare(`SELECT
      a.article_id AS articleId,a.slug,a.title,a.summary,a.body_markdown AS bodyMarkdown,
      COUNT(v.view_id) AS viewCount,0 AS sortOrder
    FROM support_knowledge_articles a
    LEFT JOIN support_knowledge_article_views v ON v.article_id=a.article_id
    WHERE a.status='published'
      AND instr(lower(a.title),lower(?))>0
      AND NOT EXISTS (
        SELECT 1 FROM support_knowledge_popular_articles p WHERE p.article_id=a.article_id
      )
    GROUP BY a.article_id,a.slug,a.title,a.summary,a.body_markdown
    ORDER BY a.title ASC,a.updated_at DESC
    LIMIT 20`).bind(query).all<{
      articleId: string; slug: string; title: string; summary: string; bodyMarkdown: string;
      viewCount: number; sortOrder: number;
    }>();
  if (!result.success) throw new HttpError(503, "knowledge_popular_search_unavailable", "Published articles could not be searched.");
  return result.results.map(mapArticle);
}

export async function replaceCuratedPopularArticles(
  database: D1Database,
  rawIds: unknown,
  now = new Date().toISOString(),
): Promise<{ items: CuratedPopularArticle[]; total: number }> {
  if (!Array.isArray(rawIds) || rawIds.length > MAX_CURATED ||
      rawIds.some(id => typeof id !== "string" || !ARTICLE_ID.test(id))) {
    throw new HttpError(400, "knowledge_popular_ids_invalid", "Choose up to 100 valid published articles.");
  }
  const submitted = rawIds as string[];
  if (new Set(submitted).size !== submitted.length) {
    throw new HttpError(400, "knowledge_popular_ids_duplicate", "An article can appear only once in the curated list.");
  }
  let ids: string[] = [];
  if (submitted.length) {
    const placeholders = submitted.map(() => "?").join(",");
    const valid = await database.prepare(
      `SELECT article_id FROM support_knowledge_articles
        WHERE status='published' AND article_id IN (${placeholders})`,
    ).bind(...submitted).all<{ article_id: string }>();
    if (!valid.success) throw new HttpError(503, "knowledge_popular_save_unavailable", "Published article availability could not be checked.");
    const validSet = new Set(valid.results.map(row => row.article_id));
    ids = submitted.filter(id => validSet.has(id));
  }
  const statements = [
    database.prepare("DELETE FROM support_knowledge_popular_articles"),
    ...ids.map((articleId, index) => database.prepare(
      "INSERT INTO support_knowledge_popular_articles (article_id,sort_order,created_at,updated_at) VALUES (?,?,?,?)",
    ).bind(articleId, index + 1, now, now)),
  ];
  const result = await database.batch(statements);
  if (result.some(item => !item.success)) {
    throw new HttpError(503, "knowledge_popular_save_failed", "The curated Popular order could not be saved.");
  }
  const items = await listCuratedPopularArticles(database);
  return { items, total: items.length };
}
