import { HttpError } from "../http/errors";

const ID = /^[A-Za-z0-9._:-]{1,128}$/;
const STATUSES = ["draft", "published", "archived"] as const;

export interface KnowledgeFaqInput {
  question: string;
  answerMarkdown: string;
  categoryId?: string | null;
  articleId?: string | null;
  placement?: "home" | "contact";
  status?: "draft" | "published";
  sortOrder?: number;
  expectedVersion?: number;
}

export interface KnowledgeFaq {
  faqId: string;
  question: string;
  answerMarkdown: string;
  categoryId: string | null;
  categoryName: string | null;
  categorySlug: string | null;
  articleId: string | null;
  articleTitle: string | null;
  placement: "home" | "contact";
  status: "draft" | "published" | "archived";
  sortOrder: number;
  version: number;
  createdAt: string;
  updatedAt: string;
}

export interface KnowledgeFaqRevision {
  revisionId: string;
  faqId: string;
  version: number;
  actorPrincipalId: string;
  createdAt: string;
  snapshot: {
    question: string;
    answerMarkdown: string;
    categoryId: string | null;
    articleId: string | null;
    placement: "home" | "contact";
    status: "draft" | "published" | "archived";
    sortOrder: number;
    version: number;
  };
}

interface FaqRow extends KnowledgeFaq {}

function cleanText(value: unknown, field: string, min: number, max: number): string {
  if (typeof value !== "string") {
    throw new HttpError(400, "knowledge_faq_input_invalid", `Enter a valid ${field}.`);
  }
  const normalized = value.trim();
  if (normalized.length < min || normalized.length > max) {
    throw new HttpError(400, "knowledge_faq_input_invalid", `${field} must be between ${min} and ${max} characters.`);
  }
  return normalized;
}

function validateInput(input: KnowledgeFaqInput, current?: KnowledgeFaq) {
  const question = cleanText(input.question, "question", 5, 240);
  const answerMarkdown = cleanText(input.answerMarkdown, "answer", 10, 12000);
  const categoryId = input.categoryId === undefined ? (current?.categoryId ?? null) : input.categoryId;
  if (categoryId !== null && (typeof categoryId !== "string" || !ID.test(categoryId))) {
    throw new HttpError(400, "knowledge_faq_category_invalid", "Choose a valid FAQ category.");
  }
  const articleId = input.articleId === undefined ? (current?.articleId ?? null) : input.articleId;
  if (articleId !== null && (typeof articleId !== "string" || !ID.test(articleId))) {
    throw new HttpError(400, "knowledge_faq_article_invalid", "Choose a valid article.");
  }
  if (categoryId && articleId) {
    throw new HttpError(400, "knowledge_faq_context_conflict", "Choose either a category or an article for this FAQ.");
  }
  const placement = input.placement ?? current?.placement ?? "home";
  if (placement !== "home" && placement !== "contact") {
    throw new HttpError(400, "knowledge_faq_placement_invalid", "Choose Help Center home or Contact page placement.");
  }
  if (placement === "contact" && (categoryId || articleId)) {
    throw new HttpError(400, "knowledge_faq_context_conflict", "Contact page FAQs cannot also be assigned to an article or category.");
  }
  const status = input.status ?? current?.status ?? "draft";
  if (status !== "draft" && status !== "published") {
    throw new HttpError(400, "knowledge_faq_status_invalid", "Choose draft or published status.");
  }
  const sortOrder = input.sortOrder ?? current?.sortOrder ?? 0;
  if (!Number.isSafeInteger(sortOrder) || sortOrder < 0 || sortOrder > 100000) {
    throw new HttpError(400, "knowledge_faq_sort_invalid", "Sort order must be a whole number between 0 and 100000.");
  }
  return { question, answerMarkdown, categoryId, articleId, placement, status, sortOrder };
}

const SELECT = `f.faq_id AS faqId,f.question,f.answer_markdown AS answerMarkdown,
  f.category_id AS categoryId,c.name AS categoryName,c.slug AS categorySlug,
  f.article_id AS articleId,a.title AS articleTitle,f.placement AS placement,
  f.status,f.sort_order AS sortOrder,f.version,
  f.created_at AS createdAt,f.updated_at AS updatedAt`;

async function ensureCategory(database: D1Database, categoryId: string | null): Promise<void> {
  if (categoryId === null) return;
  const category = await database.prepare(
    "SELECT category_id FROM support_knowledge_categories WHERE category_id=? AND status<>'archived' LIMIT 1",
  ).bind(categoryId).first<{ category_id: string }>();
  if (!category) {
    throw new HttpError(400, "knowledge_faq_category_unavailable", "The selected FAQ category does not exist or has been archived.");
  }
}

async function ensureArticle(database: D1Database, articleId: string | null): Promise<void> {
  if (articleId === null) return;
  const article = await database.prepare(
    "SELECT article_id FROM support_knowledge_articles WHERE article_id=? AND status<>'archived' LIMIT 1",
  ).bind(articleId).first<{ article_id: string }>();
  if (!article) {
    throw new HttpError(400, "knowledge_faq_article_unavailable", "The selected article does not exist or has been archived.");
  }
}

function revisionInsert(
  database: D1Database,
  faqId: string,
  actorPrincipalId: string,
  now: string,
  expectedVersion: number,
): D1PreparedStatement {
  return database.prepare(`INSERT INTO support_knowledge_faq_revisions
    (revision_id,faq_id,faq_version,snapshot_json,actor_principal_id,created_at)
    SELECT ?,faq_id,version,json_object(
      'question',question,'answerMarkdown',answer_markdown,'categoryId',category_id,'articleId',article_id,'placement',placement,
      'status',status,'sortOrder',sort_order,'version',version
    ),?,? FROM support_knowledge_faqs WHERE faq_id=? AND version=?`)
    .bind(crypto.randomUUID(), actorPrincipalId, now, faqId, expectedVersion);
}

async function readFaq(database: D1Database, faqId: string): Promise<KnowledgeFaq | null> {
  return database.prepare(`SELECT ${SELECT} FROM support_knowledge_faqs f
    LEFT JOIN support_knowledge_categories c ON c.category_id=f.category_id
    LEFT JOIN support_knowledge_articles a ON a.article_id=f.article_id
    WHERE f.faq_id=? LIMIT 1`).bind(faqId).first<FaqRow>();
}

export async function listKnowledgeFaqs(
  database: D1Database,
  options: { status?: string; search?: string; categoryId?: string; articleId?: string; placement?: string; limit?: number } = {},
): Promise<{ items: KnowledgeFaq[]; total: number }> {
  const status = options.status ?? "all";
  if (status !== "all" && !STATUSES.includes(status as typeof STATUSES[number])) {
    throw new HttpError(400, "knowledge_faq_status_invalid", "Choose a valid FAQ status.");
  }
  const search = (options.search ?? "").trim();
  if (search.length > 120) {
    throw new HttpError(400, "knowledge_faq_search_invalid", "FAQ search must be 120 characters or fewer.");
  }
  const categoryId = options.categoryId ?? "";
  if (categoryId && !ID.test(categoryId)) {
    throw new HttpError(400, "knowledge_faq_category_invalid", "Choose a valid FAQ category.");
  }
  const articleId = options.articleId ?? "";
  if (articleId && !ID.test(articleId)) {
    throw new HttpError(400, "knowledge_faq_article_invalid", "Choose a valid article.");
  }
  if (categoryId && articleId) {
    throw new HttpError(400, "knowledge_faq_context_conflict", "Filter by either category or article, not both.");
  }
  const placement = options.placement ?? "all";
  if (placement !== "all" && placement !== "home" && placement !== "contact") {
    throw new HttpError(400, "knowledge_faq_placement_invalid", "Choose a valid FAQ placement.");
  }
  const limit = options.limit ?? 100;
  if (!Number.isInteger(limit) || limit < 1 || limit > 200) {
    throw new HttpError(400, "knowledge_faq_limit_invalid", "FAQ page size must be between 1 and 200.");
  }
  const result = await database.prepare(`SELECT ${SELECT} FROM support_knowledge_faqs f
    LEFT JOIN support_knowledge_categories c ON c.category_id=f.category_id
    LEFT JOIN support_knowledge_articles a ON a.article_id=f.article_id
    WHERE (?='all' OR f.status=?)
      AND (?='' OR f.category_id=?)
      AND (?='' OR f.article_id=?)
      AND (?='all' OR f.placement=?)
      AND (?='' OR instr(lower(f.question),lower(?))>0 OR instr(lower(f.answer_markdown),lower(?))>0)
    ORDER BY f.sort_order ASC,f.updated_at DESC,f.faq_id ASC LIMIT ?`)
    .bind(status, status, categoryId, categoryId, articleId, articleId, placement, placement, search, search, search, limit).all<FaqRow>();
  if (!result.success) throw new HttpError(503, "knowledge_faq_list_unavailable", "FAQs could not be loaded.");
  return { items: result.results, total: result.results.length };
}

export async function listPublishedKnowledgeFaqs(
  database: D1Database,
  options: { search?: string; categoryId?: string; articleId?: string; placement?: "home" | "contact"; limit?: number } = {},
): Promise<{ items: KnowledgeFaq[]; total: number }> {
  const search = (options.search ?? "").trim();
  if (search.length > 200) {
    throw new HttpError(400, "knowledge_faq_search_invalid", "FAQ search must be 200 characters or fewer.");
  }
  const categoryId = options.categoryId ?? "";
  if (categoryId && !ID.test(categoryId)) {
    throw new HttpError(400, "knowledge_faq_category_invalid", "Choose a valid FAQ category.");
  }
  const articleId = options.articleId ?? "";
  if (articleId && !ID.test(articleId)) {
    throw new HttpError(400, "knowledge_faq_article_invalid", "Choose a valid article.");
  }
  if (categoryId && articleId) {
    throw new HttpError(400, "knowledge_faq_context_conflict", "Choose FAQs for either a category or an article.");
  }
  const placement = options.placement ?? "home";
  if (placement !== "home" && placement !== "contact") {
    throw new HttpError(400, "knowledge_faq_placement_invalid", "Choose a valid FAQ placement.");
  }
  if (placement === "contact" && (categoryId || articleId)) {
    throw new HttpError(400, "knowledge_faq_context_conflict", "Contact FAQ placement cannot be combined with an article or category.");
  }
  const limit = options.limit ?? 50;
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
    throw new HttpError(400, "knowledge_faq_limit_invalid", "Public FAQ page size must be between 1 and 100.");
  }
  const scope = articleId
    ? "f.article_id=? AND f.category_id IS NULL AND f.placement='home'"
    : categoryId ? "f.category_id=? AND f.article_id IS NULL AND f.placement='home'"
      : "f.category_id IS NULL AND f.article_id IS NULL AND f.placement=?";
  const scopeValues = articleId ? [articleId] : categoryId ? [categoryId] : [placement];
  const result = await database.prepare(`SELECT ${SELECT} FROM support_knowledge_faqs f
    LEFT JOIN support_knowledge_categories c ON c.category_id=f.category_id
    LEFT JOIN support_knowledge_articles a ON a.article_id=f.article_id
    WHERE f.status='published'
      AND (f.category_id IS NULL OR c.status='published')
      AND (f.article_id IS NULL OR a.status='published')
      AND ${scope}
      AND (?='' OR instr(lower(f.question),lower(?))>0
        OR instr(lower(f.answer_markdown),lower(?))>0
        OR instr(lower(COALESCE(c.name,'')),lower(?))>0
        OR instr(lower(COALESCE(a.title,'')),lower(?))>0)
    ORDER BY f.sort_order ASC,f.updated_at DESC,f.faq_id ASC LIMIT ?`)
    .bind(...scopeValues, search, search, search, search, search, limit).all<FaqRow>();
  if (!result.success) throw new HttpError(503, "knowledge_faq_list_unavailable", "FAQs could not be loaded.");
  return { items: result.results, total: result.results.length };
}

export async function createKnowledgeFaq(
  database: D1Database,
  input: KnowledgeFaqInput,
  actorPrincipalId: string,
  now = new Date().toISOString(),
): Promise<KnowledgeFaq> {
  if (!ID.test(actorPrincipalId)) {
    throw new HttpError(400, "knowledge_faq_actor_invalid", "A valid administrator is required.");
  }
  const value = validateInput(input);
  await ensureCategory(database, value.categoryId);
  await ensureArticle(database, value.articleId);
  const faqId = crypto.randomUUID();
  const results = await database.batch([
    database.prepare(`INSERT INTO support_knowledge_faqs
      (faq_id,question,answer_markdown,category_id,article_id,placement,status,sort_order,version,
       created_by_principal_id,updated_by_principal_id,created_at,updated_at)
      VALUES (?,?,?,?,?,?,?,?,1,?,?,?,?)`)
      .bind(faqId,value.question,value.answerMarkdown,value.categoryId,value.articleId,value.placement,value.status,value.sortOrder,
        actorPrincipalId,actorPrincipalId,now,now),
    revisionInsert(database, faqId, actorPrincipalId, now, 1),
  ]);
  if (results.some(result => !result.success) || results[0]?.meta.changes !== 1 || results[1]?.meta.changes !== 1) {
    throw new HttpError(503, "knowledge_faq_save_failed", "The FAQ could not be saved.");
  }
  const saved = await readFaq(database, faqId);
  if (!saved) throw new HttpError(503, "knowledge_faq_save_failed", "The FAQ was saved but could not be loaded.");
  return saved;
}

export async function updateKnowledgeFaq(
  database: D1Database,
  faqId: string,
  input: KnowledgeFaqInput,
  actorPrincipalId: string,
  now = new Date().toISOString(),
): Promise<KnowledgeFaq> {
  if (!ID.test(faqId) || !ID.test(actorPrincipalId)) {
    throw new HttpError(400, "knowledge_faq_reference_invalid", "A valid FAQ and administrator are required.");
  }
  const current = await readFaq(database, faqId);
  if (!current || current.status === "archived") {
    throw new HttpError(404, "knowledge_faq_not_found", "The FAQ was not found.");
  }
  const value = validateInput(input, current);
  await ensureCategory(database, value.categoryId);
  await ensureArticle(database, value.articleId);
  if (input.expectedVersion !== undefined && input.expectedVersion !== current.version) {
    throw new HttpError(409, "knowledge_faq_version_conflict", "This FAQ was changed by another administrator. Reload it before saving.");
  }
  const changed = value.question !== current.question || value.answerMarkdown !== current.answerMarkdown ||
    value.categoryId !== current.categoryId || value.articleId !== current.articleId || value.placement !== current.placement || value.status !== current.status || value.sortOrder !== current.sortOrder;
  if (!changed) return current;
  const results = await database.batch([
    database.prepare(`UPDATE support_knowledge_faqs SET question=?,answer_markdown=?,category_id=?,article_id=?,placement=?,status=?,
      sort_order=?,version=version+1,updated_by_principal_id=?,updated_at=? WHERE faq_id=? AND version=? AND status<>'archived'`)
      .bind(value.question,value.answerMarkdown,value.categoryId,value.articleId,value.placement,value.status,value.sortOrder,
        actorPrincipalId,now,faqId,current.version),
    revisionInsert(database, faqId, actorPrincipalId, now, current.version + 1),
  ]);
  if (results.some(result => !result.success) || results[0]?.meta.changes !== 1 || results[1]?.meta.changes !== 1) {
    throw new HttpError(409, "knowledge_faq_version_conflict", "The FAQ changed while it was being saved. Reload and retry.");
  }
  const saved = await readFaq(database, faqId);
  if (!saved) throw new HttpError(503, "knowledge_faq_save_failed", "The FAQ could not be loaded after saving.");
  return saved;
}

export async function archiveKnowledgeFaq(
  database: D1Database,
  faqId: string,
  actorPrincipalId: string,
  now = new Date().toISOString(),
): Promise<void> {
  if (!ID.test(faqId) || !ID.test(actorPrincipalId)) {
    throw new HttpError(400, "knowledge_faq_reference_invalid", "A valid FAQ and administrator are required.");
  }
  const current = await readFaq(database, faqId);
  if (!current || current.status === "archived") {
    throw new HttpError(404, "knowledge_faq_not_found", "The FAQ was not found.");
  }
  const results = await database.batch([
    database.prepare(`UPDATE support_knowledge_faqs SET status='archived',version=version+1,
      updated_by_principal_id=?,updated_at=? WHERE faq_id=? AND version=? AND status<>'archived'`)
      .bind(actorPrincipalId,now,faqId,current.version),
    revisionInsert(database, faqId, actorPrincipalId, now, current.version + 1),
  ]);
  if (results.some(result => !result.success) || results[0]?.meta.changes !== 1 || results[1]?.meta.changes !== 1) {
    throw new HttpError(409, "knowledge_faq_archive_conflict", "The FAQ changed while it was being archived. Reload and retry.");
  }
}

export async function listKnowledgeFaqRevisions(
  database: D1Database,
  faqId: string,
  limit = 50,
): Promise<KnowledgeFaqRevision[]> {
  if (!ID.test(faqId)) throw new HttpError(400, "knowledge_faq_reference_invalid", "A valid FAQ is required.");
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
    throw new HttpError(400, "knowledge_faq_revision_limit_invalid", "Revision history limit must be between 1 and 100.");
  }
  const result = await database.prepare(`SELECT revision_id AS revisionId,faq_id AS faqId,
      faq_version AS version,actor_principal_id AS actorPrincipalId,created_at AS createdAt,snapshot_json AS snapshotJson
    FROM support_knowledge_faq_revisions WHERE faq_id=? ORDER BY faq_version DESC LIMIT ?`)
    .bind(faqId,limit).all<{ revisionId:string; faqId:string; version:number; actorPrincipalId:string; createdAt:string; snapshotJson:string }>();
  if (!result.success) throw new HttpError(503, "knowledge_faq_revisions_unavailable", "FAQ revision history could not be loaded.");
  return result.results.map(row => {
    let snapshot: KnowledgeFaqRevision["snapshot"];
    try { snapshot = JSON.parse(row.snapshotJson) as KnowledgeFaqRevision["snapshot"]; }
    catch { throw new HttpError(503, "knowledge_faq_revision_invalid", "An FAQ revision could not be read."); }
    return { revisionId:row.revisionId,faqId:row.faqId,version:row.version,
      actorPrincipalId:row.actorPrincipalId,createdAt:row.createdAt,snapshot };
  });
}
