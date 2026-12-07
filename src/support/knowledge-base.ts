import { HttpError } from "../http/errors";

const ID = /^[A-Za-z0-9._:-]{1,128}$/;
const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const STATUSES = ["draft", "published", "archived"] as const;
const SCHEMA_TYPES = ["inherit", "Article", "TechArticle", "HowTo", "FAQPage", "none"] as const;
const ROBOTS_VALUES = ["inherit", "index,follow", "noindex,follow", "noindex,nofollow", "noindex,nofollow,noarchive"] as const;

export interface KnowledgeArticleInput {
  title: string;
  slug?: string;
  summary?: string;
  bodyMarkdown: string;
  category?: string;
  /** Category IDs assigned to this article; omitted preserves existing assignments on update. */
  categoryIds?: string[];
  tags?: string[];
  status?: "draft" | "published";
  metaTitle?: string;
  metaDescription?: string;
  metaKeywords?: string;
  schemaType?: typeof SCHEMA_TYPES[number];
  robotsMeta?: typeof ROBOTS_VALUES[number];
  sortOrder?: number;
  /** Optimistic concurrency version supplied by the editor when updating. */
  expectedVersion?: number;
}

export interface KnowledgeArticle {
  articleId: string;
  slug: string;
  title: string;
  summary: string;
  bodyMarkdown: string;
  category: string;
  categoryIds: string[];
  tags: string[];
  status: "draft" | "published" | "archived";
  publishedAt: string | null;
  metaTitle: string;
  metaDescription: string;
  metaKeywords: string;
  schemaType: typeof SCHEMA_TYPES[number];
  robotsMeta: typeof ROBOTS_VALUES[number];
  sortOrder: number;
  version: number;
  createdAt: string;
  updatedAt: string;
}

export interface KnowledgeArticleRevision {
  revisionId: string;
  articleId: string;
  version: number;
  actorPrincipalId: string;
  createdAt: string;
  snapshot: Omit<KnowledgeArticle, "articleId" | "createdAt" | "updatedAt">;
}

interface ArticleRow extends Omit<KnowledgeArticle, "categoryIds" | "tags"> { categoryIdsCsv: string; tagsCsv: string }

function cleanText(value: unknown, field: string, min: number, max: number): string {
  if (typeof value !== "string") {
    throw new HttpError(400, `knowledge_${field}_invalid`, `Enter a valid ${field.replace(/[A-Z]/g, m => " " + m.toLowerCase())}.`);
  }
  const text = value.trim();
  if (text.length < min || text.length > max) {
    throw new HttpError(400, `knowledge_${field}_invalid`, `The ${field} must be between ${min} and ${max} characters.`);
  }
  return text;
}

function optionalText(value: unknown, field: string, max: number): string {
  if (value === undefined || value === null) return "";
  return cleanText(value, field, 0, max);
}

function slugify(value: string): string {
  return value.toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 120);
}

function validateInput(input: KnowledgeArticleInput) {
  const title = cleanText(input.title, "title", 3, 160);
  const summary = optionalText(input.summary, "summary", 500);
  const bodyMarkdown = cleanText(input.bodyMarkdown, "bodyMarkdown", 20, 20000);
  const category = input.category === undefined ? "General" : cleanText(input.category, "category", 1, 80);
  const status = input.status ?? "draft";
  if (status !== "draft" && status !== "published") {
    throw new HttpError(400, "knowledge_status_invalid", "New articles can only be saved as draft or published.");
  }
  const suppliedSlug = input.slug === undefined ? "" : cleanText(input.slug, "slug", 0, 180);
  const requestedSlug = suppliedSlug || title;
  const slug = slugify(cleanText(requestedSlug, "slug", 1, 180));
  if (!slug || !SLUG.test(slug)) throw new HttpError(400, "knowledge_slug_invalid", "Use a URL-friendly slug containing letters, numbers and hyphens.");
  const metaTitle = optionalText(input.metaTitle, "metaTitle", 160);
  const metaDescription = optionalText(input.metaDescription, "metaDescription", 320);
  const metaKeywords = optionalText(input.metaKeywords, "metaKeywords", 500);
  const schemaType = input.schemaType ?? "inherit";
  const robotsMeta = input.robotsMeta ?? "inherit";
  if (!SCHEMA_TYPES.includes(schemaType)) throw new HttpError(400, "knowledge_schema_type_invalid", "Choose a supported structured-data schema type.");
  if (!ROBOTS_VALUES.includes(robotsMeta)) throw new HttpError(400, "knowledge_robots_meta_invalid", "Choose a supported search-engine robots directive.");
  const categoryIds = input.categoryIds === undefined ? undefined : (() => {
    if (!Array.isArray(input.categoryIds) || input.categoryIds.length > 20 || input.categoryIds.some(id => typeof id !== "string" || !ID.test(id))) {
      throw new HttpError(400, "knowledge_category_ids_invalid", "Choose up to 20 valid article categories.");
    }
    return [...new Set(input.categoryIds)];
  })();
  const tags = input.tags === undefined ? [] : (() => {
    if (!Array.isArray(input.tags) || input.tags.length > 20 || input.tags.some(tag => typeof tag !== "string")) {
      throw new HttpError(400, "knowledge_tags_invalid", "Choose up to 20 valid article tags.");
    }
    const normalized: string[] = [];
    const seenSlugs = new Set<string>();
    for (const tag of input.tags) {
      const name = cleanText(tag, "tag", 1, 60).replace(/\s+/g, " ");
      const tagSlug = slugify(name).slice(0, 80);
      if (!tagSlug) throw new HttpError(400, "knowledge_tag_invalid", "Each tag must contain letters or numbers.");
      if (!seenSlugs.has(tagSlug)) {
        seenSlugs.add(tagSlug);
        normalized.push(name);
      }
    }
    return normalized;
  })();
  const sortOrder = input.sortOrder ?? 0;
  if (!Number.isSafeInteger(sortOrder) || sortOrder < 0 || sortOrder > 100000) {
    throw new HttpError(400, "knowledge_sort_order_invalid", "Sort order must be a whole number between 0 and 100000.");
  }
  return { title, slug, summary, bodyMarkdown, category, categoryIds, tags, status, metaTitle, metaDescription, metaKeywords, schemaType, robotsMeta, sortOrder };
}

const SELECT_COLUMNS = `article_id AS articleId, slug, title, summary,
  body_markdown AS bodyMarkdown, category, status, published_at AS publishedAt,
  meta_title AS metaTitle, meta_description AS metaDescription, meta_keywords AS metaKeywords,
  schema_type AS schemaType, robots_meta AS robotsMeta, sort_order AS sortOrder, version,
  created_at AS createdAt, updated_at AS updatedAt,
  COALESCE((SELECT group_concat(category_id, ',') FROM (
    SELECT ac.category_id FROM support_knowledge_article_categories ac
    WHERE ac.article_id=support_knowledge_articles.article_id ORDER BY ac.sort_order,ac.category_id
  )), '') AS categoryIdsCsv,
  COALESCE((SELECT group_concat(name, char(31)) FROM (
    SELECT t.name AS name FROM support_knowledge_article_tags at
    JOIN support_knowledge_tags t ON t.tag_id=at.tag_id
    WHERE at.article_id=support_knowledge_articles.article_id
    ORDER BY at.sort_order,at.tag_id
  )), '') AS tagsCsv`;

function snapshot(value: { tags?: string[];
  slug: string; title: string; summary: string; bodyMarkdown: string; category: string; categoryIds?: string[];
  status: KnowledgeArticle["status"]; metaTitle: string; metaDescription: string; metaKeywords: string;
  schemaType: KnowledgeArticle["schemaType"]; robotsMeta: KnowledgeArticle["robotsMeta"]; sortOrder: number;
}, publishedAt: string | null, version: number) {
  return JSON.stringify({ ...value, categoryIds: value.categoryIds ?? [], tags: value.tags ?? [], publishedAt, version });
}

function mapRevision(row: {
  revisionId: string;
  articleId: string;
  version: number;
  actorPrincipalId: string;
  createdAt: string;
  snapshotJson: string;
}): KnowledgeArticleRevision {
  let parsed: unknown;
  try { parsed = JSON.parse(row.snapshotJson); } catch { throw new HttpError(503, "knowledge_revision_corrupt", "An article revision could not be read."); }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new HttpError(503, "knowledge_revision_corrupt", "An article revision could not be read.");
  }
  return { revisionId: row.revisionId, articleId: row.articleId, version: row.version,
    actorPrincipalId: row.actorPrincipalId, createdAt: row.createdAt,
    snapshot: { ...(parsed as KnowledgeArticleRevision["snapshot"]),
      categoryIds: Array.isArray((parsed as { categoryIds?: unknown }).categoryIds)
        ? (parsed as { categoryIds: string[] }).categoryIds : [],
      tags: Array.isArray((parsed as { tags?: unknown }).tags) ? (parsed as { tags: string[] }).tags : [] } };
}

async function duplicateSlug(database: D1Database, slug: string, exceptId?: string): Promise<boolean> {
  const row = await database.prepare(
    "SELECT article_id FROM support_knowledge_articles WHERE slug=? AND (? IS NULL OR article_id<>?) LIMIT 1",
  ).bind(slug, exceptId ?? null, exceptId ?? null).first<{ article_id: string }>();
  return Boolean(row);
}

async function mapArticleRow(row: ArticleRow): Promise<KnowledgeArticle> {
  const { categoryIdsCsv, tagsCsv, ...article } = row;
  return { ...article, categoryIds: categoryIdsCsv ? categoryIdsCsv.split(",").filter(Boolean) : [], tags: tagsCsv ? tagsCsv.split(String.fromCharCode(31)).filter(Boolean) : [] };
}

async function readArticle(database: D1Database, articleId: string): Promise<KnowledgeArticle | null> {
  const row = await database.prepare(`SELECT ${SELECT_COLUMNS} FROM support_knowledge_articles WHERE article_id=? LIMIT 1`)
    .bind(articleId).first<ArticleRow>();
  return row ? mapArticleRow(row) : null;
}

async function syncLegacyCategory(database: D1Database, categoryIds: string[] | undefined, value: { category: string }): Promise<void> {
  if (!categoryIds?.length) return;
  const primary = await database.prepare("SELECT name FROM support_knowledge_categories WHERE category_id=? AND status<>'archived' LIMIT 1")
    .bind(categoryIds[0]).first<{ name: string }>();
  if (primary) value.category = primary.name.slice(0, 80);
}

async function validateCategoryIds(database: D1Database, ids: string[] | undefined): Promise<void> {
  if (ids === undefined || ids.length === 0) return;
  const placeholders = ids.map(() => "?").join(",");
  const result = await database.prepare(`SELECT COUNT(*) AS total FROM support_knowledge_categories
    WHERE category_id IN (${placeholders}) AND status<>'archived'`).bind(...ids).first<{ total: number }>();
  if (!result || result.total !== ids.length) {
    throw new HttpError(400, "knowledge_category_unavailable", "One or more selected categories do not exist or have been archived.");
  }
}

function tagAssignmentStatements(database: D1Database, articleId: string, tags: string[], actorPrincipalId: string, now: string): D1PreparedStatement[] {
  const statements: D1PreparedStatement[] = [];
  for (const [sortOrder, name] of tags.entries()) {
    const slug = slugify(name).slice(0, 80);
    if (!slug) throw new HttpError(400, "knowledge_tag_invalid", "Each tag must contain letters or numbers.");
    statements.push(database.prepare("INSERT OR IGNORE INTO support_knowledge_tags (tag_id,slug,name,created_at) VALUES (?,?,?,?)").bind(crypto.randomUUID(),slug,name,now));
    statements.push(database.prepare("INSERT OR IGNORE INTO support_knowledge_article_tags (article_id,tag_id,assigned_by_principal_id,sort_order,created_at) SELECT ?,tag_id,?,?,? FROM support_knowledge_tags WHERE slug=?").bind(articleId,actorPrincipalId,sortOrder,now,slug));
  }
  return statements;
}
function categoryAssignmentStatements(database: D1Database, articleId: string, ids: string[], actorPrincipalId: string, now: string): D1PreparedStatement[] {
  return ids.map(categoryId => database.prepare(`INSERT INTO support_knowledge_article_categories
    (article_id,category_id,assigned_by_principal_id,sort_order,created_at) VALUES (?,?,?,?,?)`)
    .bind(articleId, categoryId, actorPrincipalId, ids.indexOf(categoryId), now));
}

export async function listKnowledgeArticles(
  database: D1Database,
  options: { status?: string; search?: string; limit?: number; categoryId?: string } = {},
): Promise<{ items: KnowledgeArticle[]; total: number }> {
  const status = options.status ?? "all";
  if (status !== "all" && !STATUSES.includes(status as typeof STATUSES[number])) {
    throw new HttpError(400, "knowledge_status_invalid", "Choose a valid article status.");
  }
  const search = (options.search ?? "").trim();
  if (search.length > 100) throw new HttpError(400, "knowledge_search_invalid", "Search must be 100 characters or fewer.");
  const categoryId = options.categoryId ?? "";
  if (categoryId && !ID.test(categoryId)) throw new HttpError(400, "knowledge_category_invalid", "Choose a valid category.");
  const limit = options.limit ?? 50;
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new HttpError(400, "knowledge_limit_invalid", "Page size must be between 1 and 100.");
  const [rows, count] = await Promise.all([
    database.prepare(`SELECT ${SELECT_COLUMNS} FROM support_knowledge_articles
      WHERE (? = 'all' OR status = ?)
        AND (? = '' OR instr(lower(title), lower(?)) > 0
          OR instr(lower(summary), lower(?)) > 0
          OR instr(lower(body_markdown), lower(?)) > 0
          OR instr(lower(category), lower(?)) > 0
          OR instr(lower(slug), lower(?)) > 0
          OR instr(lower(meta_keywords), lower(?)) > 0
          OR EXISTS (SELECT 1 FROM support_knowledge_article_categories ac JOIN support_knowledge_categories c ON c.category_id=ac.category_id WHERE ac.article_id=support_knowledge_articles.article_id AND instr(lower(c.name),lower(?))>0))
        AND (? = '' OR EXISTS (SELECT 1 FROM support_knowledge_article_categories ac WHERE ac.article_id=support_knowledge_articles.article_id AND ac.category_id=?))
      ORDER BY sort_order ASC, CASE status WHEN 'published' THEN 0 WHEN 'draft' THEN 1 ELSE 2 END, updated_at DESC
      LIMIT ?`).bind(status, status, search, search, search, search, search, search, search, search, categoryId, categoryId, limit).all<ArticleRow>(),
    database.prepare(`SELECT COUNT(*) AS total FROM support_knowledge_articles
      WHERE (? = 'all' OR status = ?)
        AND (? = '' OR instr(lower(title), lower(?)) > 0
          OR instr(lower(summary), lower(?)) > 0
          OR instr(lower(body_markdown), lower(?)) > 0
          OR instr(lower(category), lower(?)) > 0
          OR instr(lower(slug), lower(?)) > 0
          OR instr(lower(meta_keywords), lower(?)) > 0
          OR EXISTS (SELECT 1 FROM support_knowledge_article_categories ac JOIN support_knowledge_categories c ON c.category_id=ac.category_id WHERE ac.article_id=support_knowledge_articles.article_id AND instr(lower(c.name),lower(?))>0))
        AND (? = '' OR EXISTS (SELECT 1 FROM support_knowledge_article_categories ac WHERE ac.article_id=support_knowledge_articles.article_id AND ac.category_id=?))`)
      .bind(status, status, search, search, search, search, search, search, search, search, categoryId, categoryId).first<{ total: number }>(),
  ]);
  if (!rows.success || !count) throw new HttpError(503, "knowledge_articles_unavailable", "Knowledge articles could not be loaded.");
  return { items: await Promise.all(rows.results.map(mapArticleRow)), total: count.total };
}

export async function searchPublishedKnowledge(
  database: D1Database,
  query: string,
  limit = 4,
  categoryId?: string,
  tagSlug?: string,
): Promise<KnowledgeArticle[]> {
  const normalized = query.trim().replace(/[^\p{L}\p{N}\s-]/gu, " ").replace(/\s+/g, " ").slice(0, 300);
  const terms = [...new Set(normalized.split(" ").filter(term => term.length >= 3))].slice(0, 8);
  if (!terms.length && !categoryId && !tagSlug) return [];
  if (categoryId) {
    if (!ID.test(categoryId)) throw new HttpError(400, "knowledge_category_invalid", "Choose a valid category.");
    const category = await database.prepare("SELECT category_id FROM support_knowledge_categories WHERE category_id=? AND status='published' LIMIT 1")
      .bind(categoryId).first<{ category_id: string }>();
    if (!category) return [];
  }
  const where = terms.map(() => "(title LIKE ? OR summary LIKE ? OR body_markdown LIKE ? OR category LIKE ? OR meta_keywords LIKE ? OR EXISTS (SELECT 1 FROM support_knowledge_article_tags at JOIN support_knowledge_tags tg ON tg.tag_id=at.tag_id WHERE at.article_id=support_knowledge_articles.article_id AND tg.name LIKE ?) OR EXISTS (SELECT 1 FROM support_knowledge_article_categories ac JOIN support_knowledge_categories c ON c.category_id=ac.category_id WHERE ac.article_id=support_knowledge_articles.article_id AND c.status='published' AND c.name LIKE ?))").join(" OR ");
  const bindings = terms.flatMap(term => {
    const pattern = `%${term.replace(/[\\\\%_]/g, "\\\\$&")}%`;
    return [pattern, pattern, pattern, pattern, pattern, pattern, pattern];
  });
  const categoryClause = categoryId ? " AND EXISTS (SELECT 1 FROM support_knowledge_article_categories ac WHERE ac.article_id=support_knowledge_articles.article_id AND ac.category_id=?)" : "";
  if (tagSlug && !SLUG.test(tagSlug)) throw new HttpError(400, "knowledge_tag_invalid", "Choose a valid article tag.");
  const tagClause = tagSlug ? " AND EXISTS (SELECT 1 FROM support_knowledge_article_tags at JOIN support_knowledge_tags tg ON tg.tag_id=at.tag_id WHERE at.article_id=support_knowledge_articles.article_id AND tg.slug=?)" : "";
  const searchClause = terms.length ? ` AND (${where})` : "";
  const orderClause = terms.length
    ? "CASE WHEN title LIKE ? THEN 0 WHEN summary LIKE ? THEN 1 ELSE 2 END, "
    : "";
  const orderBindings = terms.length ? [`%${terms[0]}%`, `%${terms[0]}%`] : [];
  const result = await database.prepare(`SELECT ${SELECT_COLUMNS} FROM support_knowledge_articles
    WHERE status='published'${categoryClause}${tagClause}${searchClause}
    ORDER BY ${orderClause}sort_order ASC, updated_at DESC
    LIMIT ?`).bind(...(categoryId ? [categoryId] : []), ...(tagSlug ? [tagSlug] : []), ...bindings, ...orderBindings, Math.max(1, Math.min(50, limit))).all<ArticleRow>();
  if (!result.success) throw new HttpError(503, "knowledge_search_unavailable", "The support knowledge base is temporarily unavailable.");
  return await Promise.all(result.results.map(mapArticleRow));
}

export async function listPublishedKnowledgeArticles(
  database: D1Database,
  limit = 50,
): Promise<KnowledgeArticle[]> {
  const result = await database.prepare(`SELECT ${SELECT_COLUMNS} FROM support_knowledge_articles
    WHERE status='published' ORDER BY sort_order ASC, updated_at DESC
    LIMIT ?`).bind(Math.max(1, Math.min(50, limit))).all<ArticleRow>();
  if (!result.success) throw new HttpError(503, "knowledge_search_unavailable", "The support knowledge base is temporarily unavailable.");
  return await Promise.all(result.results.map(mapArticleRow));
}

export async function getPublishedKnowledgeArticleBySlug(
  database: D1Database,
  slug: string,
): Promise<KnowledgeArticle | null> {
  if (!SLUG.test(slug)) return null;
  const row = await database.prepare(`SELECT ${SELECT_COLUMNS} FROM support_knowledge_articles
    WHERE slug=? AND status='published' LIMIT 1`).bind(slug).first<ArticleRow>();
  return row ? await mapArticleRow(row) : null;
}

export async function createKnowledgeArticle(
  database: D1Database,
  input: KnowledgeArticleInput,
  actorPrincipalId: string,
  now = new Date().toISOString(),
): Promise<KnowledgeArticle> {
  if (!ID.test(actorPrincipalId)) throw new HttpError(400, "knowledge_actor_invalid", "A valid administrator is required.");
  const value = validateInput(input);
  await validateCategoryIds(database, value.categoryIds);
  await syncLegacyCategory(database, value.categoryIds, value);
  const articleId = crypto.randomUUID();
  const publishedAt = value.status === "published" ? now : null;
  try {
    const statements = [
      database.prepare(`INSERT INTO support_knowledge_articles
        (article_id,slug,title,summary,body_markdown,category,status,created_by_principal_id,updated_by_principal_id,
         published_at,meta_title,meta_description,meta_keywords,schema_type,robots_meta,sort_order,version,created_at,updated_at)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,1,?,?)`).bind(articleId, value.slug, value.title, value.summary, value.bodyMarkdown,
          value.category, value.status, actorPrincipalId, actorPrincipalId, publishedAt, value.metaTitle, value.metaDescription,
          value.metaKeywords, value.schemaType, value.robotsMeta, value.sortOrder, now, now),
      database.prepare(`INSERT INTO support_knowledge_article_revisions
        (revision_id,article_id,article_version,snapshot_json,actor_principal_id,created_at)
        SELECT ?,article_id,version,?,?,? FROM support_knowledge_articles WHERE article_id=? AND version=1`)
        .bind(crypto.randomUUID(), snapshot({ ...value, categoryIds: value.categoryIds ?? [] }, publishedAt, 1), actorPrincipalId, now, articleId),
      ...categoryAssignmentStatements(database, articleId, value.categoryIds ?? [], actorPrincipalId, now),
      ...tagAssignmentStatements(database, articleId, value.tags, actorPrincipalId, now),
    ];
    const results = await database.batch(statements);
    if (!results[0]?.success || results[0].meta.changes !== 1 || !results[1]?.success || results[1].meta.changes !== 1) {
      throw new Error("knowledge_article_insert_failed");
    }
  } catch {
    if (await duplicateSlug(database, value.slug)) {
      throw new HttpError(409, "knowledge_slug_conflict", "An article with this slug already exists. Choose a different slug.");
    }
    throw new HttpError(503, "knowledge_article_save_failed", "The article could not be saved. Please retry.");
  }
  const saved = await readArticle(database, articleId);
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
  const current = await readArticle(database, articleId);
  if (!current || current.status === "archived") throw new HttpError(404, "knowledge_article_not_found", "The article was not found.");
  // Omitted tags from older or partial clients preserve existing assignments; [] explicitly clears them.
  if (input.tags === undefined) value.tags = current.tags;
  if (input.expectedVersion !== undefined &&
      (!Number.isSafeInteger(input.expectedVersion) || input.expectedVersion !== current.version)) {
    throw new HttpError(409, "knowledge_article_version_conflict", "This article has a newer version. Reload it before saving your changes.");
  }
  await validateCategoryIds(database, value.categoryIds);
  await syncLegacyCategory(database, value.categoryIds, value);
  const targetCategoryIds = value.categoryIds ?? current.categoryIds;
  const tagsChanged = value.tags.length !== current.tags.length || value.tags.some((tag, index) => current.tags[index] !== tag);
  const categoryIdsChanged = targetCategoryIds.length !== current.categoryIds.length || targetCategoryIds.some(id => !current.categoryIds.includes(id));
  const publishedAt = value.status === "published" ? current.publishedAt ?? now : null;
  const changed = value.slug !== current.slug || value.title !== current.title || value.summary !== current.summary ||
    value.bodyMarkdown !== current.bodyMarkdown || value.category !== current.category || value.status !== current.status ||
    publishedAt !== current.publishedAt || value.metaTitle !== current.metaTitle || value.metaDescription !== current.metaDescription ||
    value.metaKeywords !== current.metaKeywords || value.schemaType !== current.schemaType || value.robotsMeta !== current.robotsMeta ||
    value.sortOrder !== current.sortOrder || categoryIdsChanged || tagsChanged;
  if (!changed) return current;
  if (await duplicateSlug(database, value.slug, articleId)) {
    throw new HttpError(409, "knowledge_slug_conflict", "An article with this slug already exists. Choose a different slug.");
  }
  const nextVersion = current.version + 1;
  const revisionId = crypto.randomUUID();
  const statements = [
    database.prepare(`UPDATE support_knowledge_articles SET
      slug=?,title=?,summary=?,body_markdown=?,category=?,status=?,published_at=?,
      meta_title=?,meta_description=?,meta_keywords=?,schema_type=?,robots_meta=?,sort_order=?,
      version=version+1,updated_by_principal_id=?,updated_at=?
      WHERE article_id=? AND version=? AND status<>'archived'`)
      .bind(value.slug, value.title, value.summary, value.bodyMarkdown, value.category, value.status, publishedAt,
        value.metaTitle, value.metaDescription, value.metaKeywords, value.schemaType, value.robotsMeta, value.sortOrder,
        actorPrincipalId, now, articleId, current.version),
    database.prepare(`INSERT INTO support_knowledge_article_revisions
      (revision_id,article_id,article_version,snapshot_json,actor_principal_id,created_at)
      SELECT ?,article_id,version,?,?,? FROM support_knowledge_articles WHERE article_id=? AND version=?`)
      .bind(revisionId, snapshot({ ...value, categoryIds: targetCategoryIds, tags: value.tags }, publishedAt, nextVersion), actorPrincipalId, now, articleId, nextVersion),
  ];
  if (categoryIdsChanged) {
    statements.push(database.prepare("DELETE FROM support_knowledge_article_categories WHERE article_id=?").bind(articleId));
    statements.push(...categoryAssignmentStatements(database, articleId, targetCategoryIds, actorPrincipalId, now));
  }
  if (tagsChanged) {
    statements.push(database.prepare("DELETE FROM support_knowledge_article_tags WHERE article_id=?").bind(articleId));
    statements.push(...tagAssignmentStatements(database, articleId, value.tags, actorPrincipalId, now));
  }
  const results = await database.batch(statements);
  if (!results[0]?.success || results[0].meta.changes !== 1) {
    throw new HttpError(409, "knowledge_article_version_conflict", "This article changed while you were editing it. Reload the latest version before saving.");
  }
  if (!results[1]?.success || results[1].meta.changes !== 1) {
    throw new HttpError(503, "knowledge_revision_save_failed", "The article was saved but its revision record could not be created.");
  }
  const saved = await readArticle(database, articleId);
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
  const current = await readArticle(database, articleId);
  if (!current || current.status === "archived") throw new HttpError(404, "knowledge_article_not_found", "The article was not found.");
  const nextVersion = current.version + 1;
  const snapshotValue = {
    title: current.title, slug: current.slug, summary: current.summary, bodyMarkdown: current.bodyMarkdown,
    category: current.category, status: "archived" as const, metaTitle: current.metaTitle, tags: current.tags,
    metaDescription: current.metaDescription, metaKeywords: current.metaKeywords,
    schemaType: current.schemaType, robotsMeta: current.robotsMeta, sortOrder: current.sortOrder, categoryIds: current.categoryIds,
  };
  const results = await database.batch([
    database.prepare(`UPDATE support_knowledge_articles
      SET status='archived',version=version+1,updated_by_principal_id=?,updated_at=?
      WHERE article_id=? AND version=? AND status<>'archived'`).bind(actorPrincipalId, now, articleId, current.version),
    database.prepare(`INSERT INTO support_knowledge_article_revisions
      (revision_id,article_id,article_version,snapshot_json,actor_principal_id,created_at)
      SELECT ?,article_id,version,?,?,? FROM support_knowledge_articles WHERE article_id=? AND version=?`)
      .bind(crypto.randomUUID(), snapshot(snapshotValue, current.publishedAt, nextVersion), actorPrincipalId, now, articleId, nextVersion),
  ]);
  if (!results[0]?.success || results[0].meta.changes !== 1) {
    throw new HttpError(409, "knowledge_article_version_conflict", "This article changed while it was being archived. Reload and retry.");
  }
  if (!results[1]?.success || results[1].meta.changes !== 1) {
    throw new HttpError(503, "knowledge_revision_save_failed", "The article was archived but its revision record could not be created.");
  }
}

export async function listKnowledgeArticleRevisions(
  database: D1Database,
  articleId: string,
  limit = 50,
): Promise<KnowledgeArticleRevision[]> {
  if (!ID.test(articleId)) throw new HttpError(400, "knowledge_reference_invalid", "A valid article is required.");
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new HttpError(400, "knowledge_revision_limit_invalid", "Revision page size must be between 1 and 100.");
  const result = await database.prepare(`SELECT revision_id AS revisionId,article_id AS articleId,
    article_version AS version,actor_principal_id AS actorPrincipalId,created_at AS createdAt,snapshot_json AS snapshotJson
    FROM support_knowledge_article_revisions WHERE article_id=? ORDER BY article_version DESC LIMIT ?`)
    .bind(articleId, limit).all<{
      revisionId: string; articleId: string; version: number; actorPrincipalId: string; createdAt: string; snapshotJson: string;
    }>();
  if (!result.success) throw new HttpError(503, "knowledge_revisions_unavailable", "Article revisions could not be loaded.");
  return result.results.map(mapRevision);
}
