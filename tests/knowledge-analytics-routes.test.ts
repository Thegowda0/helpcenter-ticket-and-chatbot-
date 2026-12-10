import { afterEach, describe, expect, it } from "vitest";
import { handleRequest } from "../src/app";
import { applyMigrations } from "../src/db/migrations";
import { migrations } from "../src/db/registry";
import { createKnowledgeArticle } from "../src/support/knowledge-base";
import { SQLiteD1 } from "./sqlite-d1";

describe("public Knowledge Base analytics routes", () => {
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
      title: "Order tracking guide",
      bodyMarkdown: "Open the Orders page to see the latest tracking information for your purchase.",
      status: "published",
    }, "admin-1", at);
    return { db, article };
  }

  it("accepts anonymous article view and search activity events without persisting raw search terms", async () => {
    const { db, article } = await setup();
    const env = { APP_ENV: "local", DB: db } as never;
    const view = await handleRequest(new Request(
      "https://support.test/v1/public/knowledge/articles/" + article.slug + "/view",
      { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ visitorKey: "daily-anonymous-browser-key-123" }) },
    ), env);
    expect(view.status).toBe(200);
    expect(await view.json()).toMatchObject({ data: { recorded: true } });

    const search = await handleRequest(new Request(
      "https://support.test/v1/public/knowledge/search-activity",
      { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ visitorKey: "daily-anonymous-browser-key-123", resultCount: 0 }) },
    ), env);
    expect(search.status).toBe(200);
    expect(await search.json()).toMatchObject({ data: { hadResults: false } });
    const stored = await database!.prepare("SELECT visitor_key_hash,had_results FROM support_knowledge_search_activity").all();
    expect(stored.results).toHaveLength(1);
    expect(JSON.stringify(stored.results)).not.toContain("daily-anonymous-browser-key-123");
  });

  it("serves paginated Popular and Latest article archives without exposing draft content", async () => {
    const { db, article } = await setup();
    const env = { APP_ENV: "local", DB: db } as never;

    const popular = await handleRequest(new Request(
      "https://support.test/v1/public/knowledge/popular?limit=1&page=1",
    ), env);
    expect(popular.status).toBe(200);
    expect(await popular.json()).toMatchObject({
      data: {
        total: 1,
        page: 1,
        limit: 1,
        items: [{ articleId: article.articleId, slug: article.slug }],
      },
    });

    const latest = await handleRequest(new Request(
      "https://support.test/v1/public/knowledge/latest?limit=1&page=1",
    ), env);
    expect(latest.status).toBe(200);
    expect(await latest.json()).toMatchObject({
      data: {
        total: 1,
        page: 1,
        perPage: 1,
        totalPages: 1,
        items: [{ articleId: article.articleId, slug: article.slug }],
      },
    });

    const invalid = await handleRequest(new Request(
      "https://support.test/v1/public/knowledge/popular?limit=0&page=1",
    ), env);
    expect(invalid.status).toBe(400);
  });

  it("protects curated Popular list, search and save routes from unauthenticated callers", async () => {
    const { db } = await setup();
    const env = { APP_ENV: "local", DB: db } as never;
    const list = await handleRequest(new Request("https://support.test/v1/admin/knowledge/popular"), env);
    const search = await handleRequest(new Request("https://support.test/v1/admin/knowledge/popular/search?q=guide"), env);
    const save = await handleRequest(new Request("https://support.test/v1/admin/knowledge/popular", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ids: [] }),
    }), env);
    expect(list.status).toBe(401);
    expect(search.status).toBe(401);
    expect(save.status).toBe(401);
  });

  it("rejects invalid anonymous keys and protects the administrator analytics report", async () => {
    const { db } = await setup();
    const env = { APP_ENV: "local", DB: db } as never;
    const invalid = await handleRequest(new Request(
      "https://support.test/v1/public/knowledge/search-activity",
      { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ visitorKey: "short", resultCount: 0 }) },
    ), env);
    expect(invalid.status).toBe(400);
    expect(await invalid.json()).toMatchObject({ error: "knowledge_analytics_key_invalid" });

    const admin = await handleRequest(new Request("https://support.test/v1/admin/knowledge/analytics?days=30"), env);
    expect(admin.status).toBe(401);
  });
});
