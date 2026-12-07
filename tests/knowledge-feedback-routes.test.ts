import { afterEach, describe, expect, it } from "vitest";
import { handleRequest } from "../src/app";
import { applyMigrations } from "../src/db/migrations";
import { migrations } from "../src/db/registry";
import { createKnowledgeArticle } from "../src/support/knowledge-base";
import { SQLiteD1 } from "./sqlite-d1";

describe("public Knowledge Base article feedback routes", () => {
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

  it("accepts anonymous feedback and exposes aggregate totals", async () => {
    const { db, article } = await setup();
    const env = { APP_ENV: "local", DB: db } as never;
    const submitted = await handleRequest(new Request(
      "https://support.test/v1/public/knowledge/articles/"+article.slug+"/feedback",
      { method:"POST", headers:{"Content-Type":"application/json"}, body:JSON.stringify({
        visitorKey:"anonymous-browser-key-123456", helpful:true, comment:"Clear and useful.",
      }) },
    ), env);
    expect(submitted.status).toBe(200);
    expect(await submitted.json()).toMatchObject({ data:{total:1,helpful:1,notHelpful:0} });

    const summary = await handleRequest(new Request(
      "https://support.test/v1/public/knowledge/articles/"+article.slug+"/feedback",
    ), env);
    expect(summary.status).toBe(200);
    expect(await summary.json()).toMatchObject({ data:{total:1,helpful:1,notHelpful:0} });
  });

  it("rejects feedback submissions without a valid vote", async () => {
    const { db, article } = await setup();
    const response = await handleRequest(new Request(
      "https://support.test/v1/public/knowledge/articles/"+article.slug+"/feedback",
      { method:"POST", headers:{"Content-Type":"application/json"}, body:JSON.stringify({visitorKey:"anonymous-browser-key-123456"}) },
    ), { APP_ENV:"local", DB:db } as never);
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({error:"knowledge_feedback_vote_invalid"});
  });

  it("does not expose the administrator report without an authenticated session", async () => {
    const { db } = await setup();
    const response = await handleRequest(new Request("https://support.test/v1/admin/knowledge/feedback"), {
      APP_ENV:"local", DB:db,
    } as never);
    expect(response.status).toBe(401);
  });
});
