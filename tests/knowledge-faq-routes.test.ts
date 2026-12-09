import { afterEach, describe, expect, it } from "vitest";
import { handleRequest } from "../src/app";
import { applyMigrations } from "../src/db/migrations";
import { migrations } from "../src/db/registry";
import { createKnowledgeCategory } from "../src/support/knowledge-categories";
import { createKnowledgeArticle } from "../src/support/knowledge-base";
import { createKnowledgeFaq } from "../src/support/knowledge-faqs";
import { SQLiteD1 } from "./sqlite-d1";

describe("public Knowledge Base FAQ HTTP routes", () => {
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
    const category = await createKnowledgeCategory(db, {
      name: "Orders", slug: "orders", status: "published",
    }, "admin-1", at);
    const published = await createKnowledgeFaq(db, {
      question: "How can I track an order?",
      answerMarkdown: "Open **Orders** in your account to see the latest tracking status.",
      categoryId: category.categoryId,
      status: "published",
    }, "admin-1", at);
    const homeFaq = await createKnowledgeFaq(db, {
      question: "How can I contact support?",
      answerMarkdown: "Open the Contact Support page to send a message.",
      status: "published",
    }, "admin-1", at);
    const article = await createKnowledgeArticle(db, {
      title: "Track an order",
      summary: "Find the latest tracking status for your order.",
      bodyMarkdown: "Open your account and select the order to view its latest tracking details.",
      categoryIds: [category.categoryId],
      status: "published",
    }, "admin-1", at);
    const articleFaq = await createKnowledgeFaq(db, {
      question: "Where do I find the tracking number?",
      answerMarkdown: "Open **My Orders** and select the order.",
      articleId: article.articleId,
      status: "published",
    }, "admin-1", at);
    await createKnowledgeFaq(db, {
      question: "How do I update my password?",
      answerMarkdown: "Open account settings and follow the password update instructions.",
      status: "draft",
    }, "admin-1", at);
    return { db, published, homeFaq, article, articleFaq };
  }

  it("serves only published FAQs without requiring a customer session", async () => {
    const { db, homeFaq } = await setup();
    const response = await handleRequest(
      new Request("https://support.test/v1/public/knowledge/faqs"),
      { APP_ENV: "local", DB: db } as never,
    );
    expect(response.status).toBe(200);
    const body = await response.json() as { data: { items: Array<{ faqId: string; status: string }>; total: number } };
    expect(body.data.total).toBe(1);
    expect(body.data.items[0]).toMatchObject({ faqId: homeFaq.faqId, status: "published" });
  });

  it("filters public FAQs by search and published category slug", async () => {
    const { db, published } = await setup();
    const response = await handleRequest(
      new Request("https://support.test/v1/public/knowledge/faqs?q=tracking&category=orders"),
      { APP_ENV: "local", DB: db } as never,
    );
    expect(response.status).toBe(200);
    const body = await response.json() as { data: { items: Array<{ faqId: string }>; total: number } };
    expect(body.data.total).toBe(1);
    expect(body.data.items[0].faqId).toBe(published.faqId);
  });


  it("filters public FAQs to the exact article context", async () => {
    const { db, article, articleFaq } = await setup();
    const response = await handleRequest(
      new Request("https://support.test/v1/public/knowledge/faqs?article="+encodeURIComponent(article.slug)),
      { APP_ENV: "local", DB: db } as never,
    );
    expect(response.status).toBe(200);
    const body = await response.json() as { data: { items: Array<{ faqId: string; articleId: string | null }>; total: number } };
    expect(body.data.total).toBe(1);
    expect(body.data.items[0]).toMatchObject({ faqId: articleFaq.faqId, articleId: article.articleId });
  });

  it("rejects simultaneous category and article FAQ scopes", async () => {
    const { db, article } = await setup();
    const response = await handleRequest(
      new Request("https://support.test/v1/public/knowledge/faqs?category=orders&article="+encodeURIComponent(article.slug)),
      { APP_ENV: "local", DB: db } as never,
    );
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: "knowledge_faq_context_conflict" });
  });

  it("rejects non-GET requests to the public FAQ endpoint", async () => {
    const { db } = await setup();
    const response = await handleRequest(
      new Request("https://support.test/v1/public/knowledge/faqs", { method: "POST" }),
      { APP_ENV: "local", DB: db } as never,
    );
    expect(response.status).toBe(405);
    expect(await response.json()).toMatchObject({ error: "method_not_allowed" });
  });
});
