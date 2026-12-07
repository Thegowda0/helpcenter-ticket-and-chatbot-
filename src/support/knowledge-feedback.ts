import { HttpError } from "../http/errors";

const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const HASH = /^[a-f0-9]{64}$/;

export interface KnowledgeArticleFeedbackInput {
  visitorKeyHash: string;
  helpful: boolean;
  comment?: string;
}

export interface KnowledgeArticleFeedbackSummary {
  total: number;
  helpful: number;
  notHelpful: number;
}

export async function submitKnowledgeArticleFeedback(
  database: D1Database,
  slug: string,
  input: KnowledgeArticleFeedbackInput,
  now = new Date().toISOString(),
): Promise<KnowledgeArticleFeedbackSummary> {
  if (!SLUG.test(slug)) throw new HttpError(404, "knowledge_article_not_found", "This article could not be found.");
  if (!HASH.test(input.visitorKeyHash)) throw new HttpError(400, "knowledge_feedback_key_invalid", "A valid feedback key is required.");
  if (typeof input.helpful !== "boolean") throw new HttpError(400, "knowledge_feedback_vote_invalid", "Choose whether this article was helpful.");
  const comment = input.comment === undefined ? "" : input.comment;
  if (typeof comment !== "string" || comment.trim().length > 1000) {
    throw new HttpError(400, "knowledge_feedback_comment_invalid", "Feedback comments must be 1,000 characters or fewer.");
  }
  const article = await database.prepare("SELECT article_id FROM support_knowledge_articles WHERE slug=? AND status='published' LIMIT 1")
    .bind(slug).first<{ article_id: string }>();
  if (!article) throw new HttpError(404, "knowledge_article_not_found", "This article could not be found.");
  const result = await database.prepare(`INSERT INTO support_knowledge_article_feedback
    (feedback_id,article_id,visitor_key_hash,helpful,comment,created_at,updated_at)
    VALUES (?,?,?,?,?,?,?)
    ON CONFLICT(article_id,visitor_key_hash) DO UPDATE SET
      helpful=excluded.helpful,comment=excluded.comment,updated_at=excluded.updated_at`)
    .bind(crypto.randomUUID(), article.article_id, input.visitorKeyHash, input.helpful ? 1 : 0, comment.trim(), now, now).run();
  if (!result.success) throw new HttpError(503, "knowledge_feedback_unavailable", "Feedback could not be saved right now.");
  return getKnowledgeArticleFeedbackSummary(database, article.article_id);
}

export async function getKnowledgeArticleFeedbackSummary(
  database: D1Database,
  articleId: string,
): Promise<KnowledgeArticleFeedbackSummary> {
  const row = await database.prepare(`SELECT COUNT(*) AS total,
    COALESCE(SUM(CASE WHEN helpful=1 THEN 1 ELSE 0 END),0) AS helpful,
    COALESCE(SUM(CASE WHEN helpful=0 THEN 1 ELSE 0 END),0) AS notHelpful
    FROM support_knowledge_article_feedback WHERE article_id=?`)
    .bind(articleId).first<{ total: number; helpful: number; notHelpful: number }>();
  if (!row) throw new HttpError(503, "knowledge_feedback_unavailable", "Feedback totals are temporarily unavailable.");
  return { total: Number(row.total), helpful: Number(row.helpful), notHelpful: Number(row.notHelpful) };
}

export async function getPublishedKnowledgeArticleFeedback(
  database: D1Database,
  slug: string,
): Promise<KnowledgeArticleFeedbackSummary> {
  const article = await database.prepare("SELECT article_id FROM support_knowledge_articles WHERE slug=? AND status='published' LIMIT 1")
    .bind(slug).first<{ article_id: string }>();
  if (!article) throw new HttpError(404, "knowledge_article_not_found", "This article could not be found.");
  return getKnowledgeArticleFeedbackSummary(database, article.article_id);
}

export async function listKnowledgeArticleFeedback(
  database: D1Database,
  limit = 200,
): Promise<{ items: Array<{ feedbackId: string; articleId: string; articleSlug: string; articleTitle: string; helpful: boolean; comment: string; createdAt: string; updatedAt: string }>; total: number; helpful: number; notHelpful: number }> {
  const requested = Math.trunc(limit);
  const bounded = Number.isFinite(requested) ? Math.max(1, Math.min(500, requested || 200)) : 200;
  const [rows, totals] = await Promise.all([
    database.prepare(`SELECT f.feedback_id AS feedbackId,f.article_id AS articleId,a.slug AS articleSlug,
      a.title AS articleTitle,f.helpful,f.comment,f.created_at AS createdAt,f.updated_at AS updatedAt
      FROM support_knowledge_article_feedback f
      JOIN support_knowledge_articles a ON a.article_id=f.article_id
      ORDER BY f.updated_at DESC,f.feedback_id DESC LIMIT ?`).bind(bounded)
      .all<{ feedbackId:string;articleId:string;articleSlug:string;articleTitle:string;helpful:number;comment:string;createdAt:string;updatedAt:string }>(),
    database.prepare(`SELECT COUNT(*) AS total,
      COALESCE(SUM(CASE WHEN helpful=1 THEN 1 ELSE 0 END),0) AS helpful,
      COALESCE(SUM(CASE WHEN helpful=0 THEN 1 ELSE 0 END),0) AS notHelpful
      FROM support_knowledge_article_feedback`).first<{total:number;helpful:number;notHelpful:number}>(),
  ]);
  if (!rows.success || !totals) throw new HttpError(503, "knowledge_feedback_unavailable", "Feedback reports are temporarily unavailable.");
  return {
    items: rows.results.map(row => ({ ...row, helpful: row.helpful === 1 })),
    total: Number(totals.total), helpful: Number(totals.helpful), notHelpful: Number(totals.notHelpful),
  };
}
