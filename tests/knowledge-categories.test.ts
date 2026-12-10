import { afterEach, describe, expect, it } from "vitest";
import { applyMigrations } from "../src/db/migrations";
import { migrations } from "../src/db/registry";
import {
  archiveKnowledgeCategory,
  bulkUpdateKnowledgeCategories,
  createKnowledgeCategory,
  listKnowledgeCategories,
  permanentlyDeleteKnowledgeCategory,
  restoreKnowledgeCategory,
  listPublishedKnowledgeCategories,
  reorderKnowledgeCategories,
  updateKnowledgeCategory,
} from "../src/support/knowledge-categories";
import {
  createKnowledgeArticle,
  listKnowledgeArticles,
  searchPublishedKnowledge,
} from "../src/support/knowledge-base";
import { SQLiteD1 } from "./sqlite-d1";

describe("knowledge category taxonomy", () => {
  let database: SQLiteD1 | undefined;
  afterEach(() => database?.close());

  async function setup(withTaxonomy = true) {
    database = new SQLiteD1();
    const db = database as unknown as D1Database;
    if (withTaxonomy) {
      await applyMigrations(db, migrations);
    } else {
      const categoryMigrationIndex = migrations.findIndex(
        migration => migration.id === "0033_knowledge_categories",
      );
      if (categoryMigrationIndex < 0) throw new Error("Knowledge category migration is missing.");
      await applyMigrations(db, migrations.slice(0, categoryMigrationIndex));
    }
    const at = "2026-12-07T00:00:00.000Z";
    await database.prepare(`INSERT INTO support_principals
      (principal_id,principal_type,status,created_at,updated_at)
      VALUES ('admin-1','admin','active',?,?)`).bind(at, at).run();
    return { db, at };
  }

  it("creates a nested category and calculates hierarchy depth", async () => {
    const { db, at } = await setup();
    const root = await createKnowledgeCategory(db, { name: "Orders", slug: "orders" }, "admin-1", at);
    const child = await createKnowledgeCategory(db, {
      name: "Returns", slug: "returns", parentCategoryId: root.categoryId, sortOrder: 5,
    }, "admin-1", at);
    const listed = await listKnowledgeCategories(db);
    expect(listed.total).toBe(2);
    expect(listed.items.find(item => item.categoryId === root.categoryId)?.depth).toBe(0);
    expect(listed.items.find(item => item.categoryId === child.categoryId)).toMatchObject({
      depth: 1, parentCategoryId: root.categoryId, name: "Returns",
    });
  });

  it("reorders every active top-level category atomically while retaining each child hierarchy", async () => {
    const { db, at } = await setup();
    const first = await createKnowledgeCategory(db, { name: "Accounts", sortOrder: 0 }, "admin-1", at);
    const child = await createKnowledgeCategory(db, {
      name: "Login", parentCategoryId: first.categoryId, sortOrder: 4,
    }, "admin-1", at);
    const second = await createKnowledgeCategory(db, { name: "Orders", sortOrder: 0 }, "admin-1", at);
    const third = await createKnowledgeCategory(db, { name: "Payments", sortOrder: 0 }, "admin-1", at);
    const archived = await createKnowledgeCategory(db, { name: "Legacy", sortOrder: 0 }, "admin-1", at);
    await archiveKnowledgeCategory(db, archived.categoryId, "admin-1", at);

    const saved = await reorderKnowledgeCategories(
      db, [third.categoryId, first.categoryId, second.categoryId], "admin-1", "2026-12-10T00:01:00.000Z",
    );
    expect(saved).toMatchObject({ categoryIds: [third.categoryId, first.categoryId, second.categoryId], total: 3 });

    const listed = await listKnowledgeCategories(db);
    expect(listed.items.filter(category => category.depth === 0 && category.status !== "archived").map(category => category.categoryId))
      .toEqual([third.categoryId, first.categoryId, second.categoryId]);
    expect(listed.items.find(category => category.categoryId === child.categoryId)).toMatchObject({
      depth: 1, parentCategoryId: first.categoryId,
    });
    expect(listed.items.find(category => category.categoryId === first.categoryId)?.sortOrder).toBe(20);
    expect(listed.items.find(category => category.categoryId === archived.categoryId)?.status).toBe("archived");
  });

  it("rejects duplicate, nested and stale category order submissions without changing sort order", async () => {
    const { db, at } = await setup();
    const first = await createKnowledgeCategory(db, { name: "Accounts" }, "admin-1", at);
    const child = await createKnowledgeCategory(db, {
      name: "Login", parentCategoryId: first.categoryId,
    }, "admin-1", at);
    const second = await createKnowledgeCategory(db, { name: "Orders" }, "admin-1", at);
    await expect(reorderKnowledgeCategories(db, [first.categoryId, first.categoryId], "admin-1", at))
      .rejects.toMatchObject({ status: 400, code: "knowledge_category_order_duplicate" });
    await expect(reorderKnowledgeCategories(db, [first.categoryId, child.categoryId], "admin-1", at))
      .rejects.toMatchObject({ status: 409, code: "knowledge_category_order_stale" });
    await expect(reorderKnowledgeCategories(db, [first.categoryId], "admin-1", at))
      .rejects.toMatchObject({ status: 409, code: "knowledge_category_order_stale" });
    const listed = await listKnowledgeCategories(db);
    expect(listed.items.find(category => category.categoryId === first.categoryId)?.sortOrder).toBe(0);
    expect(listed.items.find(category => category.categoryId === second.categoryId)?.sortOrder).toBe(0);
  });

  it("restores an archived category directly as hidden without publishing it", async () => {
    const { db, at } = await setup();
    const category = await createKnowledgeCategory(db, { name: "Account recovery", status: "published" }, "admin-1", at);
    await archiveKnowledgeCategory(db, category.categoryId, "admin-1", at);
    await restoreKnowledgeCategory(db, category.categoryId, "admin-1", "2026-12-10T00:02:00.000Z");
    const restored = (await listKnowledgeCategories(db)).items.find(item => item.categoryId === category.categoryId);
    expect(restored).toMatchObject({ status: "draft", version: 3, updatedAt: "2026-12-10T00:02:00.000Z" });
    expect((await listPublishedKnowledgeCategories(db)).items.some(item => item.categoryId === category.categoryId)).toBe(false);
  });

  it("permanently deletes only archived categories with no child or article references", async () => {
    const { db, at } = await setup();
    const linked = await createKnowledgeCategory(db, { name: "Linked articles" }, "admin-1", at);
    const article = await createKnowledgeArticle(db, {
      title: "Category retention policy",
      bodyMarkdown: "Article assignments must survive category archiving.",
      categoryIds: [linked.categoryId],
    }, "admin-1", at);
    await archiveKnowledgeCategory(db, linked.categoryId, "admin-1", at);
    await expect(permanentlyDeleteKnowledgeCategory(db, linked.categoryId, "admin-1"))
      .rejects.toMatchObject({ status: 409, code: "knowledge_category_has_dependencies" });
    expect((await listKnowledgeCategories(db)).items.some(item => item.categoryId === linked.categoryId)).toBe(true);
    expect((await listKnowledgeArticles(db, { status: "all" })).items.some(item => item.articleId === article.articleId)).toBe(true);

    const empty = await createKnowledgeCategory(db, { name: "Empty category" }, "admin-1", at);
    await archiveKnowledgeCategory(db, empty.categoryId, "admin-1", at);
    await permanentlyDeleteKnowledgeCategory(db, empty.categoryId, "admin-1");
    expect((await listKnowledgeCategories(db)).items.some(item => item.categoryId === empty.categoryId)).toBe(false);
  });

  it("bulk archives published and hidden categories, then restores them as hidden atomically", async () => {
    const { db, at } = await setup();
    const published = await createKnowledgeCategory(db, { name: "Published group", status: "published" }, "admin-1", at);
    const hidden = await createKnowledgeCategory(db, { name: "Hidden group", status: "draft" }, "admin-1", at);
    const archived = await bulkUpdateKnowledgeCategories(
      db, [published.categoryId, hidden.categoryId], "archive", "admin-1", "2026-12-10T00:03:00.000Z",
    );
    expect(archived).toMatchObject({ action: "archive", total: 2 });
    expect((await listKnowledgeCategories(db, { status: "archived" })).items.map(item => item.categoryId))
      .toEqual(expect.arrayContaining([published.categoryId, hidden.categoryId]));
    const restored = await bulkUpdateKnowledgeCategories(
      db, [published.categoryId, hidden.categoryId], "restore", "admin-1", "2026-12-10T00:04:00.000Z",
    );
    expect(restored).toMatchObject({ action: "restore", total: 2 });
    const items = (await listKnowledgeCategories(db)).items;
    expect(items.find(item => item.categoryId === published.categoryId)?.status).toBe("draft");
    expect(items.find(item => item.categoryId === hidden.categoryId)?.status).toBe("draft");
  });

  it("permanently deletes a fully selected archived subtree child-first", async () => {
    const { db, at } = await setup();
    const parent = await createKnowledgeCategory(db, { name: "Archived parent" }, "admin-1", at);
    const child = await createKnowledgeCategory(db, { name: "Archived child", parentCategoryId: parent.categoryId }, "admin-1", at);
    await archiveKnowledgeCategory(db, child.categoryId, "admin-1", at);
    await archiveKnowledgeCategory(db, parent.categoryId, "admin-1", at);
    const result = await bulkUpdateKnowledgeCategories(
      db, [parent.categoryId, child.categoryId], "permanent_delete", "admin-1", at,
    );
    expect(result.total).toBe(2);
    const remaining = (await listKnowledgeCategories(db)).items;
    expect(remaining.some(item => item.categoryId === parent.categoryId || item.categoryId === child.categoryId)).toBe(false);
  });

  it("supports bulk publish, hide, permanent deletion and guarded Empty Trash", async () => {
    const { db, at } = await setup();
    const hidden = await createKnowledgeCategory(db, { name: "Bulk publish", status: "draft" }, "admin-1", at);
    const visible = await createKnowledgeCategory(db, { name: "Bulk hide", status: "published" }, "admin-1", at);
    await bulkUpdateKnowledgeCategories(db, [hidden.categoryId], "publish", "admin-1", at);
    await bulkUpdateKnowledgeCategories(db, [visible.categoryId], "hide", "admin-1", at);
    let items = (await listKnowledgeCategories(db)).items;
    expect(items.find(item => item.categoryId === hidden.categoryId)?.status).toBe("published");
    expect(items.find(item => item.categoryId === visible.categoryId)?.status).toBe("draft");

    const removable = await createKnowledgeCategory(db, { name: "Bulk delete" }, "admin-1", at);
    await archiveKnowledgeCategory(db, removable.categoryId, "admin-1", at);
    const deleted = await bulkUpdateKnowledgeCategories(db, [removable.categoryId], "permanent_delete", "admin-1", at);
    expect(deleted.total).toBe(1);
    expect((await listKnowledgeCategories(db, { status: "archived" })).items.some(item => item.categoryId === removable.categoryId)).toBe(false);

    const blocked = await createKnowledgeCategory(db, { name: "Retained category" }, "admin-1", at);
    await createKnowledgeArticle(db, {
      title: "Retained article",
      bodyMarkdown: "This assignment prevents permanent category deletion.",
      categoryIds: [blocked.categoryId],
    }, "admin-1", at);
    await archiveKnowledgeCategory(db, blocked.categoryId, "admin-1", at);
    await expect(bulkUpdateKnowledgeCategories(db, [], "empty_trash", "admin-1", at))
      .rejects.toMatchObject({ status: 409, code: "knowledge_category_has_dependencies" });
    items = (await listKnowledgeCategories(db, { status: "archived" })).items;
    expect(items.some(item => item.categoryId === blocked.categoryId)).toBe(true);
  });

  it("preserves parent-child integrity when restoring and bulk archiving a full category branch", async () => {
    const { db, at } = await setup();
    const parent = await createKnowledgeCategory(db, { name: "Orders" }, "admin-1", at);
    const child = await createKnowledgeCategory(db, { name: "Returns", parentCategoryId: parent.categoryId }, "admin-1", at);
    await archiveKnowledgeCategory(db, child.categoryId, "admin-1", at);
    await archiveKnowledgeCategory(db, parent.categoryId, "admin-1", at);
    await expect(restoreKnowledgeCategory(db, child.categoryId, "admin-1", at))
      .rejects.toMatchObject({ status: 409, code: "knowledge_category_parent_archived" });
    await bulkUpdateKnowledgeCategories(db, [parent.categoryId, child.categoryId], "restore", "admin-1", at);
    let items = (await listKnowledgeCategories(db)).items;
    expect(items.find(item => item.categoryId === parent.categoryId)?.status).toBe("draft");
    expect(items.find(item => item.categoryId === child.categoryId)?.status).toBe("draft");

    await bulkUpdateKnowledgeCategories(db, [parent.categoryId, child.categoryId], "archive", "admin-1", at);
    items = (await listKnowledgeCategories(db, { status: "archived" })).items;
    expect(items.find(item => item.categoryId === parent.categoryId)?.status).toBe("archived");
    expect(items.find(item => item.categoryId === child.categoryId)?.status).toBe("archived");
  });

  it("rejects a bulk archive before changing any category when a selected category has active children", async () => {
    const { db, at } = await setup();
    const parent = await createKnowledgeCategory(db, { name: "Parent" }, "admin-1", at);
    const child = await createKnowledgeCategory(db, { name: "Child", parentCategoryId: parent.categoryId }, "admin-1", at);
    const other = await createKnowledgeCategory(db, { name: "Other" }, "admin-1", at);
    await expect(bulkUpdateKnowledgeCategories(db, [parent.categoryId, other.categoryId], "archive", "admin-1", at))
      .rejects.toMatchObject({ status: 409, code: "knowledge_category_has_children" });
    const items = (await listKnowledgeCategories(db)).items;
    expect(items.find(item => item.categoryId === parent.categoryId)?.status).toBe("published");
    expect(items.find(item => item.categoryId === other.categoryId)?.status).toBe("published");
    expect(items.find(item => item.categoryId === child.categoryId)?.parentCategoryId).toBe(parent.categoryId);
  });

  it("stores custom Font Awesome icons and retains them when an edit omits the icon field", async () => {
    const { db, at } = await setup();
    const root = await createKnowledgeCategory(db, {
      name: "Delivery", iconClass: "fa-truck",
    }, "admin-1", at);
    expect(root.iconClass).toBe("fa-truck");
    const custom = await createKnowledgeCategory(db, {
      name: "Open orders", iconClass: "fa-solid fa-box-open",
      parentCategoryId: root.categoryId,
    }, "admin-1", at);
    expect(custom.iconClass).toBe("fa-solid fa-box-open");
    const updated = await updateKnowledgeCategory(db, root.categoryId, {
      name: "Delivery and shipping", description: "Delivery help and tracking.",
    }, "admin-1", at);
    expect(updated.iconClass).toBe("fa-truck");
    expect((await listPublishedKnowledgeCategories(db)).items.find(item=>item.categoryId===custom.categoryId)?.iconClass)
      .toBe("fa-solid fa-box-open");
  });

  it("rejects unsafe Font Awesome category class values", async () => {
    const { db, at } = await setup();
    await expect(createKnowledgeCategory(db, {
      name: "Unsafe icon", iconClass: 'fa-folder" onclick="alert(1)',
    }, "admin-1", at)).rejects.toMatchObject({ status: 400, code: "knowledge_category_icon_invalid" });
  });

  it("rejects self/descendant parenting and prevents archiving a parent with active children", async () => {
    const { db, at } = await setup();
    const root = await createKnowledgeCategory(db, { name: "Orders" }, "admin-1", at);
    const child = await createKnowledgeCategory(db, { name: "Returns", parentCategoryId: root.categoryId }, "admin-1", at);
    await expect(updateKnowledgeCategory(db, root.categoryId, {
      name: "Orders", parentCategoryId: child.categoryId,
    }, "admin-1", at)).rejects.toMatchObject({ status: 400, code: "knowledge_category_cycle" });
    await expect(archiveKnowledgeCategory(db, root.categoryId, "admin-1", at))
      .rejects.toMatchObject({ status: 409, code: "knowledge_category_has_children" });
  });

  it("archives without deleting and disallows new article assignments to archived categories", async () => {
    const { db, at } = await setup();
    const category = await createKnowledgeCategory(db, { name: "Returns" }, "admin-1", at);
    await archiveKnowledgeCategory(db, category.categoryId, "admin-1", at);
    expect((await listKnowledgeCategories(db)).items.find(item => item.categoryId === category.categoryId)?.status).toBe("archived");
    await expect(createKnowledgeArticle(db, {
      title: "Return policy", bodyMarkdown: "Customers can request a return within the stated return period.",
      categoryIds: [category.categoryId],
    }, "admin-1", at)).rejects.toMatchObject({ status: 400, code: "knowledge_category_unavailable" });
  });

  it("assigns multiple categories to an article and filters article lists by any assigned category", async () => {
    const { db, at } = await setup();
    const orders = await createKnowledgeCategory(db, { name: "Orders" }, "admin-1", at);
    const refunds = await createKnowledgeCategory(db, { name: "Refunds" }, "admin-1", at);
    const article = await createKnowledgeArticle(db, {
      title: "Refund and order policy",
      bodyMarkdown: "Customers can request a refund after the return is received and inspected.",
      category: "Legacy category",
      categoryIds: [orders.categoryId, refunds.categoryId],
    }, "admin-1", at);
    expect(article.categoryIds).toEqual([orders.categoryId, refunds.categoryId]);
    expect(article.category).toBe("Orders");
    const filtered = await listKnowledgeArticles(db, { categoryId: refunds.categoryId });
    expect(filtered.total).toBe(1);
    expect(filtered.items[0].articleId).toBe(article.articleId);
  });

  it("exposes only published categories and supports category-only customer browsing", async () => {
    const { db, at } = await setup();
    const published = await createKnowledgeCategory(db, { name: "Published returns", status: "published" }, "admin-1", at);
    await createKnowledgeCategory(db, { name: "Internal draft", status: "draft" }, "admin-1", at);
    const article = await createKnowledgeArticle(db, {
      title: "Published return steps",
      bodyMarkdown: "Customers should open their order details and choose the return option.",
      categoryIds: [published.categoryId],
      status: "published",
    }, "admin-1", at);
    const categories = await listPublishedKnowledgeCategories(db);
    expect(categories.items.map(item => item.categoryId)).toContain(published.categoryId);
    expect(categories.items.some(item => item.name === "Internal draft")).toBe(false);
    const results = await searchPublishedKnowledge(db, "", 20, published.categoryId);
    expect(results.map(item => item.articleId)).toEqual([article.articleId]);
  });

  it("backfills existing legacy article categories and keeps the original category text", async () => {
    const { db, at } = await setup(false);
    await database!.prepare(`INSERT INTO support_knowledge_articles
      (article_id,slug,title,summary,body_markdown,category,status,created_by_principal_id,updated_by_principal_id,published_at,created_at,updated_at)
      VALUES ('legacy-article','legacy-policy','Legacy returns policy','',
        'Existing legacy category content should be preserved during taxonomy migration.','Returns','published',
        'admin-1','admin-1',?,?,?)`).bind(at, at, at).run();
    const categoryMigrationIndex = migrations.findIndex(migration => migration.id === "0033_knowledge_categories");
    expect(categoryMigrationIndex).toBeGreaterThanOrEqual(0);
    const categoryMigration = migrations[categoryMigrationIndex];
    await applyMigrations(db, [categoryMigration]);
    // Later schema migrations add columns/tables used by the current article readers.
    await applyMigrations(db, migrations.slice(categoryMigrationIndex + 1));
    const categories = await listKnowledgeCategories(db);
    expect(categories.items).toHaveLength(1);
    expect(categories.items[0].name).toBe("Returns");
    const filtered = await listKnowledgeArticles(db, { categoryId: categories.items[0].categoryId });
    expect(filtered.items[0]).toMatchObject({ articleId: "legacy-article", category: "Returns" });
  });
});
