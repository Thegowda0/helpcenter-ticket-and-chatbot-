import { afterEach, describe, expect, it } from "vitest";
import { applyMigrations } from "../src/db/migrations";
import { migrations } from "../src/db/registry";
import {
  archiveKnowledgeArticle,
  restoreKnowledgeArticle,
  createKnowledgeArticle,
  listKnowledgeArticles,
  listPublishedKnowledgeArticles,
  getPublishedKnowledgeArticleBySlug,
  getKnowledgeArticleById,
  listKnowledgeArticleRevisions,
  searchPublishedKnowledge,
  searchPublishedKnowledgeWithSuggestions,
  updateKnowledgeArticle,
  saveKnowledgeArticleAutosave,
  getKnowledgeArticleAutosave,
  deleteKnowledgeArticleAutosave,
} from "../src/support/knowledge-base";
import { SQLiteD1 } from "./sqlite-d1";

describe("support knowledge base", () => {
  let database: SQLiteD1 | undefined;
  afterEach(() => database?.close());

  async function setup() {
    database = new SQLiteD1();
    const db = database as unknown as D1Database;
    await applyMigrations(db, migrations);
    const at = "2026-12-07T00:00:00.000Z";
    await database.prepare(`INSERT INTO support_principals
      (principal_id,principal_type,status,created_at,updated_at)
      VALUES ('admin-1','admin','active',?,?)`).bind(at, at).run();
    return { db, at };
  }

  const article = {
    title: "Refund and return policy",
    summary: "How customers can request a refund or return.",
    bodyMarkdown: "Customers may request a return within the published return window. Refunds are processed after the returned item is inspected.",
    category: "Orders and refunds",
  };

  it("serves only published articles through the public slug and listing readers", async () => {
    const { db, at } = await setup();
    const published = await createKnowledgeArticle(db, { ...article, status: "published" }, "admin-1", at);
    const draft = await createKnowledgeArticle(db, { ...article, title: "Private draft guide", slug: "private-draft-guide", status: "draft" }, "admin-1", at);
    expect(await getPublishedKnowledgeArticleBySlug(db, published.slug)).toMatchObject({ articleId: published.articleId, status: "published" });
    expect(await getPublishedKnowledgeArticleBySlug(db, draft.slug)).toBeNull();
    expect(await getPublishedKnowledgeArticleBySlug(db, "../private-draft-guide")).toBeNull();
    const publicItems = await listPublishedKnowledgeArticles(db);
    expect(publicItems.map(item => item.articleId)).toEqual([published.articleId]);
  });

  it("creates drafts and only returns published articles to customer search", async () => {
    const { db, at } = await setup();
    const draft = await createKnowledgeArticle(db, article, "admin-1", at);
    expect(draft).toMatchObject({ status: "draft", slug: "refund-and-return-policy", publishedAt: null });
    expect(await searchPublishedKnowledge(db, "refund return")).toEqual([]);

    const published = await updateKnowledgeArticle(db, draft.articleId, { ...article, status: "published" }, "admin-1", at);
    expect(published.status).toBe("published");
    expect(published.publishedAt).toBe(at);
    const results = await searchPublishedKnowledge(db, "refund return");
    expect(results.map(item => item.articleId)).toEqual([draft.articleId]);
  });

  it("ranks title and summary matches above body-only matches", async () => {
    const { db, at } = await setup();
    const bodyMatch = await createKnowledgeArticle(db, {
      title: "Order details guide",
      summary: "Find the latest information about your purchase.",
      bodyMarkdown: "This guide contains a section about refund policy requirements and the customer return process.",
      category: "Orders",
      status: "published",
      sortOrder: 0,
    }, "admin-1", at);
    const titleMatch = await createKnowledgeArticle(db, {
      title: "Refund policy overview",
      summary: "Understand the refund policy and return conditions.",
      bodyMarkdown: "Review the required steps before requesting assistance from the support team.",
      category: "Refunds",
      status: "published",
      sortOrder: 50,
    }, "admin-1", at);
    const results = await searchPublishedKnowledge(db, "refund policy", 10);
    expect(results.map(item => item.articleId)).toEqual([titleMatch.articleId, bodyMatch.articleId]);
  });

  it("supports short support terms, ignores query stop words and ranks typo-tolerant matches", async () => {
    const { db, at } = await setup();
    const otp = await createKnowledgeArticle(db, {
      title: "OTP login help",
      summary: "Troubleshoot one-time password delivery.",
      bodyMarkdown: "Check your registered phone number and request a fresh one-time password.",
      status: "published",
    }, "admin-1", at);
    const refund = await createKnowledgeArticle(db, {
      title: "Refund policy and return rules",
      summary: "Learn how to request a refund for an eligible order.",
      bodyMarkdown: "Review the return window and submit the required details.",
      status: "published",
    }, "admin-1", at);

    expect((await searchPublishedKnowledge(db, "otp", 10)).map(item => item.articleId)).toContain(otp.articleId);
    expect((await searchPublishedKnowledge(db, "how do I get a refund", 10)).map(item => item.articleId)).toContain(refund.articleId);
    const fuzzy = await searchPublishedKnowledgeWithSuggestions(db, "refnd policy", 10);
    expect(fuzzy.items.map(item => item.articleId)).toContain(refund.articleId);
    expect(fuzzy.suggestedQuery).toBe("refund policy");
  });

  it("supports adjacent-letter typing errors and accent-insensitive search", async () => {
    const { db, at } = await setup();
    const customer = await createKnowledgeArticle(db, {
      title: "Customer care guide",
      summary: "Contact the customer support team for help.",
      bodyMarkdown: "Use the customer care options to get assistance with your account.",
      status: "published",
    }, "admin-1", at);
    const transposed = await searchPublishedKnowledgeWithSuggestions(db, "custoemr", 10);
    expect(transposed.items.map(item => item.articleId)).toContain(customer.articleId);
    const cafe = await createKnowledgeArticle(db, {
      title: "Cafe account access",
      summary: "Get help signing in to your account.",
      bodyMarkdown: "Use the account access steps to restore sign-in.",
      status: "published",
    }, "admin-1", at);
    expect((await searchPublishedKnowledge(db, "café", 10)).map(item => item.articleId)).toContain(cafe.articleId);
  });

  it("paginates and sorts articles with a stable source-style order", async () => {
    const { db, at } = await setup();
    const titles = ["Charlie refunds", "Alpha refunds", "Bravo refunds"];
    for (let index = 0; index < titles.length; index++) {
      await createKnowledgeArticle(db, {
        ...article, title: titles[index], slug: titles[index].toLowerCase().replace(/ /g, "-"),
        status: "published", sortOrder: 3 - index,
      }, "admin-1", new Date(Date.parse(at) + index * 1000).toISOString());
    }
    const firstPage = await listKnowledgeArticles(db, { sortBy: "title", sortDirection: "asc", limit: 1, page: 1 });
    expect(firstPage.items.map(item => item.title)).toEqual(["Alpha refunds"]);
    expect(firstPage).toMatchObject({ total: 3, page: 1, pageSize: 1, totalPages: 3 });
    const secondPage = await listKnowledgeArticles(db, { sortBy: "title", sortDirection: "asc", limit: 1, page: 2 });
    expect(secondPage.items.map(item => item.title)).toEqual(["Bravo refunds"]);
    expect(secondPage.page).toBe(2);
  });

  it("provides All, Published, Draft, Hidden and Trash counts and filters category-hidden articles", async () => {
    const { db, at } = await setup();
    const { createKnowledgeCategory } = await import("../src/support/knowledge-categories");
    const live = await createKnowledgeCategory(db, { name: "Published category", status: "published" }, "admin-1", at);
    const hidden = await createKnowledgeCategory(db, { name: "Hidden category", status: "draft" }, "admin-1", at);
    await createKnowledgeArticle(db, {
      ...article, title: "Visible refund guide", slug: "visible-refund-guide",
      status: "published", categoryIds: [live.categoryId],
    }, "admin-1", at);
    await createKnowledgeArticle(db, {
      ...article, title: "Draft refund guide", slug: "draft-refund-guide",
      status: "draft", categoryIds: [live.categoryId],
    }, "admin-1", at);
    const hiddenArticle = await createKnowledgeArticle(db, {
      ...article, title: "Hidden refund guide", slug: "hidden-refund-guide",
      status: "published", categoryIds: [hidden.categoryId],
    }, "admin-1", at);
    const trashed = await createKnowledgeArticle(db, {
      ...article, title: "Trashed refund guide", slug: "trashed-refund-guide",
      status: "published", categoryIds: [live.categoryId],
    }, "admin-1", at);
    await archiveKnowledgeArticle(db, trashed.articleId, "admin-1", "2026-12-08T00:00:00.000Z");

    const all = await listKnowledgeArticles(db, { status: "all" });
    expect(all.counts).toEqual({ all: 4, published: 1, draft: 1, hidden: 1, archived: 1 });
    const hiddenResults = await listKnowledgeArticles(db, { status: "hidden" });
    expect(hiddenResults.items.map(item => item.articleId)).toEqual([hiddenArticle.articleId]);
    expect(hiddenResults.items[0].isHidden).toBe(true);
    expect((await listKnowledgeArticles(db, { status: "published" })).items[0].title).toBe("Visible refund guide");
    expect((await listKnowledgeArticles(db, { status: "archived" })).items[0].title).toBe("Trashed refund guide");
  });

  it("sorts article views and rejects unsupported list sort values", async () => {
    const { db, at } = await setup();
    const first = await createKnowledgeArticle(db, { ...article, title: "First views", slug: "first-views" }, "admin-1", at);
    const second = await createKnowledgeArticle(db, { ...article, title: "Second views", slug: "second-views" }, "admin-1", at);
    for (let index = 0; index < 3; index++) {
      await database!.prepare("INSERT INTO support_knowledge_article_views (view_id,article_id,visitor_key_hash,view_date,created_at) VALUES (?,?,?,?,?)")
        .bind("view-first-"+index, first.articleId, String(index).padStart(64,"0"), "2026-12-07", at).run();
    }
    await database!.prepare("INSERT INTO support_knowledge_article_views (view_id,article_id,visitor_key_hash,view_date,created_at) VALUES (?,?,?,?,?)")
      .bind("view-second", second.articleId, "a".repeat(64), "2026-12-07", at).run();
    const byViews = await listKnowledgeArticles(db, { sortBy: "views", sortDirection: "desc" });
    expect(byViews.items.slice(0,2).map(item => item.articleId)).toEqual([first.articleId, second.articleId]);
    expect(byViews.items[0].viewCount).toBe(3);
    await expect(listKnowledgeArticles(db, { sortBy: "unknown" })).rejects.toMatchObject({ status: 400, code: "knowledge_sort_invalid" });
  });

  it("lists articles with status and text filters", async () => {
    const { db, at } = await setup();
    await createKnowledgeArticle(db, article, "admin-1", at);
    await createKnowledgeArticle(db, {
      title: "Delivery tracking help",
      bodyMarkdown: "Customers can find delivery progress in the order details page.",
      category: "Delivery",
    }, "admin-1", at);
    const result = await listKnowledgeArticles(db, { status: "draft", search: "delivery" });
    expect(result.total).toBe(1);
    expect(result.items[0].title).toBe("Delivery tracking help");
  });


  it("normalizes article tags, preserves them in revisions and includes them in AI retrieval", async () => {
    const { db, at } = await setup();
    const created = await createKnowledgeArticle(db, {
      ...article, status: "published", tags: ["Refunds", "order status", "Refunds", "Order-Status"],
    }, "admin-1", at);
    expect(created.tags).toEqual(["Refunds", "order status"]);
    expect((await searchPublishedKnowledge(db, "order status")).map(item => item.articleId)).toContain(created.articleId);
    expect((await searchPublishedKnowledge(db, "", 50, undefined, "order-status")).map(item => item.articleId)).toContain(created.articleId);
    const updated = await updateKnowledgeArticle(db, created.articleId, {
      ...article, status: "published", tags: ["returns"], expectedVersion: created.version,
    }, "admin-1", "2026-12-08T00:00:00.000Z");
    expect(updated.tags).toEqual(["returns"]);
    const history = await listKnowledgeArticleRevisions(db, created.articleId);
    expect(history[0].snapshot.tags).toEqual(["returns"]);
    expect(history[1].snapshot.tags).toEqual(["Refunds", "order status"]);
  });

  it("rejects article tags that cannot produce a URL-safe slug", async () => {
    const { db } = await setup();
    await expect(createKnowledgeArticle(db, {
      ...article, tags: ["!!!"],
    }, "admin-1")).rejects.toMatchObject({ status: 400, code: "knowledge_tag_invalid" });
  });

  it("persists article tag reordering", async () => {
    const { db, at } = await setup();
    const created = await createKnowledgeArticle(db, {
      ...article, status: "published", tags: ["refunds", "returns"],
    }, "admin-1", at);
    const reordered = await updateKnowledgeArticle(db, created.articleId, {
      ...article, status: "published", tags: ["returns", "refunds"],
      expectedVersion: created.version,
    }, "admin-1", "2026-12-08T00:00:00.000Z");
    expect(reordered.tags).toEqual(["returns", "refunds"]);
  });

  it("preserves existing tags when an update omits the optional tags field", async () => {
    const { db, at } = await setup();
    const created = await createKnowledgeArticle(db, {
      ...article, status: "published", tags: ["refunds", "returns"],
    }, "admin-1", at);
    const updated = await updateKnowledgeArticle(db, created.articleId, {
      ...article, title: "Updated refund and return policy", status: "published",
      expectedVersion: created.version,
    }, "admin-1", "2026-12-08T00:00:00.000Z");
    expect(updated.tags).toEqual(["refunds", "returns"]);
  });

  it("archives articles without deleting the content and excludes them from retrieval", async () => {
    const { db, at } = await setup();
    const saved = await createKnowledgeArticle(db, { ...article, status: "published" }, "admin-1", at);
    await archiveKnowledgeArticle(db, saved.articleId, "admin-1", at);
    expect(await searchPublishedKnowledge(db, "refund")).toEqual([]);
    const all = await listKnowledgeArticles(db, { status: "archived" });
    expect(all.items[0]).toMatchObject({ articleId: saved.articleId, status: "archived" });
  });

  it("rejects short article bodies and invalid article identifiers", async () => {
    const { db } = await setup();
    await expect(createKnowledgeArticle(db, { title: "Short body", bodyMarkdown: "Too short" }, "admin-1"))
      .rejects.toMatchObject({ status: 400, code: "knowledge_bodyMarkdown_invalid" });
    await expect(archiveKnowledgeArticle(db, "bad id", "admin-1"))
      .rejects.toMatchObject({ status: 400, code: "knowledge_reference_invalid" });
  });

  it("rejects duplicate article titles that resolve to the same slug", async () => {
    const { db } = await setup();
    await createKnowledgeArticle(db, article, "admin-1");
    await expect(createKnowledgeArticle(db, { ...article, title: "Refund and return policy!" }, "admin-1"))
      .rejects.toMatchObject({ status: 409, code: "knowledge_slug_conflict" });
  });
  it("saves editable slug, SEO metadata, schema, robots and sort order", async () => {
    const { db, at } = await setup();
    const saved = await createKnowledgeArticle(db, {
      ...article,
      slug: "returns-and-refunds",
      metaTitle: "Returns and refunds | HelpCenter",
      metaDescription: "How to request a return and track a refund.",
      metaKeywords: "returns, refunds, order issues",
      schemaType: "HowTo",
      robotsMeta: "noindex,follow",
      sortOrder: 25,
      status: "published",
    }, "admin-1", at);
    expect(saved).toMatchObject({
      slug: "returns-and-refunds",
      metaTitle: "Returns and refunds | HelpCenter",
      metaDescription: "How to request a return and track a refund.",
      metaKeywords: "returns, refunds, order issues",
      schemaType: "HowTo",
      robotsMeta: "noindex,follow",
      sortOrder: 25,
      version: 1,
      publishedAt: at,
    });
    const searched = await searchPublishedKnowledge(db, "refund");
    expect(searched[0].metaKeywords).toContain("returns");
  });

  it("records immutable revision snapshots for every meaningful update", async () => {
    const { db, at } = await setup();
    const created = await createKnowledgeArticle(db, { ...article, status: "published" }, "admin-1", at);
    const revised = await updateKnowledgeArticle(db, created.articleId, {
      ...article,
      slug: "refund-policy-updated",
      metaTitle: "Updated refund policy",
      metaDescription: "Updated guidance for refunds.",
      metaKeywords: "refund, replacement, store credit",
      schemaType: "Article",
      robotsMeta: "index,follow",
      sortOrder: 10,
      status: "published",
      bodyMarkdown: article.bodyMarkdown + "\\n\\nContact support for order-specific assistance.",
    }, "admin-1", "2026-12-08T00:00:00.000Z");
    expect(revised.version).toBe(2);
    expect(revised.slug).toBe("refund-policy-updated");
    await expect(updateKnowledgeArticle(db, created.articleId, {
      ...article, status: "published", expectedVersion: 1,
    }, "admin-1", "2026-12-08T01:00:00.000Z"))
      .rejects.toMatchObject({ status: 409, code: "knowledge_article_version_conflict" });
    const history = await listKnowledgeArticleRevisions(db, created.articleId);
    expect(history.map(item => item.version)).toEqual([2, 1]);
    expect(history[0].snapshot).toMatchObject({
      slug: "refund-policy-updated",
      metaTitle: "Updated refund policy",
      schemaType: "Article",
      sortOrder: 10,
      version: 2,
    });
    expect(history[1].snapshot).toMatchObject({
      slug: "refund-and-return-policy",
      metaTitle: "",
      version: 1,
      status: "published",
    });
    const unchanged = await updateKnowledgeArticle(db, created.articleId, {
      ...article,
      slug: "refund-policy-updated",
      metaTitle: "Updated refund policy",
      metaDescription: "Updated guidance for refunds.",
      metaKeywords: "refund, replacement, store credit",
      schemaType: "Article",
      robotsMeta: "index,follow",
      sortOrder: 10,
      status: "published",
      bodyMarkdown: article.bodyMarkdown + "\\n\\nContact support for order-specific assistance.",
    }, "admin-1", "2026-12-09T00:00:00.000Z");
    expect(unchanged.version).toBe(2);
    expect((await listKnowledgeArticleRevisions(db, created.articleId))).toHaveLength(2);
  });

  it("records the archived state in revision history and preserves article metadata", async () => {
    const { db, at } = await setup();
    const created = await createKnowledgeArticle(db, {
      ...article, status: "published", metaTitle: "Refund help", robotsMeta: "noindex,follow"
    }, "admin-1", at);
    await archiveKnowledgeArticle(db, created.articleId, "admin-1", "2026-12-08T00:00:00.000Z");
    const history = await listKnowledgeArticleRevisions(db, created.articleId);
    expect(history[0]).toMatchObject({
      version: 2,
      actorPrincipalId: "admin-1",
    });
    expect(history[0].snapshot).toMatchObject({
      status: "archived",
      metaTitle: "Refund help",
      robotsMeta: "noindex,follow",
      publishedAt: at,
      version: 2,
    });
  });

  it("restores archived published and draft articles to their previous states", async () => {
    const { db, at } = await setup();
    const published = await createKnowledgeArticle(db, { ...article, status: "published" }, "admin-1", at);
    await archiveKnowledgeArticle(db, published.articleId, "admin-1", "2026-12-08T00:00:00.000Z");
    const archivedHistory = await listKnowledgeArticleRevisions(db, published.articleId);
    expect(archivedHistory[0].snapshot).toMatchObject({ status: "archived", archivedFromStatus: "published" });
    const restoredPublished = await restoreKnowledgeArticle(db, published.articleId, "admin-1", "2026-12-09T00:00:00.000Z");
    expect(restoredPublished).toMatchObject({ status: "published", publishedAt: at, version: 3 });
    expect((await listKnowledgeArticleRevisions(db, published.articleId))[0].snapshot).toMatchObject({
      status: "published", publishedAt: at, version: 3,
    });

    const draft = await createKnowledgeArticle(db, {
      ...article, title: "Draft refund workflow", slug: "draft-refund-workflow", status: "draft",
    }, "admin-1", at);
    await archiveKnowledgeArticle(db, draft.articleId, "admin-1", "2026-12-08T00:00:00.000Z");
    const restoredDraft = await restoreKnowledgeArticle(db, draft.articleId, "admin-1", "2026-12-09T00:00:00.000Z");
    expect(restoredDraft).toMatchObject({ status: "draft", publishedAt: null, version: 3 });
  });

  it("restores legacy archived articles as drafts when the original state was not recorded", async () => {
    const { db, at } = await setup();
    const published = await createKnowledgeArticle(db, { ...article, status: "published" }, "admin-1", at);
    await archiveKnowledgeArticle(db, published.articleId, "admin-1", "2026-12-08T00:00:00.000Z");
    const latest = await database!.prepare(
      "SELECT revision_id,snapshot_json FROM support_knowledge_article_revisions WHERE article_id=? ORDER BY article_version DESC LIMIT 1",
    ).bind(published.articleId).first<{ revision_id: string; snapshot_json: string }>();
    expect(latest).toBeTruthy();
    const legacySnapshot = JSON.parse(latest!.snapshot_json) as Record<string, unknown>;
    delete legacySnapshot.archivedFromStatus;
    await database!.prepare("UPDATE support_knowledge_article_revisions SET snapshot_json=? WHERE revision_id=?")
      .bind(JSON.stringify(legacySnapshot), latest!.revision_id).run();
    const restored = await restoreKnowledgeArticle(db, published.articleId, "admin-1", "2026-12-09T00:00:00.000Z");
    expect(restored).toMatchObject({ status: "draft", publishedAt: null, version: 3 });
  });

  it("rejects unsupported schema, robots and ordering metadata", async () => {
    const { db } = await setup();
    await expect(createKnowledgeArticle(db, { ...article, schemaType: "Product" as never }, "admin-1"))
      .rejects.toMatchObject({ status: 400, code: "knowledge_schema_type_invalid" });
    await expect(createKnowledgeArticle(db, { ...article, robotsMeta: "follow" as never }, "admin-1"))
      .rejects.toMatchObject({ status: 400, code: "knowledge_robots_meta_invalid" });
    await expect(createKnowledgeArticle(db, { ...article, sortOrder: -1 }, "admin-1"))
      .rejects.toMatchObject({ status: 400, code: "knowledge_sort_order_invalid" });
  });

  it("autosaves existing drafts directly without creating revisions and advances the editor version", async () => {
    const { db, at } = await setup();
    const draft = await createKnowledgeArticle(db, { ...article, status: "draft" }, "admin-1", at);
    const revisionsBefore = await listKnowledgeArticleRevisions(db, draft.articleId);
    const firstFields = {
      title: "Refund policy working draft",
      slug: "refund-policy-working-draft",
      summary: "Autosaved draft summary",
      bodyMarkdown: "This is a draft body that is saved automatically without publishing it.",
    };

    const first = await saveKnowledgeArticleAutosave(db, draft.articleId, draft.version, firstFields, "admin-1",
      "2026-12-07T04:00:00.000Z");
    expect(first).toMatchObject({
      articleId: draft.articleId, baseVersion: draft.version + 1, fields: firstFields, draftUpdated: true,
    });
    expect(await getKnowledgeArticleById(db, draft.articleId)).toMatchObject({
      title: firstFields.title, slug: firstFields.slug, summary: firstFields.summary,
      bodyMarkdown: firstFields.bodyMarkdown, status: "draft", version: draft.version + 1,
    });
    expect(await getKnowledgeArticleAutosave(db, draft.articleId, "admin-1")).toBeNull();
    expect(await listKnowledgeArticleRevisions(db, draft.articleId)).toHaveLength(revisionsBefore.length);

    const secondFields = {
      ...firstFields,
      title: "Refund policy working draft updated",
      bodyMarkdown: "This is the next draft body saved automatically with the newly returned version.",
    };
    const second = await saveKnowledgeArticleAutosave(db, draft.articleId, first.baseVersion, secondFields, "admin-1",
      "2026-12-07T04:01:00.000Z");
    expect(second.baseVersion).toBe(first.baseVersion + 1);
    expect(await getKnowledgeArticleById(db, draft.articleId)).toMatchObject({
      title: secondFields.title, bodyMarkdown: secondFields.bodyMarkdown, version: second.baseVersion,
    });
    expect(await listKnowledgeArticleRevisions(db, draft.articleId)).toHaveLength(revisionsBefore.length);
    await expect(saveKnowledgeArticleAutosave(db, draft.articleId, draft.version, secondFields, "admin-1"))
      .rejects.toMatchObject({ status: 409, code: "knowledge_article_version_conflict" });
  });

  it("stores administrator-scoped server autosaves without changing the published article", async () => {
    const { db } = await setup();
    const published = await createKnowledgeArticle(db, { ...article, status: "published" }, "admin-1", "2026-12-07T01:00:00.000Z");
    const fields = { title: "Working title", slug: "working-title", summary: "Private working summary",
      bodyMarkdown: "Private working article body content that has not been published." };
    const saved = await saveKnowledgeArticleAutosave(db, published.articleId, published.version, fields, "admin-1", "2026-12-07T02:00:00.000Z");
    expect(saved).toMatchObject({ articleId: published.articleId, baseVersion: 1, fields });
    expect(await getKnowledgeArticleAutosave(db, published.articleId, "admin-1")).toMatchObject({ fields });
    expect(await getKnowledgeArticleAutosave(db, published.articleId, "admin-2")).toBeNull();
    expect(await getKnowledgeArticleById(db, published.articleId)).toMatchObject({
      title: article.title, bodyMarkdown: article.bodyMarkdown, status: "published", version: 1,
    });
    await deleteKnowledgeArticleAutosave(db, published.articleId, "admin-1");
    expect(await getKnowledgeArticleAutosave(db, published.articleId, "admin-1")).toBeNull();
  });

  it("supports a new unsaved editor and rejects stale article versions", async () => {
    const { db } = await setup();
    const fields = { title: "New draft", slug: "new-draft", summary: "", bodyMarkdown: "A sufficiently long article body for an autosave." };
    await saveKnowledgeArticleAutosave(db, "new", 0, fields, "admin-1", "2026-12-07T03:00:00.000Z");
    expect(await getKnowledgeArticleAutosave(db, "new", "admin-1")).toMatchObject({ articleId: "new", fields });
    const created = await createKnowledgeArticle(db, { ...article, status: "draft" }, "admin-1");
    await expect(saveKnowledgeArticleAutosave(db, created.articleId, 99, fields, "admin-1"))
      .rejects.toMatchObject({ status: 409, code: "knowledge_article_version_conflict" });
  });

  it("backfills existing articles as the first immutable revision during upgrade", async () => {
    database = new SQLiteD1();
    const db = database as unknown as D1Database;
    const baseIndex = migrations.findIndex(item => item.id === "0031_ai_knowledge_base");
    await applyMigrations(db, migrations.slice(0, baseIndex + 1));
    const at = "2026-12-07T00:00:00.000Z";
    await database.prepare(`INSERT INTO support_principals
      (principal_id,principal_type,status,created_at,updated_at)
      VALUES ('admin-1','admin','active',?,?)`).bind(at, at).run();
    await database.prepare(`INSERT INTO support_knowledge_articles
      (article_id,slug,title,summary,body_markdown,category,status,created_by_principal_id,updated_by_principal_id,published_at,created_at,updated_at)
      VALUES ('existing-article','legacy-refund-policy','Legacy refund policy','Old summary',
        'Existing guidance preserved when the editor upgrade is applied.','Refunds','published',
        'admin-1','admin-1',?,?,?)`).bind(at, at, at).run();
    await applyMigrations(db, migrations.slice(baseIndex + 1));
    const history = await listKnowledgeArticleRevisions(db, "existing-article");
    expect(history).toHaveLength(1);
    expect(history[0]).toMatchObject({ version: 1, actorPrincipalId: "admin-1" });
    expect(history[0].snapshot).toMatchObject({
      slug: "legacy-refund-policy",
      title: "Legacy refund policy",
      bodyMarkdown: "Existing guidance preserved when the editor upgrade is applied.",
      schemaType: "inherit",
      robotsMeta: "inherit",
      version: 1,
      categoryIds: [],
    });
    const upgraded = await listKnowledgeArticles(db, { status: "published" });
    expect(upgraded.items[0]).toMatchObject({ articleId: "existing-article", category: "Refunds" });
    expect(upgraded.items[0].categoryIds).toHaveLength(1);
  });


});
