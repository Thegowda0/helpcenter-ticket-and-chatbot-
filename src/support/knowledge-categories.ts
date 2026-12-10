import { HttpError } from "../http/errors";

const ID = /^[A-Za-z0-9._:-]{1,128}$/;
const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const STATUSES = ["draft", "published", "archived"] as const;

export interface KnowledgeCategory {
  categoryId: string;
  slug: string;
  name: string;
  description: string;
  iconClass: string;
  parentCategoryId: string | null;
  status: "draft" | "published" | "archived";
  sortOrder: number;
  articleCount: number;
  depth: number;
  version: number;
  createdAt: string;
  updatedAt: string;
}

export interface KnowledgeCategoryInput {
  name: string;
  slug?: string;
  description?: string;
  iconClass?: string;
  parentCategoryId?: string | null;
  status?: "draft" | "published";
  sortOrder?: number;
}

interface CategoryRow extends Omit<KnowledgeCategory, "depth"> {}

function text(value: unknown, field: string, min: number, max: number): string {
  if (typeof value !== "string") throw new HttpError(400, "knowledge_category_input_invalid", `Enter a valid ${field}.`);
  const normalized = value.trim();
  if (normalized.length < min || normalized.length > max) {
    throw new HttpError(400, "knowledge_category_input_invalid", `${field} must be between ${min} and ${max} characters.`);
  }
  return normalized;
}

function slugify(value: string): string {
  return value.toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 140);
}

function validate(input: KnowledgeCategoryInput, currentIconClass?: string) {
  const name = text(input.name, "category name", 1, 100);
  const description = input.description === undefined || input.description === null ? "" : text(input.description, "description", 0, 500);
  const iconClass = input.iconClass === undefined ? (currentIconClass || "fa-folder") : text(input.iconClass, "iconClass", 1, 120);
  if (!/^[a-zA-Z0-9_-]+(?:\s+[a-zA-Z0-9_-]+)*$/.test(iconClass)) {
    throw new HttpError(400, "knowledge_category_icon_invalid", "Use valid Font Awesome CSS class names.");
  }
  const suppliedSlug = input.slug === undefined || input.slug === null ? "" : text(input.slug, "slug", 0, 180);
  const slug = slugify(suppliedSlug || name);
  if (!slug || !SLUG.test(slug)) throw new HttpError(400, "knowledge_category_slug_invalid", "Use a URL-friendly category slug.");
  const parentCategoryId = input.parentCategoryId === undefined ? null : input.parentCategoryId;
  if (parentCategoryId !== null && (typeof parentCategoryId !== "string" || !ID.test(parentCategoryId))) {
    throw new HttpError(400, "knowledge_category_parent_invalid", "Choose a valid parent category.");
  }
  const status = input.status ?? "published";
  if (status !== "draft" && status !== "published") throw new HttpError(400, "knowledge_category_status_invalid", "Choose draft or published status.");
  const sortOrder = input.sortOrder ?? 0;
  if (!Number.isSafeInteger(sortOrder) || sortOrder < 0 || sortOrder > 100000) {
    throw new HttpError(400, "knowledge_category_sort_invalid", "Sort order must be a whole number between 0 and 100000.");
  }
  return { name, slug, description, iconClass, parentCategoryId, status, sortOrder };
}

const SELECT = `c.category_id AS categoryId,c.slug,c.name,c.description,c.icon_class AS iconClass,
  c.parent_category_id AS parentCategoryId,c.status,c.sort_order AS sortOrder,
  c.version,c.created_at AS createdAt,c.updated_at AS updatedAt,
  (SELECT COUNT(*) FROM support_knowledge_article_categories ac
    JOIN support_knowledge_articles a ON a.article_id=ac.article_id
    WHERE ac.category_id=c.category_id AND a.status<>'archived') AS articleCount`;

async function ensureParent(database: D1Database, parentId: string | null, categoryId?: string): Promise<void> {
  if (!parentId) return;
  if (categoryId && parentId === categoryId) {
    throw new HttpError(400, "knowledge_category_cycle", "A category cannot be its own parent.");
  }
  const parent = await database.prepare("SELECT category_id FROM support_knowledge_categories WHERE category_id=? AND status<>'archived' LIMIT 1")
    .bind(parentId).first<{ category_id: string }>();
  if (!parent) throw new HttpError(400, "knowledge_category_parent_invalid", "The selected parent category does not exist or is archived.");
  if (categoryId) {
    const cycle = await database.prepare(`WITH RECURSIVE ancestors(category_id,parent_category_id) AS (
      SELECT category_id,parent_category_id FROM support_knowledge_categories WHERE category_id=?
      UNION ALL
      SELECT c.category_id,c.parent_category_id FROM support_knowledge_categories c
        JOIN ancestors a ON c.category_id=a.parent_category_id
    ) SELECT 1 AS found FROM ancestors WHERE category_id=? LIMIT 1`).bind(parentId, categoryId).first<{ found: number }>();
    if (cycle) throw new HttpError(400, "knowledge_category_cycle", "A category cannot be moved beneath one of its own descendants.");
  }
}

async function ensureUniqueSlug(database: D1Database, slug: string, exceptId?: string): Promise<void> {
  const row = await database.prepare("SELECT category_id FROM support_knowledge_categories WHERE slug=? AND (? IS NULL OR category_id<>?) LIMIT 1")
    .bind(slug, exceptId ?? null, exceptId ?? null).first<{ category_id: string }>();
  if (row) throw new HttpError(409, "knowledge_category_slug_conflict", "A category with this slug already exists.");
}

function withDepth(rows: CategoryRow[]): KnowledgeCategory[] {
  const byId = new Map(rows.map(row => [row.categoryId, row]));
  const children = new Map<string | null, CategoryRow[]>();
  for (const row of rows) {
    const key = row.parentCategoryId && byId.has(row.parentCategoryId) ? row.parentCategoryId : null;
    const group = children.get(key) ?? [];
    group.push(row);
    children.set(key, group);
  }
  const ordered: KnowledgeCategory[] = [];
  const visit = (parentId: string | null, depth: number, ancestors: Set<string>) => {
    for (const row of children.get(parentId) ?? []) {
      if (ancestors.has(row.categoryId) || depth > 50) continue;
      ordered.push({ ...row, depth });
      const next = new Set(ancestors);
      next.add(row.categoryId);
      visit(row.categoryId, depth + 1, next);
    }
  };
  visit(null, 0, new Set());
  return ordered;
}

export async function listPublishedKnowledgeCategories(database: D1Database): Promise<{ items: KnowledgeCategory[]; total: number }> {
  const result = await database.prepare(`SELECT c.category_id AS categoryId,c.slug,c.name,c.description,c.icon_class AS iconClass,
      c.parent_category_id AS parentCategoryId,c.status,c.sort_order AS sortOrder,c.version,
      c.created_at AS createdAt,c.updated_at AS updatedAt,
      (SELECT COUNT(*) FROM support_knowledge_article_categories ac
        JOIN support_knowledge_articles a ON a.article_id=ac.article_id
        WHERE ac.category_id=c.category_id AND a.status='published') AS articleCount
    FROM support_knowledge_categories c WHERE c.status='published'
    ORDER BY COALESCE(c.parent_category_id,''),c.sort_order,c.name`).all<CategoryRow>();
  if (!result.success) throw new HttpError(503, "knowledge_categories_unavailable", "Knowledge categories could not be loaded.");
  const items = withDepth(result.results);
  return { items, total: items.length };
}

export async function listKnowledgeCategories(
  database: D1Database,
  options: { status?: string; search?: string } = {},
): Promise<{ items: KnowledgeCategory[]; total: number }> {
  const status = options.status ?? "all";
  if (status !== "all" && !STATUSES.includes(status as typeof STATUSES[number])) {
    throw new HttpError(400, "knowledge_category_status_invalid", "Choose a valid category status.");
  }
  const search = (options.search ?? "").trim();
  if (search.length > 100) throw new HttpError(400, "knowledge_category_search_invalid", "Search must be 100 characters or fewer.");
  const result = await database.prepare(`SELECT ${SELECT} FROM support_knowledge_categories c
    WHERE (?='all' OR c.status=?) AND (?='' OR instr(lower(c.name),lower(?))>0
      OR instr(lower(c.slug),lower(?))>0 OR instr(lower(c.description),lower(?))>0)
    ORDER BY COALESCE(c.parent_category_id,''),c.sort_order,c.name`)
    .bind(status, status, search, search, search, search).all<CategoryRow>();
  if (!result.success) throw new HttpError(503, "knowledge_categories_unavailable", "Knowledge categories could not be loaded.");
  const items = withDepth(result.results);
  return { items, total: items.length };
}

export async function createKnowledgeCategory(
  database: D1Database,
  input: KnowledgeCategoryInput,
  actorPrincipalId: string,
  now = new Date().toISOString(),
): Promise<KnowledgeCategory> {
  if (!ID.test(actorPrincipalId)) throw new HttpError(400, "knowledge_category_actor_invalid", "A valid administrator is required.");
  const value = validate(input);
  await ensureParent(database, value.parentCategoryId);
  await ensureUniqueSlug(database, value.slug);
  const categoryId = crypto.randomUUID();
  const result = await database.prepare(`INSERT INTO support_knowledge_categories
    (category_id,slug,name,description,icon_class,parent_category_id,status,sort_order,created_by_principal_id,updated_by_principal_id,created_at,updated_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`).bind(categoryId,value.slug,value.name,value.description,value.iconClass,value.parentCategoryId,
      value.status,value.sortOrder,actorPrincipalId,actorPrincipalId,now,now).run();
  if (!result.success || result.meta.changes !== 1) throw new HttpError(503, "knowledge_category_save_failed", "The category could not be saved.");
  const saved = await database.prepare(`SELECT ${SELECT} FROM support_knowledge_categories c WHERE c.category_id=?`).bind(categoryId).first<CategoryRow>();
  if (!saved) throw new HttpError(503, "knowledge_category_save_failed", "The category was created but could not be loaded.");
  return { ...saved, depth: 0 };
}

export async function updateKnowledgeCategory(
  database: D1Database,
  categoryId: string,
  input: KnowledgeCategoryInput,
  actorPrincipalId: string,
  now = new Date().toISOString(),
): Promise<KnowledgeCategory> {
  if (!ID.test(categoryId) || !ID.test(actorPrincipalId)) throw new HttpError(400, "knowledge_category_reference_invalid", "A valid category and administrator are required.");
  const current = await database.prepare("SELECT category_id,version,icon_class FROM support_knowledge_categories WHERE category_id=? LIMIT 1")
    .bind(categoryId).first<{ category_id: string; version: number; icon_class: string }>();
  if (!current) throw new HttpError(404, "knowledge_category_not_found", "The category was not found.");
  const value = validate(input, current.icon_class);
  await ensureParent(database, value.parentCategoryId, categoryId);
  await ensureUniqueSlug(database, value.slug, categoryId);
  const updated = await database.prepare(`UPDATE support_knowledge_categories SET
    slug=?,name=?,description=?,icon_class=?,parent_category_id=?,status=?,sort_order=?,version=version+1,
    updated_by_principal_id=?,updated_at=? WHERE category_id=? AND version=?`)
    .bind(value.slug,value.name,value.description,value.iconClass,value.parentCategoryId,value.status,value.sortOrder,
      actorPrincipalId,now,categoryId,current.version).run();
  if (!updated.success || updated.meta.changes !== 1) throw new HttpError(409, "knowledge_category_version_conflict", "The category changed while you were editing it. Reload and retry.");
  const saved = await database.prepare(`SELECT ${SELECT} FROM support_knowledge_categories c WHERE c.category_id=?`).bind(categoryId).first<CategoryRow>();
  if (!saved) throw new HttpError(503, "knowledge_category_save_failed", "The category could not be loaded after saving.");
  return { ...saved, depth: 0 };
}

export async function archiveKnowledgeCategory(
  database: D1Database,
  categoryId: string,
  actorPrincipalId: string,
  now = new Date().toISOString(),
): Promise<void> {
  if (!ID.test(categoryId) || !ID.test(actorPrincipalId)) throw new HttpError(400, "knowledge_category_reference_invalid", "A valid category and administrator are required.");
  const current = await database.prepare("SELECT category_id FROM support_knowledge_categories WHERE category_id=? AND status<>'archived' LIMIT 1")
    .bind(categoryId).first<{ category_id: string }>();
  if (!current) throw new HttpError(404, "knowledge_category_not_found", "The category was not found.");
  const children = await database.prepare("SELECT COUNT(*) AS total FROM support_knowledge_categories WHERE parent_category_id=? AND status<>'archived'")
    .bind(categoryId).first<{ total: number }>();
  if (children && children.total > 0) throw new HttpError(409, "knowledge_category_has_children", "Move or archive this category's subcategories before archiving it.");
  const result = await database.prepare(`UPDATE support_knowledge_categories SET status='archived',
    version=version+1,updated_by_principal_id=?,updated_at=? WHERE category_id=? AND status<>'archived'`)
    .bind(actorPrincipalId,now,categoryId).run();
  if (!result.success || result.meta.changes !== 1) throw new HttpError(409, "knowledge_category_archive_conflict", "The category could not be archived. Reload and retry.");
}


export async function restoreKnowledgeCategory(
  database: D1Database,
  categoryId: string,
  actorPrincipalId: string,
  now = new Date().toISOString(),
): Promise<void> {
  if (!ID.test(categoryId) || !ID.test(actorPrincipalId)) {
    throw new HttpError(400, "knowledge_category_reference_invalid", "A valid category and administrator are required.");
  }
  const current = await database.prepare("SELECT parent_category_id AS parentCategoryId FROM support_knowledge_categories WHERE category_id=? AND status='archived' LIMIT 1")
    .bind(categoryId).first<{ parentCategoryId: string | null }>();
  if (!current) throw new HttpError(409, "knowledge_category_restore_conflict", "The category is no longer in Trash. Refresh and retry.");
  if (current.parentCategoryId) {
    const parent = await database.prepare("SELECT status FROM support_knowledge_categories WHERE category_id=? LIMIT 1")
      .bind(current.parentCategoryId).first<{ status: string }>();
    if (!parent || parent.status === "archived") {
      throw new HttpError(409, "knowledge_category_parent_archived", "Restore the parent category first.");
    }
  }
  const result = await database.prepare(`UPDATE support_knowledge_categories
    SET status='draft',version=version+1,updated_by_principal_id=?,updated_at=?
    WHERE category_id=? AND status='archived'`).bind(actorPrincipalId, now, categoryId).run();
  if (!result.success) throw new HttpError(503, "knowledge_category_restore_failed", "The category could not be restored.");
  if (result.meta.changes !== 1) throw new HttpError(409, "knowledge_category_restore_conflict", "The category is no longer in Trash. Refresh and retry.");
}

export async function permanentlyDeleteKnowledgeCategory(
  database: D1Database,
  categoryId: string,
  actorPrincipalId: string,
): Promise<void> {
  if (!ID.test(categoryId) || !ID.test(actorPrincipalId)) {
    throw new HttpError(400, "knowledge_category_reference_invalid", "A valid category and administrator are required.");
  }
  const current = await database.prepare("SELECT category_id FROM support_knowledge_categories WHERE category_id=? AND status='archived' LIMIT 1")
    .bind(categoryId).first<{ category_id: string }>();
  if (!current) throw new HttpError(409, "knowledge_category_delete_requires_trash", "Only categories in Trash can be permanently deleted.");
  const dependencies = await database.prepare(`SELECT
      (SELECT COUNT(*) FROM support_knowledge_categories WHERE parent_category_id=?) AS children,
      (SELECT COUNT(*) FROM support_knowledge_article_categories WHERE category_id=?) AS articleLinks`)
    .bind(categoryId, categoryId).first<{ children: number; articleLinks: number }>();
  if (!dependencies) throw new HttpError(503, "knowledge_category_delete_check_failed", "Category dependencies could not be checked.");
  if (dependencies.children > 0 || dependencies.articleLinks > 0) {
    throw new HttpError(409, "knowledge_category_has_dependencies", "This category still has subcategories or article assignments. Remove those references before permanent deletion.");
  }
  const result = await database.prepare("DELETE FROM support_knowledge_categories WHERE category_id=? AND status='archived' AND NOT EXISTS (SELECT 1 FROM support_knowledge_categories WHERE parent_category_id=?) AND NOT EXISTS (SELECT 1 FROM support_knowledge_article_categories WHERE category_id=?)")
    .bind(categoryId, categoryId, categoryId).run();
  if (!result.success) throw new HttpError(503, "knowledge_category_delete_failed", "The category could not be permanently deleted.");
  if (result.meta.changes !== 1) throw new HttpError(409, "knowledge_category_delete_conflict", "The category changed or gained dependencies. Refresh and retry.");
}

export async function bulkUpdateKnowledgeCategories(
  database: D1Database,
  categoryIds: unknown,
  action: unknown,
  actorPrincipalId: string,
  now = new Date().toISOString(),
): Promise<{ action: "archive" | "restore" | "publish" | "hide" | "permanent_delete" | "empty_trash"; categoryIds: string[]; total: number }> {
  const actions = ["archive", "restore", "publish", "hide", "permanent_delete", "empty_trash"] as const;
  if (!ID.test(actorPrincipalId)) throw new HttpError(400, "knowledge_category_actor_invalid", "A valid administrator is required.");
  if (!actions.includes(action as typeof actions[number])) throw new HttpError(400, "knowledge_category_bulk_action_invalid", "Choose a valid category action.");

  let ids: string[];
  if (action === "empty_trash") {
    const trash = await database.prepare("SELECT category_id AS categoryId FROM support_knowledge_categories WHERE status='archived' ORDER BY updated_at,category_id LIMIT 101")
      .all<{ categoryId: string }>();
    if (!trash.success) throw new HttpError(503, "knowledge_category_bulk_unavailable", "Trash could not be loaded.");
    if (trash.results.length > 100) throw new HttpError(409, "knowledge_category_trash_batch_limit", "Trash contains more than 100 categories. Select and delete them in smaller batches.");
    ids = trash.results.map(row => row.categoryId);
    if (!ids.length) return { action, categoryIds: [], total: 0 };
  } else {
    if (!Array.isArray(categoryIds) || categoryIds.length < 1 || categoryIds.length > 100 ||
        categoryIds.some(id => typeof id !== "string" || !ID.test(id))) {
      throw new HttpError(400, "knowledge_category_bulk_selection_invalid", "Select between 1 and 100 valid categories.");
    }
    ids = categoryIds as string[];
  }
  if (new Set(ids).size !== ids.length) throw new HttpError(400, "knowledge_category_bulk_duplicate", "A category can only be selected once.");
  const placeholders = ids.map(() => "?").join(",");
  const expectedStatuses = action === "archive" ? ["published", "draft"]
    : action === "restore" || action === "permanent_delete" || action === "empty_trash" ? ["archived"]
    : action === "publish" ? ["draft"] : ["published"];
  const statusPlaceholders = expectedStatuses.map(() => "?").join(",");
  const current = await database.prepare(`SELECT category_id AS categoryId,parent_category_id AS parentCategoryId
    FROM support_knowledge_categories WHERE category_id IN (${placeholders}) AND status IN (${statusPlaceholders})`)
    .bind(...ids, ...expectedStatuses).all<{ categoryId: string; parentCategoryId: string | null }>();
  if (!current.success) throw new HttpError(503, "knowledge_category_bulk_unavailable", "Selected categories could not be loaded.");
  if (current.results.length !== ids.length) throw new HttpError(409, "knowledge_category_bulk_stale", "One or more selected categories changed. Refresh and retry.");

  const selected = new Set(ids);
  if (action === "archive") {
    for (const id of ids) {
      const children = await database.prepare("SELECT category_id AS categoryId FROM support_knowledge_categories WHERE parent_category_id=? AND status<>'archived'")
        .bind(id).all<{ categoryId: string }>();
      if (children.results.some(child => !selected.has(child.categoryId))) {
        throw new HttpError(409, "knowledge_category_has_children", "Select all active subcategories with their parent, or archive the subcategories first.");
      }
    }
  } else if (action === "restore") {
    for (const row of current.results) {
      if (!row.parentCategoryId) continue;
      const parent = await database.prepare("SELECT status FROM support_knowledge_categories WHERE category_id=? LIMIT 1")
        .bind(row.parentCategoryId).first<{ status: string }>();
      if ((!parent || parent.status === "archived") && !selected.has(row.parentCategoryId)) {
        throw new HttpError(409, "knowledge_category_parent_archived", "Select the archived parent too, or restore the parent first.");
      }
    }
  } else if (action === "permanent_delete" || action === "empty_trash") {
    for (const id of ids) {
      const children = await database.prepare("SELECT category_id AS categoryId FROM support_knowledge_categories WHERE parent_category_id=?")
        .bind(id).all<{ categoryId: string }>();
      const articleLinks = await database.prepare("SELECT COUNT(*) AS total FROM support_knowledge_article_categories WHERE category_id=?")
        .bind(id).first<{ total: number }>();
      if (children.results.some(child => !selected.has(child.categoryId)) || (articleLinks?.total ?? 0) > 0) {
        throw new HttpError(409, "knowledge_category_has_dependencies", "One or more selected categories still have subcategories or article assignments. Remove those references before permanent deletion.");
      }
    }
  }

  const statements: D1PreparedStatement[] = [];
  const mutationIndexes: number[] = [];
  const addGuardedMutation = (statement: D1PreparedStatement) => {
    mutationIndexes.push(statements.length);
    statements.push(statement);
    // A failed conditional mutation must abort the D1 batch, not commit the other selected rows.
    statements.push(database.prepare("SELECT CASE WHEN changes()=1 THEN 1 ELSE abs(-9223372036854775808) END"));
  };
  if (action === "permanent_delete" || action === "empty_trash") {
    const parentById = new Map(current.results.map(row => [row.categoryId, row.parentCategoryId]));
    const depth = (id: string): number => {
      let value = 0, parent = parentById.get(id), guard = 0;
      while (parent && selected.has(parent) && guard++ < ids.length) {
        value++;
        parent = parentById.get(parent);
      }
      return value;
    };
    ids.sort((a, b) => depth(b) - depth(a));
    for (const id of ids) {
      addGuardedMutation(database.prepare("DELETE FROM support_knowledge_categories WHERE category_id=? AND status='archived' AND NOT EXISTS (SELECT 1 FROM support_knowledge_categories WHERE parent_category_id=?) AND NOT EXISTS (SELECT 1 FROM support_knowledge_article_categories WHERE category_id=?)")
        .bind(id, id, id));
    }
  } else {
    const status = action === "archive" ? "archived" : action === "restore" || action === "hide" ? "draft" : "published";
    const sourceCondition = action === "archive" ? "status IN ('draft','published')"
      : action === "restore" ? "status='archived'" : action === "publish" ? "status='draft'" : "status='published'";
    for (const id of ids) {
      addGuardedMutation(database.prepare(`UPDATE support_knowledge_categories
        SET status=?,version=version+1,updated_by_principal_id=?,updated_at=? WHERE category_id=? AND ${sourceCondition}`)
        .bind(status, actorPrincipalId, now, id));
    }
  }
  const results = await database.batch(statements);
  if (mutationIndexes.some(index => !results[index]?.success || results[index].meta.changes !== 1)) {
    throw new HttpError(409, "knowledge_category_bulk_conflict", "The selected categories changed while the bulk action was saving. Refresh and retry.");
  }
  return { action: action as "archive" | "restore" | "publish" | "hide" | "permanent_delete" | "empty_trash", categoryIds: ids, total: ids.length };
}


export async function reorderKnowledgeCategories(
  database: D1Database,
  categoryIds: unknown,
  actorPrincipalId: string,
  now = new Date().toISOString(),
): Promise<{ categoryIds: string[]; total: number }> {
  if (!ID.test(actorPrincipalId)) {
    throw new HttpError(400, "knowledge_category_actor_invalid", "A valid administrator is required.");
  }
  if (!Array.isArray(categoryIds) || categoryIds.length < 1 || categoryIds.length > 200 ||
      categoryIds.some(id => typeof id !== "string" || !ID.test(id))) {
    throw new HttpError(400, "knowledge_category_order_invalid", "Choose between 1 and 200 valid top-level categories.");
  }
  const ids = categoryIds as string[];
  if (new Set(ids).size !== ids.length) {
    throw new HttpError(400, "knowledge_category_order_duplicate", "A category can appear only once in the new order.");
  }

  const current = await database.prepare(
    "SELECT category_id AS categoryId FROM support_knowledge_categories WHERE parent_category_id IS NULL AND status<>'archived' ORDER BY sort_order ASC,name ASC,category_id ASC",
  ).all<{ categoryId: string }>();
  if (!current.success) {
    throw new HttpError(503, "knowledge_category_order_unavailable", "The category order could not be loaded.");
  }
  const currentIds = current.results.map(row => row.categoryId);
  if (currentIds.length !== ids.length || currentIds.some(id => !ids.includes(id))) {
    throw new HttpError(409, "knowledge_category_order_stale", "The category list changed. Refresh it before saving a new order.");
  }

  const order = Object.fromEntries(ids.map((id, index) => [id, (index + 1) * 10]));
  const result = await database.prepare(
    `UPDATE support_knowledge_categories
        SET sort_order=CAST(json_extract(?, '$."' || category_id || '"') AS INTEGER),
            version=version+1,updated_by_principal_id=?,updated_at=?
      WHERE parent_category_id IS NULL AND status<>'archived'
        AND (SELECT COUNT(*) FROM support_knowledge_categories
              WHERE parent_category_id IS NULL AND status<>'archived')=?
        AND (SELECT COUNT(*) FROM support_knowledge_categories
              WHERE parent_category_id IS NULL AND status<>'archived'
                AND category_id IN (SELECT value FROM json_each(?)))=?`,
  ).bind(JSON.stringify(order), actorPrincipalId, now, ids.length, JSON.stringify(ids), ids.length).run();
  if (!result.success) {
    throw new HttpError(503, "knowledge_category_order_save_failed", "The category order could not be saved.");
  }
  if ((result.meta.changes ?? 0) !== ids.length) {
    throw new HttpError(409, "knowledge_category_order_conflict", "The category list changed while the order was saving. Refresh and retry.");
  }
  return { categoryIds: ids, total: ids.length };
}
