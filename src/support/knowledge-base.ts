import { HttpError } from "../http/errors";
import { expandKnowledgeSearchTerms } from "./knowledge-search-synonyms";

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

export interface KnowledgeArticleListItem {
  articleId: string;
  slug: string;
  title: string;
  summary: string;
  category: string;
  categoryIds: string[];
  status: "draft" | "published" | "archived";
  isHidden: boolean;
  viewCount: number;
  sortOrder: number;
  createdAt: string;
  updatedAt: string;
}

export interface KnowledgeArticleRevision {
  revisionId: string;
  articleId: string;
  version: number;
  actorPrincipalId: string;
  createdAt: string;
  snapshot: Omit<KnowledgeArticle, "articleId" | "createdAt" | "updatedAt"> & { archivedFromStatus?: "draft" | "published" };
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
  archivedFromStatus?: "draft" | "published";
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
  options: { status?: string; search?: string; limit?: number; page?: number; categoryId?: string; sortBy?: string; sortDirection?: string } = {},
): Promise<{
  items: KnowledgeArticleListItem[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
  counts: { all: number; published: number; draft: number; hidden: number; archived: number };
}> {
  const status = options.status ?? "all";
  if (!["all", "published", "draft", "hidden", "archived"].includes(status)) {
    throw new HttpError(400, "knowledge_status_invalid", "Choose a valid article status.");
  }
  const search = (options.search ?? "").trim();
  if (search.length > 100) throw new HttpError(400, "knowledge_search_invalid", "Search must be 100 characters or fewer.");
  const categoryId = options.categoryId ?? "";
  if (categoryId && !ID.test(categoryId)) throw new HttpError(400, "knowledge_category_invalid", "Choose a valid category.");
  const limit = options.limit ?? 10;
  if (!Number.isInteger(limit) || limit < 1 || limit > 1000) {
    throw new HttpError(400, "knowledge_limit_invalid", "Page size must be between 1 and 1000.");
  }
  const requestedPage = options.page ?? 1;
  if (!Number.isInteger(requestedPage) || requestedPage < 1 || requestedPage > 1000000) {
    throw new HttpError(400, "knowledge_page_invalid", "Choose a valid article list page.");
  }
  const sortBy = options.sortBy ?? "last_action";
  const sortDirection = options.sortDirection ?? "desc";
  if (!["title", "category", "status", "views", "last_action", "order"].includes(sortBy)) {
    throw new HttpError(400, "knowledge_sort_invalid", "Choose a valid article sort field.");
  }
  if (sortDirection !== "asc" && sortDirection !== "desc") {
    throw new HttpError(400, "knowledge_sort_direction_invalid", "Choose ascending or descending order.");
  }

  const hiddenArticleCondition = "(" +
    "a.status IN ('published','draft') " +
    "AND EXISTS (SELECT 1 FROM support_knowledge_article_categories ac_any WHERE ac_any.article_id=a.article_id) " +
    "AND NOT EXISTS (SELECT 1 FROM support_knowledge_article_categories ac_live " +
      "JOIN support_knowledge_categories c_live ON c_live.category_id=ac_live.category_id " +
      "WHERE ac_live.article_id=a.article_id AND c_live.status='published' " +
      "AND (c_live.parent_category_id IS NULL OR EXISTS (SELECT 1 FROM support_knowledge_categories c_parent " +
        "WHERE c_parent.category_id=c_live.parent_category_id AND c_parent.status='published')))" +
  ")";
  const statusWhere: Record<string, string> = {
    all: "1=1",
    published: "a.status='published' AND NOT " + hiddenArticleCondition,
    draft: "a.status='draft' AND NOT " + hiddenArticleCondition,
    hidden: hiddenArticleCondition,
    archived: "a.status='archived'",
  };
  const where = [statusWhere[status]];
  const params: string[] = [];
  if (search) {
    where.push("(instr(lower(a.title),lower(?))>0 OR instr(lower(a.summary),lower(?))>0 " +
      "OR instr(lower(a.body_markdown),lower(?))>0 OR instr(lower(a.category),lower(?))>0 " +
      "OR instr(lower(a.slug),lower(?))>0 OR instr(lower(a.meta_keywords),lower(?))>0 " +
      "OR EXISTS (SELECT 1 FROM support_knowledge_article_categories ac_search " +
        "JOIN support_knowledge_categories c_search ON c_search.category_id=ac_search.category_id " +
        "WHERE ac_search.article_id=a.article_id AND instr(lower(c_search.name),lower(?))>0))");
    params.push(search, search, search, search, search, search, search);
  }
  if (categoryId) {
    where.push("EXISTS (SELECT 1 FROM support_knowledge_article_categories ac_filter " +
      "WHERE ac_filter.article_id=a.article_id AND ac_filter.category_id=?)");
    params.push(categoryId);
  }
  const whereSql = where.join(" AND ");
  const sortColumns: Record<string, string> = {
    title: "lower(a.title)",
    category: "lower(COALESCE((SELECT c_sort.name FROM support_knowledge_article_categories ac_sort " +
      "JOIN support_knowledge_categories c_sort ON c_sort.category_id=ac_sort.category_id " +
      "WHERE ac_sort.article_id=a.article_id ORDER BY ac_sort.sort_order,c_sort.name LIMIT 1),a.category))",
    status: "CASE WHEN " + hiddenArticleCondition + " THEN 'hidden' WHEN a.status='archived' THEN 'trash' ELSE a.status END",
    views: "viewCount",
    last_action: "a.updated_at",
    order: "a.sort_order",
  };
  const [count, counts] = await Promise.all([
    database.prepare("SELECT COUNT(*) AS total FROM support_knowledge_articles a WHERE " + whereSql)
      .bind(...params).first<{ total: number }>(),
    database.prepare(
      "SELECT COUNT(*) AS all_count," +
      "COALESCE(SUM(CASE WHEN a.status='published' AND NOT " + hiddenArticleCondition + " THEN 1 ELSE 0 END),0) AS published," +
      "COALESCE(SUM(CASE WHEN a.status='draft' AND NOT " + hiddenArticleCondition + " THEN 1 ELSE 0 END),0) AS draft," +
      "COALESCE(SUM(CASE WHEN " + hiddenArticleCondition + " THEN 1 ELSE 0 END),0) AS hidden," +
      "COALESCE(SUM(CASE WHEN a.status='archived' THEN 1 ELSE 0 END),0) AS archived " +
      "FROM support_knowledge_articles a",
    ).first<{ all_count: number; published: number; draft: number; hidden: number; archived: number }>(),
  ]);
  if (!count || !counts) throw new HttpError(503, "knowledge_articles_unavailable", "Knowledge article counts could not be loaded.");
  const totalPages = Math.max(1, Math.ceil(Number(count.total) / limit));
  const page = Math.min(requestedPage, totalPages);
  const offset = (page - 1) * limit;
  const rows = await database.prepare(
    "SELECT a.article_id AS articleId,a.slug,a.title,a.summary,a.category,a.status," +
    "a.sort_order AS sortOrder,a.created_at AS createdAt,a.updated_at AS updatedAt," +
    "COALESCE((SELECT group_concat(category_id, ',') FROM (" +
      "SELECT ac.category_id FROM support_knowledge_article_categories ac " +
      "WHERE ac.article_id=a.article_id ORDER BY ac.sort_order,ac.category_id)), '') AS categoryIdsCsv," +
    "(SELECT COUNT(*) FROM support_knowledge_article_views v WHERE v.article_id=a.article_id) AS viewCount," +
    "CASE WHEN " + hiddenArticleCondition + " THEN 1 ELSE 0 END AS isHidden " +
    "FROM support_knowledge_articles a WHERE " + whereSql +
    " ORDER BY " + sortColumns[sortBy] + " " + sortDirection.toUpperCase() +
    ",a.updated_at DESC,a.created_at DESC,a.article_id ASC LIMIT ? OFFSET ?",
  ).bind(...params, limit, offset).all<{
    articleId: string; slug: string; title: string; summary: string; category: string;
    status: "draft" | "published" | "archived"; sortOrder: number; createdAt: string; updatedAt: string;
    categoryIdsCsv: string; viewCount: number; isHidden: number;
  }>();
  if (!rows.success) throw new HttpError(503, "knowledge_articles_unavailable", "Knowledge articles could not be loaded.");
  return {
    items: rows.results.map(row => ({
      articleId: row.articleId,
      slug: row.slug,
      title: row.title,
      summary: row.summary,
      category: row.category,
      categoryIds: row.categoryIdsCsv ? row.categoryIdsCsv.split(",").filter(Boolean) : [],
      status: row.status,
      isHidden: Boolean(row.isHidden),
      viewCount: Number(row.viewCount ?? 0),
      sortOrder: Number(row.sortOrder ?? 0),
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    })),
    total: Number(count.total),
    page,
    pageSize: limit,
    totalPages,
    counts: {
      all: Number(counts.all_count ?? 0),
      published: Number(counts.published ?? 0),
      draft: Number(counts.draft ?? 0),
      hidden: Number(counts.hidden ?? 0),
      archived: Number(counts.archived ?? 0),
    },
  };
}

const SEARCH_STOP_WORDS = new Set([
  "a","about","after","all","an","and","are","as","at","be","can","could","do","does","for","from",
  "get","how","i","in","is","it","me","my","of","on","or","our","please","the","this","that","to",
  "was","we","what","when","where","which","who","why","with","would","you","your",
]);

function normalizeKnowledgeSearchText(value: string): string {
  return value.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ").trim().replace(/\s+/g, " ");
}

function knowledgeSearchTokens(value: string): string[] {
  return [...new Set(normalizeKnowledgeSearchText(value).split(" ")
    .filter(token => token.length >= 2 && !SEARCH_STOP_WORDS.has(token)))].slice(0, 8);
}

function editDistanceWithin(left: string, right: string, maximum: number): number {
  if (Math.abs(left.length - right.length) > maximum) return maximum + 1;
  if (left === right) return 0;
  if (maximum >= 1 && left.length === right.length) {
    const differences = Array.from({ length: left.length }, (_, index) => index)
      .filter(index => left[index] !== right[index]);
    if (differences.length === 2 && differences[1] === differences[0] + 1 &&
        left[differences[0]] === right[differences[1]] && left[differences[1]] === right[differences[0]]) return 1;
  }
  let previous = Array.from({ length: right.length + 1 }, (_, index) => index);
  for (let row = 1; row <= left.length; row++) {
    const current = [row];
    let minimum = row;
    for (let column = 1; column <= right.length; column++) {
      const cost = left[row - 1] === right[column - 1] ? 0 : 1;
      current[column] = Math.min(current[column - 1] + 1, previous[column] + 1, previous[column - 1] + cost);
      minimum = Math.min(minimum, current[column]);
    }
    if (minimum > maximum) return maximum + 1;
    previous = current;
  }
  return previous[right.length];
}

type SearchField = { text: string; exact: number; prefix: number; fuzzy: number; allowFuzzy: boolean };

function fieldMatchScore(term: string, field: SearchField): number {
  const normalized = normalizeKnowledgeSearchText(field.text);
  if (!normalized) return 0;
  const words = [...new Set(normalized.split(" "))];
  if (words.includes(term)) return field.exact;
  if (words.some(word => word.startsWith(term))) return field.prefix;
  if (!field.allowFuzzy || term.length < 4) return 0;
  const maximum = term.length >= 7 ? 2 : 1;
  return words.some(word => word.length >= 4 && editDistanceWithin(term, word, maximum) <= maximum)
    ? field.fuzzy : 0;
}

function scoreKnowledgeArticle(article: KnowledgeArticle, terms: string[], phrase: string): number {
  const title = { text: article.title, exact: 38, prefix: 29, fuzzy: 23, allowFuzzy: true };
  const summary = { text: article.summary, exact: 18, prefix: 13, fuzzy: 10, allowFuzzy: true };
  const taxonomy = { text: [article.category, ...article.tags].join(" "), exact: 15, prefix: 11, fuzzy: 9, allowFuzzy: true };
  const keywords = { text: article.metaKeywords, exact: 14, prefix: 10, fuzzy: 8, allowFuzzy: true };
  const body = { text: article.bodyMarkdown.slice(0, 6000), exact: 4, prefix: 2, fuzzy: 0, allowFuzzy: false };
  const normalizedPhrase = normalizeKnowledgeSearchText(phrase);
  const normalizedTitle = normalizeKnowledgeSearchText(article.title);
  const normalizedSummary = normalizeKnowledgeSearchText(article.summary);
  let score = 0;
  if (normalizedPhrase && normalizedTitle.includes(normalizedPhrase)) score += 120;
  else if (normalizedPhrase && normalizedTitle.startsWith(normalizedPhrase)) score += 80;
  if (normalizedPhrase && normalizedSummary.includes(normalizedPhrase)) score += 42;
  let matched = 0;
  for (const term of terms) {
    const best = Math.max(
      fieldMatchScore(term, title), fieldMatchScore(term, summary), fieldMatchScore(term, taxonomy),
      fieldMatchScore(term, keywords), fieldMatchScore(term, body),
    );
    if (best > 0) matched++;
    score += best;
  }
  if (matched) score += Math.round((matched / terms.length) * 24);
  return matched ? score : 0;
}

function suggestCorrectedKnowledgeQuery(query: string, articles: KnowledgeArticle[], terms: string[]): string | undefined {
  const frequencies = new Map<string, number>();
  for (const article of articles) {
    const vocabulary = [article.title, article.summary, article.category, article.metaKeywords, ...article.tags].join(" ");
    for (const token of normalizeKnowledgeSearchText(vocabulary).split(" ")) {
      if (token.length >= 3) frequencies.set(token, (frequencies.get(token) ?? 0) + 1);
    }
  }
  if (!frequencies.size) return undefined;
  let changed = false;
  const corrected = normalizeKnowledgeSearchText(query).split(" ").map(token => {
    if (!terms.includes(token)) return token;
    if (frequencies.has(token) || [...frequencies.keys()].some(word => word.startsWith(token))) return token;
    const maximum = token.length >= 7 ? 2 : token.length >= 4 ? 1 : 0;
    if (!maximum) return token;
    const matches = [...frequencies.entries()]
      .map(([word, frequency]) => ({ word, frequency, distance: editDistanceWithin(token, word, maximum) }))
      .filter(item => item.distance <= maximum)
      .sort((left, right) => left.distance - right.distance || right.frequency - left.frequency || left.word.length - right.word.length);
    if (!matches.length) return token;
    changed = true;
    return matches[0].word;
  }).join(" ");
  return changed && corrected !== normalizeKnowledgeSearchText(query) ? corrected : undefined;
}

async function hydrateKnowledgeSearchRows(database: D1Database, candidateRows: ArticleRow[], limit: number): Promise<KnowledgeArticle[]> {
  const ids = candidateRows.slice(0, Math.max(1, Math.min(100, limit))).map(row => row.articleId);
  if (!ids.length) return [];
  const placeholders = ids.map(() => "?").join(",");
  const result = await database.prepare("SELECT " + SELECT_COLUMNS + " FROM support_knowledge_articles " +
    "WHERE status='published' AND article_id IN (" + placeholders + ")").bind(...ids).all<ArticleRow>();
  if (!result.success) throw new HttpError(503, "knowledge_search_unavailable", "The support knowledge base is temporarily unavailable.");
  const byId = new Map<string, KnowledgeArticle>();
  for (const row of result.results) byId.set(row.articleId, await mapArticleRow(row));
  return ids.map(id => byId.get(id)).filter((article): article is KnowledgeArticle => Boolean(article));
}

export async function searchPublishedKnowledgeWithSuggestions(
  database: D1Database,
  query: string,
  limit = 4,
  categoryId?: string,
  tagSlug?: string,
  offset = 0,
): Promise<{ items: KnowledgeArticle[]; total: number; suggestedQuery?: string }> {
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100 ||
      !Number.isSafeInteger(offset) || offset < 0 || offset > 100000) {
    throw new HttpError(400, "knowledge_search_pagination_invalid", "Choose a search page size from 1 to 100 and a valid result offset.");
  }
  const normalizedQuery = query.trim().slice(0, 300);
  const normalized = normalizeKnowledgeSearchText(normalizedQuery);
  const baseTerms = knowledgeSearchTokens(normalizedQuery);
  const terms = await expandKnowledgeSearchTerms(database, normalized, baseTerms);
  if (!terms.length && !categoryId && !tagSlug) return { items: [], total: 0 };
  if (categoryId) {
    if (!ID.test(categoryId)) throw new HttpError(400, "knowledge_category_invalid", "Choose a valid category.");
    const category = await database.prepare("SELECT category_id FROM support_knowledge_categories WHERE category_id=? AND status='published' LIMIT 1")
      .bind(categoryId).first<{ category_id: string }>();
    if (!category) return { items: [], total: 0 };
  }
  if (tagSlug && !SLUG.test(tagSlug)) throw new HttpError(400, "knowledge_tag_invalid", "Choose a valid article tag.");
  const categoryClause = categoryId
    ? " AND EXISTS (SELECT 1 FROM support_knowledge_article_categories ac WHERE ac.article_id=support_knowledge_articles.article_id AND ac.category_id=?)" : "";
  const tagClause = tagSlug
    ? " AND EXISTS (SELECT 1 FROM support_knowledge_article_tags at JOIN support_knowledge_tags tg ON tg.tag_id=at.tag_id WHERE at.article_id=support_knowledge_articles.article_id AND tg.slug=?)" : "";
  const bindings: unknown[] = [];
  if (categoryId) bindings.push(categoryId);
  if (tagSlug) bindings.push(tagSlug);
  const abbreviatedColumns = SELECT_COLUMNS.replace("body_markdown AS bodyMarkdown", "substr(body_markdown,1,6000) AS bodyMarkdown");
  let candidateRows: ArticleRow[] = [];
  if (terms.length) {
    const clauses = terms.map(() => "(title LIKE ? OR summary LIKE ? OR body_markdown LIKE ? OR category LIKE ? OR meta_keywords LIKE ? " +
      "OR EXISTS (SELECT 1 FROM support_knowledge_article_tags at JOIN support_knowledge_tags tg ON tg.tag_id=at.tag_id " +
      "WHERE at.article_id=support_knowledge_articles.article_id AND tg.name LIKE ?) " +
      "OR EXISTS (SELECT 1 FROM support_knowledge_article_categories ac JOIN support_knowledge_categories c ON c.category_id=ac.category_id " +
      "WHERE ac.article_id=support_knowledge_articles.article_id AND c.status='published' AND c.name LIKE ?))").join(" OR ");
    const exactBindings = terms.flatMap(term => {
      const pattern = "%" + term.replace(/[\\%_]/g, "\\$&") + "%";
      return [pattern, pattern, pattern, pattern, pattern, pattern, pattern];
    });
    const exact = await database.prepare("SELECT " + abbreviatedColumns + " FROM support_knowledge_articles " +
      "WHERE status='published'" + categoryClause + tagClause + " AND (" + clauses + ") " +
      "ORDER BY updated_at DESC,sort_order ASC LIMIT 300")
      .bind(...bindings, ...exactBindings).all<ArticleRow>();
    if (!exact.success) throw new HttpError(503, "knowledge_search_unavailable", "The support knowledge base is temporarily unavailable.");
    candidateRows = exact.results;
  }
  if (!candidateRows.length) {
    const order = terms.length ? "updated_at DESC,sort_order ASC" : "sort_order ASC,updated_at DESC";
    const fallback = await database.prepare("SELECT " + abbreviatedColumns + " FROM support_knowledge_articles " +
      "WHERE status='published'" + categoryClause + tagClause + " ORDER BY " + order + " LIMIT 500")
      .bind(...bindings).all<ArticleRow>();
    if (!fallback.success) throw new HttpError(503, "knowledge_search_unavailable", "The support knowledge base is temporarily unavailable.");
    candidateRows = fallback.results;
  }
  const candidates = await Promise.all(candidateRows.map(mapArticleRow));
  if (!terms.length) return { items: await hydrateKnowledgeSearchRows(database, candidateRows.slice(offset, offset + limit), limit), total: candidateRows.length };
  const ranked = candidates
    .map((article, index) => ({ article, row: candidateRows[index], score: scoreKnowledgeArticle(article, terms, normalized) }))
    .filter(item => item.score > 0)
    .sort((left, right) => right.score - left.score
      || left.article.sortOrder - right.article.sortOrder
      || right.article.updatedAt.localeCompare(left.article.updatedAt));
  const total = ranked.length;
  const selectedRows = ranked.slice(offset, offset + limit).map(item => item.row);
  const items = await hydrateKnowledgeSearchRows(database, selectedRows, limit);
  const suggestedQuery = ranked.length ? suggestCorrectedKnowledgeQuery(normalizedQuery, candidates, terms) : undefined;
  return { items, total, ...(suggestedQuery ? { suggestedQuery } : {}) };
}

export async function searchPublishedKnowledge(
  database: D1Database,
  query: string,
  limit = 4,
  categoryId?: string,
  tagSlug?: string,
): Promise<KnowledgeArticle[]> {
  return (await searchPublishedKnowledgeWithSuggestions(database, query, limit, categoryId, tagSlug)).items;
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

export interface PublishedKnowledgeCategoryArticlePage {
  items: Array<KnowledgeArticle & { viewCount: number; readingTimeMinutes: number }>;
  total: number;
  page: number;
  perPage: number;
  totalPages: number;
}

export interface PublishedKnowledgeArticlePage {
  items: KnowledgeArticle[];
  total: number;
  page: number;
  perPage: number;
  totalPages: number;
}

export async function listLatestPublishedKnowledgeArticles(
  database: D1Database,
  page = 1,
  perPage = 10,
): Promise<PublishedKnowledgeArticlePage> {
  if (!Number.isSafeInteger(page) || page < 1 || page > 100000) {
    throw new HttpError(400, "knowledge_latest_page_invalid", "Choose a valid Latest articles page.");
  }
  if (!Number.isSafeInteger(perPage) || perPage < 1 || perPage > 100) {
    throw new HttpError(400, "knowledge_latest_page_size_invalid", "Latest article page size must be between 1 and 100.");
  }
  const count = await database.prepare(
    "SELECT COUNT(*) AS total FROM support_knowledge_articles WHERE status='published'",
  ).first<{ total: number }>();
  if (!count) throw new HttpError(503, "knowledge_latest_unavailable", "Latest help articles could not be loaded.");
  const total = Number(count.total || 0);
  const totalPages = Math.ceil(total / perPage);
  if (totalPages && page > totalPages) return { items: [], total, page, perPage, totalPages };
  const result = await database.prepare(`SELECT ${SELECT_COLUMNS}
    FROM support_knowledge_articles
    WHERE status='published'
    ORDER BY updated_at DESC,created_at DESC,article_id DESC
    LIMIT ? OFFSET ?`).bind(perPage, (page - 1) * perPage).all<ArticleRow>();
  if (!result.success) throw new HttpError(503, "knowledge_latest_unavailable", "Latest help articles could not be loaded.");
  return {
    items: await Promise.all(result.results.map(mapArticleRow)),
    total,
    page,
    perPage,
    totalPages,
  };
}

export async function listPublishedKnowledgeCategoryArticles(
  database: D1Database,
  categoryId: string,
  page = 1,
  perPage = 10,
): Promise<PublishedKnowledgeCategoryArticlePage> {
  if (!ID.test(categoryId)) throw new HttpError(400, "knowledge_category_invalid", "Choose a valid category.");
  if (!Number.isSafeInteger(page) || page < 1 || page > 100000) {
    throw new HttpError(400, "knowledge_category_page_invalid", "Choose a valid article page.");
  }
  if (!Number.isSafeInteger(perPage) || perPage < 1 || perPage > 1000) {
    throw new HttpError(400, "knowledge_category_page_size_invalid", "Category page size must be between 1 and 1000.");
  }
  const category = await database.prepare(
    "SELECT category_id FROM support_knowledge_categories WHERE category_id=? AND status='published' LIMIT 1",
  ).bind(categoryId).first<{ category_id: string }>();
  if (!category) return { items: [], total: 0, page, perPage, totalPages: 0 };

  const totalRow = await database.prepare(`SELECT COUNT(DISTINCT a.article_id) AS total
    FROM support_knowledge_articles a
    JOIN support_knowledge_article_categories ac ON ac.article_id=a.article_id
    WHERE ac.category_id=? AND a.status='published'`)
    .bind(categoryId).first<{ total: number }>();
  if (!totalRow) throw new HttpError(503, "knowledge_category_articles_unavailable", "Category articles could not be loaded.");
  const total = Number(totalRow.total || 0);
  const totalPages = Math.ceil(total / perPage);
  if (totalPages && page > totalPages) {
    return { items: [], total, page, perPage, totalPages };
  }
  const offset = (page - 1) * perPage;
  const result = await database.prepare(`SELECT ${SELECT_COLUMNS}
    FROM support_knowledge_articles
    WHERE status='published'
      AND EXISTS (SELECT 1 FROM support_knowledge_article_categories ac
        WHERE ac.article_id=support_knowledge_articles.article_id AND ac.category_id=?)
    ORDER BY updated_at DESC,created_at DESC
    LIMIT ? OFFSET ?`).bind(categoryId, perPage, offset).all<ArticleRow>();
  if (!result.success) throw new HttpError(503, "knowledge_category_articles_unavailable", "Category articles could not be loaded.");
  const items = await Promise.all(result.results.map(async row => {
    const article = await mapArticleRow(row);
    const views = await database.prepare(
      "SELECT COUNT(*) AS total FROM support_knowledge_article_views WHERE article_id=?",
    ).bind(article.articleId).first<{ total: number }>();
    const words = article.bodyMarkdown.trim().split(/\s+/).filter(Boolean).length;
    return {
      ...article,
      viewCount: Number(views?.total ?? 0),
      readingTimeMinutes: Math.max(1, Math.ceil(words / 200)),
    };
  }));
  return { items, total, page, perPage, totalPages };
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
    archivedFromStatus: current.status,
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


/**
 * Restores a soft-archived article. New archive revisions record the article's
 * pre-archive status; legacy revisions without that field are restored as drafts.
 */
export async function restoreKnowledgeArticle(
  database: D1Database,
  articleId: string,
  actorPrincipalId: string,
  now = new Date().toISOString(),
): Promise<KnowledgeArticle> {
  if (!ID.test(articleId) || !ID.test(actorPrincipalId)) {
    throw new HttpError(400, "knowledge_reference_invalid", "A valid article and administrator are required.");
  }
  const current = await readArticle(database, articleId);
  if (!current || current.status !== "archived") {
    throw new HttpError(404, "knowledge_article_not_archived", "The archived article was not found.");
  }

  const latestRevision = await database.prepare(`SELECT snapshot_json AS snapshotJson
    FROM support_knowledge_article_revisions
    WHERE article_id=? ORDER BY article_version DESC LIMIT 1`)
    .bind(articleId).first<{ snapshotJson: string }>();
  let archivedFromStatus: unknown;
  if (latestRevision?.snapshotJson) {
    try {
      const parsed = JSON.parse(latestRevision.snapshotJson) as { archivedFromStatus?: unknown };
      archivedFromStatus = parsed?.archivedFromStatus;
    } catch {
      archivedFromStatus = undefined;
    }
  }
  const restoredStatus: "draft" | "published" = archivedFromStatus === "published" ? "published" : "draft";
  const publishedAt = restoredStatus === "published" ? current.publishedAt ?? now : null;
  const nextVersion = current.version + 1;
  const snapshotValue = {
    title: current.title,
    slug: current.slug,
    summary: current.summary,
    bodyMarkdown: current.bodyMarkdown,
    category: current.category,
    status: restoredStatus,
    metaTitle: current.metaTitle,
    tags: current.tags,
    metaDescription: current.metaDescription,
    metaKeywords: current.metaKeywords,
    schemaType: current.schemaType,
    robotsMeta: current.robotsMeta,
    sortOrder: current.sortOrder,
    categoryIds: current.categoryIds,
  };

  const results = await database.batch([
    database.prepare(`UPDATE support_knowledge_articles
      SET status=?,published_at=?,version=version+1,updated_by_principal_id=?,updated_at=?
      WHERE article_id=? AND version=? AND status='archived'`)
      .bind(restoredStatus, publishedAt, actorPrincipalId, now, articleId, current.version),
    database.prepare(`INSERT INTO support_knowledge_article_revisions
      (revision_id,article_id,article_version,snapshot_json,actor_principal_id,created_at)
      SELECT ?,article_id,version,?,?,? FROM support_knowledge_articles WHERE article_id=? AND version=?`)
      .bind(crypto.randomUUID(), snapshot(snapshotValue, publishedAt, nextVersion), actorPrincipalId, now, articleId, nextVersion),
  ]);
  if (!results[0]?.success || results[0].meta.changes !== 1) {
    throw new HttpError(409, "knowledge_article_version_conflict", "This article changed while it was being restored. Reload and retry.");
  }
  if (!results[1]?.success || results[1].meta.changes !== 1) {
    throw new HttpError(503, "knowledge_revision_save_failed", "The article was restored but its revision record could not be created.");
  }
  const restored = await readArticle(database, articleId);
  if (!restored) throw new HttpError(503, "knowledge_article_restore_failed", "The article was restored but could not be loaded.");
  return restored;
}

export async function getKnowledgeArticleById(database: D1Database, articleId: string): Promise<KnowledgeArticle | null> {
  if (!ID.test(articleId)) throw new HttpError(400, "knowledge_article_id_invalid", "Choose a valid knowledge article.");
  return readArticle(database, articleId);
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


export interface KnowledgeArticleAutosave {
  articleId: string;
  baseVersion: number;
  fields: { title: string; slug: string; summary: string; bodyMarkdown: string };
  savedAt: string;
  /** True when autosave updated an existing draft record instead of a private recovery copy. */
  draftUpdated?: boolean;
}
function validateAutosaveFields(value: unknown): KnowledgeArticleAutosave["fields"] {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new HttpError(400, "knowledge_autosave_fields_invalid", "Article recovery fields are invalid.");
  }
  const fields = value as Record<string, unknown>;
  const limits = { title: 160, slug: 180, summary: 500, bodyMarkdown: 20000 };
  const result = {} as KnowledgeArticleAutosave["fields"];
  for (const key of Object.keys(limits) as Array<keyof KnowledgeArticleAutosave["fields"]>) {
    const field = fields[key];
    if (typeof field !== "string" || field.length > limits[key]) {
      throw new HttpError(400, "knowledge_autosave_fields_invalid", "Article recovery fields are invalid.");
    }
    result[key] = field;
  }
  return result;
}
function validateAutosaveKey(articleId: string): void {
  if (articleId !== "new" && !ID.test(articleId)) {
    throw new HttpError(400, "knowledge_autosave_article_invalid", "Choose a valid article for autosave.");
  }
}
export async function saveKnowledgeArticleAutosave(
  database: D1Database, articleId: string, baseVersion: number, fieldsInput: unknown,
  principalId: string, now = new Date().toISOString(),
): Promise<KnowledgeArticleAutosave> {
  validateAutosaveKey(articleId);
  if (!ID.test(principalId)) throw new HttpError(400, "knowledge_autosave_actor_invalid", "A valid administrator is required.");
  if (!Number.isSafeInteger(baseVersion) || baseVersion < 0) {
    throw new HttpError(400, "knowledge_autosave_version_invalid", "The article version is invalid.");
  }
  const fields = validateAutosaveFields(fieldsInput);
  if (articleId !== "new") {
    const current = await readArticle(database, articleId);
    if (!current || current.status === "archived") throw new HttpError(404, "knowledge_article_not_found", "The article was not found.");
    if (baseVersion !== current.version) {
      throw new HttpError(409, "knowledge_article_version_conflict", "This article has a newer version. Reload it before continuing.");
    }

    // The reference editor autosaves existing drafts directly to the draft record.
    // Keep the update narrow: editing the body must not replace categories, tags,
    // publication metadata, or create a revision for every debounce cycle.
    if (current.status === "draft") {
      const title = fields.title.trim();
      const summary = fields.summary.trim();
      const bodyMarkdown = fields.bodyMarkdown;
      const requestedSlug = fields.slug.trim() || title;
      const slug = slugify(requestedSlug) || current.slug;
      if (!SLUG.test(slug)) throw new HttpError(400, "knowledge_slug_invalid", "Use a URL-friendly slug containing letters, numbers and hyphens.");
      if (await duplicateSlug(database, slug, articleId)) {
        throw new HttpError(409, "knowledge_slug_conflict", "An article with this slug already exists. Choose a different slug.");
      }
      const changed = title !== current.title || slug !== current.slug || summary !== current.summary || bodyMarkdown !== current.bodyMarkdown;
      let savedVersion = current.version;
      if (changed) {
        const result = await database.prepare(`UPDATE support_knowledge_articles SET
          title=?,slug=?,summary=?,body_markdown=?,version=version+1,
          updated_by_principal_id=?,updated_at=?
          WHERE article_id=? AND version=? AND status='draft'`)
          .bind(title, slug, summary, bodyMarkdown, principalId, now, articleId, current.version).run();
        if (!result.success) throw new HttpError(503, "knowledge_autosave_failed", "The draft could not be autosaved.");
        if (result.meta.changes !== 1) {
          throw new HttpError(409, "knowledge_article_version_conflict", "This article changed while you were editing it. Reload the latest draft before continuing.");
        }
        savedVersion = current.version + 1;
      }
      // Any older per-user recovery copy is now stale because the shared draft
      // itself is the source of truth for all administrators.
      await database.prepare("DELETE FROM support_knowledge_article_autosaves WHERE article_key=?").bind(articleId).run();
      return {
        articleId, baseVersion: savedVersion,
        fields: { title, slug, summary, bodyMarkdown }, savedAt: now, draftUpdated: true,
      };
    }
  }
  const result = await database.prepare(`INSERT INTO support_knowledge_article_autosaves
    (principal_id,article_key,base_version,snapshot_json,saved_at) VALUES (?,?,?,?,?)
    ON CONFLICT(principal_id,article_key) DO UPDATE SET
      base_version=excluded.base_version,snapshot_json=excluded.snapshot_json,saved_at=excluded.saved_at`)
    .bind(principalId, articleId, baseVersion, JSON.stringify(fields), now).run();
  if (!result.success) throw new HttpError(503, "knowledge_autosave_failed", "The article recovery copy could not be saved.");
  return { articleId, baseVersion, fields, savedAt: now };
}
export async function getKnowledgeArticleAutosave(
  database: D1Database, articleId: string, principalId: string,
): Promise<KnowledgeArticleAutosave | null> {
  validateAutosaveKey(articleId);
  if (!ID.test(principalId)) throw new HttpError(400, "knowledge_autosave_actor_invalid", "A valid administrator is required.");
  const row = await database.prepare(`SELECT base_version AS baseVersion,snapshot_json AS snapshotJson,saved_at AS savedAt
    FROM support_knowledge_article_autosaves WHERE principal_id=? AND article_key=?`)
    .bind(principalId, articleId).first<{ baseVersion: number; snapshotJson: string; savedAt: string }>();
  if (!row) return null;
  if (articleId !== "new") {
    const current = await readArticle(database, articleId);
    if (!current || current.status === "archived" || current.version !== row.baseVersion) return null;
  }
  let fields: KnowledgeArticleAutosave["fields"];
  try { fields = validateAutosaveFields(JSON.parse(row.snapshotJson)); }
  catch { throw new HttpError(503, "knowledge_autosave_corrupt", "The article recovery copy could not be read."); }
  return { articleId, baseVersion: row.baseVersion, fields, savedAt: row.savedAt };
}
export async function deleteKnowledgeArticleAutosave(
  database: D1Database, articleId: string, principalId: string,
): Promise<void> {
  validateAutosaveKey(articleId);
  if (!ID.test(principalId)) throw new HttpError(400, "knowledge_autosave_actor_invalid", "A valid administrator is required.");
  const result = await database.prepare("DELETE FROM support_knowledge_article_autosaves WHERE principal_id=? AND article_key=?")
    .bind(principalId, articleId).run();
  if (!result.success) throw new HttpError(503, "knowledge_autosave_delete_failed", "The article recovery copy could not be cleared.");
}
