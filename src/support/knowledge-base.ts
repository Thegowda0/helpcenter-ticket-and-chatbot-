import { HttpError } from "../http/errors";

const ID = /^[A-Za-z0-9._:-]{1,128}$/;
const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const STATUSES = ["draft", "published", "archived"] as const;

export interface KnowledgeArticleInput {
  title: string;
  summary?: string;
  bodyMarkdown: string;
  category?: string;
  status?: "draft" | "published";
}

export interface KnowledgeArticle {
  articleId: string;
  slug: string;
  title: string;
  summary: string;
  bodyMarkdown: string;
  category: string;
  status: "draft" | "published" | "archived";
  publishedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

function cleanText(value: unknown, field: string, min: number, max: number): string {
  if (typeof value !== "string") throw new HttpError(400, `knowledge_${field}_invalid`, `Enter a valid ${field.replace(/[A-Z]/g, m => " " + m.toLowerCase())}.`);
  const text = value.trim();
  if (text.length < min || text.length > max) throw new HttpError(400, `knowledge_${field}_invalid`, `The ${field} must be between ${min} and ${max} characters.`);
  return text;
}

function slugify(value: string): string {
  return value.toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 120);
}

function validateInput(input: KnowledgeArticleInput) {
  const title = cleanText(input.title, "title", 3, 160);
  const summary = input.summary === undefined ? "" : cleanText(input.summary, "summary", 0, 500);
  const bodyMarkdown = cleanText(input.bodyMarkdown, "bodyMarkdown", 20, 20000);
  const category = input.category === undefined ? "General" : cleanText(input.category, "category", 1, 80);
  const status = input.status ?? "draft";
  if (status !== "draft" && status !== "published") throw new HttpError(400, "knowledge_status_invalid", "New articles can only be saved as draft or published.");
  const slug = slugify(title);
  if (!slug) throw new HttpError(400, "knowledge_title_invalid", "The title must contain letters or numbers.");
  return { title, summary, bodyMarkdown, category, status, slug };
}

const SELECT_COLUMNS = `article_id AS articleId, slug, title, summary,
  body_markdown AS bodyMarkdown, category, status, published_at AS publishedAt,
  created_at AS createdAt, updated_at AS updatedAt`;

export async function listKnowledgeArticles(
  database: D1Database,
  options: { status?: string; search?: string; limit?: number } = {},
): Promise<{ items: KnowledgeArticle[]; total: number }> {
  const status = options.status ?? "all";
  if (status !== "all" && !STATUSES.includes(status as typeof STATUSES[number])) {
    throw new HttpError(400, "knowledge_status_invalid", "Choose a valid article status.");
  }
  const search = (options.search ?? "").trim();
  if (search.length > 100) throw new HttpError(400, "knowledge_search_invalid", "Search must be 100 characters or fewer.");
  const limit = options.limit ?? 50;
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new HttpError(400, "knowledge_limit_invalid", "Page size must be between 1 and 100.");
  const pattern = `%${search.replace(/[\\%_]/g, "\\$&")}%`;
  const [rows, count] = await Promise.all([
    database.prepare(`SELECT ${SELECT_COLUMNS} FROM support_knowledge_articles
      WHERE (? = 'all' OR status = ?)
        AND (? = '' OR title LIKE ? ESCAPE '\\' OR summary LIKE ? ESCAPE '\\' OR body_markdown LIKE ? ESCAPE '\\' OR category LIKE ? ESCAPE '\\')
      ORDER BY CASE status WHEN 'published' THEN 0 WHEN 'draft' THEN 1 ELSE 2 END, updated_at DESC
      LIMIT ?`).bind(status, status, search, pattern, pattern, pattern, pattern, limit).all<KnowledgeArticle>(),
    database.prepare("SELECT COUNT(*) AS total FROM support_knowledge_articles WHERE (? = 'all' OR status = ?) AND (? = '' OR title LIKE ? OR summary LIKE ? OR body_markdown LIKE ? OR category LIKE ?)")
      .bind(status, status, search, pattern, pattern, pattern, pattern).first<{ total: number }>(),
  ]);
  if (!rows.success || !count) throw new HttpError(503, "knowledge_articles_unavailable", "Knowledge articles could not be loaded.");
  return { items: rows.results, total: count.total };
}

export async function searchPublishedKnowledge(
  database: D1Database,
  query: string,
  limit = 4,
): Promise<KnowledgeArticle[]> {
  const normalized = query.trim().replace(/[^\p{L}\p{N}\s-]/gu, " ").replace(/\s+/g, " ").slice(0, 300);
  if (!normalized) return [];
  const terms = [...new Set(normalized.split(" ").filter(term => term.length >= 3))].slice(0, 8);
  if (!terms.length) return [];
  const where = terms.map(() => "(title LIKE ? OR summary LIKE ? OR body_markdown LIKE ? OR category LIKE ?)").join(" OR ");
  const bindings = terms.flatMap(term => {
    const pattern = `%${term.replace(/[\\%_]/g, "\\$&")}%`;
    return [pattern, pattern, pattern, pattern];
  });
  const result = await database.prepare(`SELECT ${SELECT_COLUMNS} FROM support_knowledge_articles
    WHERE status='published' AND (${where})
    ORDER BY CASE WHEN title LIKE ? THEN 0 WHEN summary LIKE ? THEN 1 ELSE 2 END, updated_at DESC
    LIMIT ?`).bind(...bindings, `%${terms[0]}%`, `%${terms[0]}%`, Math.max(1, Math.min(6, limit))).all<KnowledgeArticle>();
  if (!result.success) throw new HttpError(503, "knowledge_search_unavailable", "The support knowledge base is temporarily unavailable.");
  return result.results;
}

export async function createKnowledgeArticle(
  database: D1Database,
  input: KnowledgeArticleInput,
  actorPrincipalId: string,
  now = new Date().toISOString(),
): Promise<KnowledgeArticle> {
  if (!ID.test(actorPrincipalId)) throw new HttpError(400, "knowledge_actor_invalid", "A valid administrator is required.");
  const value = validateInput(input);
  const articleId = crypto.randomUUID();
  const slug = value.slug;
  const publishedAt = value.status === "published" ? now : null;
  try {
    const result = await database.prepare(`INSERT INTO support_knowledge_articles
      (article_id,slug,title,summary,body_markdown,category,status,created_by_principal_id,updated_by_principal_id,published_at,created_at,updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`).bind(articleId, slug, value.title, value.summary, value.bodyMarkdown,
        value.category, value.status, actorPrincipalId, actorPrincipalId, publishedAt, now, now).run();
    if (!result.success) throw new Error("insert_failed");
  } catch {
    throw new HttpError(409, "knowledge_slug_conflict", "An article with this title already exists. Choose a different title.");
  }
  const saved = await database.prepare(`SELECT ${SELECT_COLUMNS} FROM support_knowledge_articles WHERE article_id=?`)
    .bind(articleId).first<KnowledgeArticle>();
  if (!saved) throw new HttpError(503, "knowledge_article_save_failed", "The article was created but could not be loaded.");
  return saved;
}

export async function updateKnowledgeArticle(
  database: D1Database,
  articleId: string,
  input: KnowledgeArticleInput,
  actorPrincipalId: string,
  now = new Date().toISOString(),
): Promise<KnowledgeArticle> {
  if (!ID.test(articleId) || !ID.test(actorPrincipalId)) throw new HttpError(400, "knowledge_reference_invalid", "A valid article and administrator are required.");
  const value = validateInput(input);
  const current = await database.prepare("SELECT status,published_at AS publishedAt FROM support_knowledge_articles WHERE article_id=? LIMIT 1")
    .bind(articleId).first<{status:string;publishedAt:string|null}>();
  if (!current || current.status === "archived") throw new HttpError(404, "knowledge_article_not_found", "The article was not found.");
  const publishedAt = value.status === "published" ? current.publishedAt ?? now : null;
  try {
    const result = await database.prepare(`UPDATE support_knowledge_articles SET
      slug=?,title=?,summary=?,body_markdown=?,category=?,status=?,published_at=?,
      updated_by_principal_id=?,updated_at=? WHERE article_id=? AND status<>'archived'`)
      .bind(value.slug, value.title, value.summary, value.bodyMarkdown, value.category,
        value.status, publishedAt, actorPrincipalId, now, articleId).run();
    if (!result.success) throw new Error("update_failed");
  } catch {
    throw new HttpError(409, "knowledge_slug_conflict", "An article with this title already exists. Choose a different title.");
  }
  const saved = await database.prepare(`SELECT ${SELECT_COLUMNS} FROM support_knowledge_articles WHERE article_id=?`)
    .bind(articleId).first<KnowledgeArticle>();
  if (!saved) throw new HttpError(503, "knowledge_article_save_failed", "The article could not be loaded after saving.");
  return saved;
}

export async function archiveKnowledgeArticle(
  database: D1Database,
  articleId: string,
  actorPrincipalId: string,
  now = new Date().toISOString(),
): Promise<void> {
  if (!ID.test(articleId) || !ID.test(actorPrincipalId)) throw new HttpError(400, "knowledge_reference_invalid", "A valid article and administrator are required.");
  const result = await database.prepare(`UPDATE support_knowledge_articles
    SET status='archived',updated_by_principal_id=?,updated_at=?
    WHERE article_id=? AND status<>'archived'`).bind(actorPrincipalId, now, articleId).run();
  if (!result.success) throw new HttpError(503, "knowledge_archive_failed", "The article could not be archived.");
  if ((result.meta.changes ?? 0) !== 1) throw new HttpError(404, "knowledge_article_not_found", "The article was not found.");
}
