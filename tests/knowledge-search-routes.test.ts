import { afterEach, describe, expect, it } from "vitest";
import { handleRequest } from "../src/app";
import { applyMigrations } from "../src/db/migrations";
import { migrations } from "../src/db/registry";
import { createKnowledgeArticle } from "../src/support/knowledge-base";
import { createKnowledgeCategory } from "../src/support/knowledge-categories";
import { SQLiteD1 } from "./sqlite-d1";

describe("public Knowledge Base search suggestions", () => {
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
    const article = await createKnowledgeArticle(db, {
      title: "Refund policy and return rules",
      summary: "Learn how to request a refund for an eligible order.",
      bodyMarkdown: "Review the return window and submit the required details to the support team.",
      status: "published",
    }, "admin-1", at);
    return { db, article, at };
  }

  it("returns typo-tolerant article results and a corrected query suggestion", async () => {
    const { db, article } = await setup();
    const response = await handleRequest(new Request(
      "https://support.test/v1/public/knowledge/articles?q=refnd%20policy",
      { headers: { Accept: "application/json" } },
    ), { APP_ENV: "local", DB: db } as never);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      data: {
        total: 1,
        suggestedQuery: "refund policy",
        items: [{ articleId: article.articleId, slug: article.slug }],
      },
    });
  });

  it("does not suggest unpublished article content", async () => {
    const { db } = await setup();
    await createKnowledgeArticle(db, {
      title: "Internal access policy",
      summary: "A private draft that must not affect public query suggestions.",
      bodyMarkdown: "This draft is not published and should not be searchable by public visitors.",
      status: "draft",
    }, "admin-1");
    const response = await handleRequest(new Request(
      "https://support.test/v1/public/knowledge/articles?q=acess%20policy",
      { headers: { Accept: "application/json" } },
    ), { APP_ENV: "local", DB: db } as never);
    expect(response.status).toBe(200);
    const payload = await response.json() as { data: { items: Array<{ slug: string }>; suggestedQuery?: string } };
    expect(payload.data.items.every(item => item.slug !== "internal-access-policy")).toBe(true);
    expect(payload.data.suggestedQuery).toBeUndefined();
  });

  it("returns reference category icon data and ten-article pagination", async () => {
    const { db, at } = await setup();
    const category = await createKnowledgeCategory(db, {
      name: "Orders", slug: "orders", iconClass: "fa-cart-shopping", status: "published",
    }, "admin-1", at);
    for (let index = 1; index <= 12; index++) {
      await createKnowledgeArticle(db, {
        title: "Order help article " + index,
        summary: "Guide " + index + " for order tracking and delivery.",
        bodyMarkdown: "Open the order details and review the current tracking and delivery status for your order.",
        categoryIds: [category.categoryId],
        status: "published",
      }, "admin-1", new Date(Date.parse(at) + index * 1000).toISOString());
    }
    const categoriesResponse = await handleRequest(new Request(
      "https://support.test/v1/public/knowledge/categories",
    ), { APP_ENV: "local", DB: db } as never);
    expect(categoriesResponse.status).toBe(200);
    const categoriesBody = await categoriesResponse.json() as { data: { items: Array<{ slug: string; iconClass: string }> } };
    expect(categoriesBody.data.items.find(item=>item.slug==="orders")?.iconClass).toBe("fa-cart-shopping");

    const firstPageResponse = await handleRequest(new Request(
      "https://support.test/v1/public/knowledge/categories/orders/articles?page=1",
    ), { APP_ENV: "local", DB: db } as never);
    expect(firstPageResponse.status).toBe(200);
    const firstPage = await firstPageResponse.json() as { data: { items: Array<{ title: string; readingTimeMinutes: number; viewCount: number }>; total: number; page: number; perPage: number; totalPages: number } };
    expect(firstPage.data).toMatchObject({ total: 12, page: 1, perPage: 10, totalPages: 2 });
    expect(firstPage.data.items).toHaveLength(10);
    expect(firstPage.data.items[0]).toMatchObject({ title: "Order help article 12", readingTimeMinutes: 1, viewCount: 0 });

    const secondPageResponse = await handleRequest(new Request(
      "https://support.test/v1/public/knowledge/categories/orders/articles?page=2",
    ), { APP_ENV: "local", DB: db } as never);
    expect(secondPageResponse.status).toBe(200);
    const secondPage = await secondPageResponse.json() as { data: { items: Array<{ title: string }>; total: number; page: number; totalPages: number } };
    expect(secondPage.data).toMatchObject({ total: 12, page: 2, totalPages: 2 });
    expect(secondPage.data.items).toHaveLength(2);
  });

  it("rejects invalid category article page numbers", async () => {
    const { db, at } = await setup();
    const category = await createKnowledgeCategory(db, { name: "Orders", slug: "orders" }, "admin-1", at);
    const response = await handleRequest(new Request(
      "https://support.test/v1/public/knowledge/categories/"+category.slug+"/articles?page=0",
    ), { APP_ENV: "local", DB: db } as never);
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: "knowledge_category_page_invalid" });
  });

  it("rejects oversized public search queries", async () => {
    const { db } = await setup();
    const response = await handleRequest(new Request(
      "https://support.test/v1/public/knowledge/articles?q=" + "x".repeat(301),
    ), { APP_ENV: "local", DB: db } as never);
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: "knowledge_search_invalid" });
  });
});
