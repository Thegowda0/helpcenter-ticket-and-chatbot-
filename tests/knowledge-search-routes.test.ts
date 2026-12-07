import { afterEach, describe, expect, it } from "vitest";
import { handleRequest } from "../src/app";
import { applyMigrations } from "../src/db/migrations";
import { migrations } from "../src/db/registry";
import { createKnowledgeArticle } from "../src/support/knowledge-base";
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
    return { db, article };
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

  it("rejects oversized public search queries", async () => {
    const { db } = await setup();
    const response = await handleRequest(new Request(
      "https://support.test/v1/public/knowledge/articles?q=" + "x".repeat(301),
    ), { APP_ENV: "local", DB: db } as never);
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: "knowledge_search_invalid" });
  });
});
