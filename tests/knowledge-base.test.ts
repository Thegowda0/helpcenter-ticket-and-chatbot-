import { afterEach, describe, expect, it } from "vitest";
import { applyMigrations } from "../src/db/migrations";
import { migrations } from "../src/db/registry";
import {
  archiveKnowledgeArticle,
  createKnowledgeArticle,
  listKnowledgeArticles,
  searchPublishedKnowledge,
  updateKnowledgeArticle,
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
});
