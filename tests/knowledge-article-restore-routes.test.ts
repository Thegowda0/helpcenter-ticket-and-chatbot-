import { afterEach, describe, expect, it } from "vitest";
import { handleRequest } from "../src/app";
import { applyMigrations } from "../src/db/migrations";
import { migrations } from "../src/db/registry";
import { createKnowledgeArticle, archiveKnowledgeArticle } from "../src/support/knowledge-base";
import { SQLiteD1 } from "./sqlite-d1";

describe("admin Knowledge Base article restore route", () => {
  let database: SQLiteD1 | undefined;
  afterEach(() => database?.close());

  async function setup() {
    database = new SQLiteD1();
    const db = database as unknown as D1Database;
    await applyMigrations(db, migrations);
    const now = Math.floor(Date.now() / 1000);
    const at = new Date(now * 1000).toISOString();
    const token = "R".repeat(43);
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
    const tokenHash = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
    await database.prepare(
      "INSERT INTO support_principals (principal_id,principal_type,status,display_name,created_at,updated_at) VALUES ('admin-1','admin','active','Admin One',?,?)",
    ).bind(at, at).run();
    await database.prepare(
      "INSERT INTO principal_roles (assignment_id,principal_id,role,granted_at) VALUES ('role-admin-1','admin-1','admin',?)",
    ).bind(at).run();
    await database.prepare(
      "INSERT INTO support_sessions (session_id,token_hash,principal_id,issued_at,expires_at,revoked_at,last_seen_at) VALUES ('session-admin-1',?,'admin-1',?,?,NULL,?)",
    ).bind(tokenHash, now - 30, now + 3600, now).run();
    const article = await createKnowledgeArticle(db, {
      title: "Returns policy", bodyMarkdown: "Review the return window before requesting a refund from customer support.", status: "published",
    }, "admin-1", at);
    await archiveKnowledgeArticle(db, article.articleId, "admin-1", at);
    return { db, token, article };
  }

  it("restores an archived article for an authenticated administrator", async () => {
    const { db, token, article } = await setup();
    const response = await handleRequest(new Request(
      "https://support.test/v1/admin/knowledge/articles/" + article.articleId + "/restore",
      { method: "POST", headers: { authorization: "Bearer " + token, "content-type": "application/json" }, body: "{}" },
    ), { APP_ENV: "local", DB: db } as never);
    expect(response?.status).toBe(200);
    const body = await response?.json() as { data?: { articleId: string; status: string; publishedAt: string | null } };
    expect(body.data).toMatchObject({ articleId: article.articleId, status: "published", publishedAt: article.publishedAt });
  });

  it("loads the full article body and SEO data for the editor", async () => {
    const { db, token, article } = await setup();
    const response = await handleRequest(new Request(
      "https://support.test/v1/admin/knowledge/articles/" + article.articleId,
      { method: "GET", headers: { authorization: "Bearer " + token } },
    ), { APP_ENV: "local", DB: db } as never);
    expect(response?.status).toBe(200);
    const body = await response?.json() as { data?: { bodyMarkdown: string; metaTitle: string; articleId: string } };
    expect(body.data).toMatchObject({
      articleId: article.articleId,
      bodyMarkdown: "Review the return window before requesting a refund from customer support.",
      metaTitle: article.metaTitle,
    });
  });

  it("requires administrator authentication for restoration", async () => {
    const { db, article } = await setup();
    const response = await handleRequest(new Request(
      "https://support.test/v1/admin/knowledge/articles/" + article.articleId + "/restore",
      { method: "POST", headers: { "content-type": "application/json" }, body: "{}" },
    ), { APP_ENV: "local", DB: db } as never);
    expect(response?.status).toBe(401);
  });
});
