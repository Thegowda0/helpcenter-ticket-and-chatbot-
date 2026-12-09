import { afterEach, describe, expect, it } from "vitest";
import { applyMigrations } from "../src/db/migrations";
import { migrations } from "../src/db/registry";
import { createKnowledgeArticle } from "../src/support/knowledge-base";
import {
  getKnowledgeAnalytics,
  listPopularPublishedKnowledgeArticles,
  recordKnowledgeArticleView,
  recordKnowledgeSearchActivity,
} from "../src/support/knowledge-analytics";
import { SQLiteD1 } from "./sqlite-d1";

describe("Knowledge Base usage analytics", () => {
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
    const second = await createKnowledgeArticle(db, {
      title: "Refund policy guide",
      bodyMarkdown: "Review the refund policy and the expected processing time for eligible orders.",
      status: "published",
    }, "admin-1", at);
    return { db, article, second, at };
  }

  const keyA = "a".repeat(64);
  const keyB = "b".repeat(64);

  it("deduplicates article views per browser, article and UTC day", async () => {
    const { db, article } = await setup();
    expect(await recordKnowledgeArticleView(db, article.slug, keyA, "2026-12-07T00:05:00.000Z"))
      .toMatchObject({ recorded: true });
    expect(await recordKnowledgeArticleView(db, article.slug, keyA, "2026-12-07T15:00:00.000Z"))
      .toMatchObject({ recorded: false });
    expect(await recordKnowledgeArticleView(db, article.slug, keyA, "2026-12-08T00:05:00.000Z"))
      .toMatchObject({ recorded: true });
    expect(await recordKnowledgeArticleView(db, article.slug, keyB, "2026-12-08T00:10:00.000Z"))
      .toMatchObject({ recorded: true });
    const report = await getKnowledgeAnalytics(db, 7, "2026-12-08T12:00:00.000Z");
    expect(report.summary.articleViews).toBe(3);
    expect(report.topArticles[0]).toMatchObject({ slug: article.slug, views: 3 });
  });


  it("ranks the public homepage popular list by deduplicated published-article views", async () => {
    const { db, article, second, at } = await setup();
    await recordKnowledgeArticleView(db, second.slug, keyA, at);
    await recordKnowledgeArticleView(db, article.slug, keyA, at);
    await recordKnowledgeArticleView(db, article.slug, keyB, at);
    const items = await listPopularPublishedKnowledgeArticles(db, 6);
    expect(items[0]).toMatchObject({ slug: article.slug, views: 2, readingTimeMinutes: 1 });
    expect(items[1]).toMatchObject({ slug: second.slug, views: 1 });
  });

  it("deduplicates search activity within 15-minute windows and records zero-result sessions", async () => {
    const { db } = await setup();
    const first = await recordKnowledgeSearchActivity(db, keyA, 0, "2026-12-07T10:01:00.000Z");
    const repeated = await recordKnowledgeSearchActivity(db, keyA, 4, "2026-12-07T10:12:00.000Z");
    const nextWindow = await recordKnowledgeSearchActivity(db, keyA, 0, "2026-12-07T10:16:00.000Z");
    await recordKnowledgeSearchActivity(db, keyB, 0, "2026-12-07T10:05:00.000Z");
    expect(first.bucketStart).toBe("2026-12-07T10:00:00.000Z");
    expect(first.recorded).toBe(true);
    expect(repeated.recorded).toBe(true);
    expect(nextWindow.bucketStart).toBe("2026-12-07T10:15:00.000Z");
    const report = await getKnowledgeAnalytics(db, 7, "2026-12-07T12:00:00.000Z");
    expect(report.summary).toMatchObject({
      searchSessions: 3,
      zeroResultSearches: 2,
      zeroResultRate: 66.7,
    });
    expect(report.daily[6]).toMatchObject({
      date: "2026-12-07", searchSessions: 3, zeroResultSearches: 2,
    });
  });

  it("rejects draft articles, malformed hashes, invalid result counts and unsupported periods", async () => {
    const { db, at } = await setup();
    const draft = await createKnowledgeArticle(db, {
      title: "Unpublished internal guidance",
      bodyMarkdown: "This internal draft is not visible to visitors and must not collect public views.",
      status: "draft",
    }, "admin-1", at);
    await expect(recordKnowledgeArticleView(db, draft.slug, keyA, at))
      .rejects.toMatchObject({ status: 404, code: "knowledge_article_not_found" });
    await expect(recordKnowledgeArticleView(db, "missing-article", "invalid", at))
      .rejects.toMatchObject({ status: 400, code: "knowledge_analytics_key_invalid" });
    await expect(recordKnowledgeSearchActivity(db, keyA, 51, at))
      .rejects.toMatchObject({ status: 400, code: "knowledge_analytics_result_count_invalid" });
    await expect(getKnowledgeAnalytics(db, 14, at))
      .rejects.toMatchObject({ status: 400, code: "knowledge_analytics_days_invalid" });
  });

  it("returns daily zero-filled trends and an empty top-article list when no events exist", async () => {
    const { db } = await setup();
    const report = await getKnowledgeAnalytics(db, 7, "2026-12-07T12:00:00.000Z");
    expect(report.daily).toHaveLength(7);
    expect(report.daily.every(day => day.articleViews === 0 && day.searchSessions === 0)).toBe(true);
    expect(report.topArticles).toEqual([]);
    expect(report.summary.zeroResultRate).toBe(0);
  });
});
