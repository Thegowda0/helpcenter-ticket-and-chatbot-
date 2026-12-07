import { afterEach, describe, expect, it } from "vitest";
import { handleRequest } from "../src/app";
import { applyMigrations } from "../src/db/migrations";
import { migrations } from "../src/db/registry";
import { createKnowledgeCategory } from "../src/support/knowledge-categories";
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
    await createKnowledgeFaq(db, {
      question: "How do I update my password?",
      answerMarkdown: "Open account settings and follow the password update instructions.",
      status: "draft",
    }, "admin-1", at);
    return { db, published };
  }

  it("serves only published FAQs without requiring a customer session", async () => {
    const { db, published } = await setup();
    const response = await handleRequest(
      new Request("https://support.test/v1/public/knowledge/faqs"),
      { APP_ENV: "local", DB: db } as never,
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toContain("public");
    const body = await response.json() as { data: { items: Array<{ faqId: string; status: string }>; total: number } };
    expect(body.data.total).toBe(1);
    expect(body.data.items[0]).toMatchObject({ faqId: published.faqId, status: "published" });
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
