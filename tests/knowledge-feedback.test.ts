import { afterEach, describe, expect, it } from "vitest";
import { applyMigrations } from "../src/db/migrations";
import { migrations } from "../src/db/registry";
import { createKnowledgeArticle } from "../src/support/knowledge-base";
import {
  getPublishedKnowledgeArticleFeedback,
  listKnowledgeArticleFeedback,
  submitKnowledgeArticleFeedback,
} from "../src/support/knowledge-feedback";
import { SQLiteD1 } from "./sqlite-d1";

describe("Knowledge Base article feedback", () => {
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
    return { db, article, at };
  }

  const keyA = "a".repeat(64);
  const keyB = "b".repeat(64);

  it("stores helpful and not-helpful votes and returns aggregate totals", async () => {
    const { db, article, at } = await setup();
    await submitKnowledgeArticleFeedback(db, article.slug, { visitorKeyHash: keyA, helpful: true }, at);
    const summary = await submitKnowledgeArticleFeedback(db, article.slug, {
      visitorKeyHash: keyB, helpful: false, comment: "The tracking steps need more detail.",
    }, at);
    expect(summary).toEqual({ total: 2, helpful: 1, notHelpful: 1 });
    expect(await getPublishedKnowledgeArticleFeedback(db, article.slug)).toEqual(summary);
  });

  it("updates a browser's existing vote instead of counting duplicate votes", async () => {
    const { db, article, at } = await setup();
    await submitKnowledgeArticleFeedback(db, article.slug, {
      visitorKeyHash: keyA, helpful: false, comment: "Not clear.",
    }, at);
    const summary = await submitKnowledgeArticleFeedback(db, article.slug, {
      visitorKeyHash: keyA, helpful: true, comment: "Updated after reading the new steps.",
    }, "2026-12-07T00:05:00.000Z");
    expect(summary).toEqual({ total: 1, helpful: 1, notHelpful: 0 });
    const report = await listKnowledgeArticleFeedback(db);
    expect(report.items).toHaveLength(1);
    expect(report.items[0]).toMatchObject({
      helpful: true, comment: "Updated after reading the new steps.", articleSlug: article.slug,
    });
    expect(report.total).toBe(1);
  });

  it("does not accept feedback for drafts or missing articles", async () => {
    const { db, at } = await setup();
    await createKnowledgeArticle(db, {
      title: "Private support draft",
      bodyMarkdown: "This draft contains internal preparation notes and is not available to customers.",
      status: "draft",
    }, "admin-1", at);
    await expect(submitKnowledgeArticleFeedback(db, "private-support-draft", {
      visitorKeyHash: keyA, helpful: true,
    }, at)).rejects.toMatchObject({ status: 404, code: "knowledge_article_not_found" });
    await expect(getPublishedKnowledgeArticleFeedback(db, "missing-article"))
      .rejects.toMatchObject({ status: 404, code: "knowledge_article_not_found" });
  });

  it("validates vote key and optional comment length", async () => {
    const { db, article, at } = await setup();
    await expect(submitKnowledgeArticleFeedback(db, article.slug, {
      visitorKeyHash: "invalid", helpful: true,
    }, at)).rejects.toMatchObject({ status: 400, code: "knowledge_feedback_key_invalid" });
    await expect(submitKnowledgeArticleFeedback(db, article.slug, {
      visitorKeyHash: keyA, helpful: true, comment: "x".repeat(1001),
    }, at)).rejects.toMatchObject({ status: 400, code: "knowledge_feedback_comment_invalid" });
  });
});
