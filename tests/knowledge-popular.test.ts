import { afterEach, describe, expect, it } from "vitest";
import { applyMigrations } from "../src/db/migrations";
import { migrations } from "../src/db/registry";
import { createKnowledgeArticle } from "../src/support/knowledge-base";
import {
  listCuratedPopularArticles,
  replaceCuratedPopularArticles,
  searchPublishedArticlesForPopular,
} from "../src/support/knowledge-popular";
import {
  listPopularPublishedKnowledgeArticles,
  recordKnowledgeArticleView,
} from "../src/support/knowledge-analytics";
import { SQLiteD1 } from "./sqlite-d1";

describe("curated Knowledge Base Popular articles", () => {
  let sqlite: SQLiteD1 | undefined;
  afterEach(() => sqlite?.close());

  async function setup() {
    sqlite = new SQLiteD1();
    const db = sqlite as unknown as D1Database;
    await applyMigrations(db, migrations);
    const at = "2026-12-10T00:00:00.000Z";
    await sqlite.prepare(`INSERT INTO support_principals
      (principal_id,principal_type,status,created_at,updated_at)
      VALUES ('admin-1','admin','active',?,?)`).bind(at, at).run();

    const first = await createKnowledgeArticle(db, {
      title: "Order tracking guide",
      bodyMarkdown: "Open the Orders page to see tracking information and delivery updates for your purchase.",
      status: "published",
    }, "admin-1", at);
    const second = await createKnowledgeArticle(db, {
      title: "Refund policy guide",
      summary: "Refund eligibility, timelines and policy details.",
      bodyMarkdown: "Review the refund policy and processing time for eligible orders. Follow the steps in this guide.",
      status: "published",
    }, "admin-1", at);
    const third = await createKnowledgeArticle(db, {
      title: "Account security guide",
      bodyMarkdown: "Protect your account with a secure password and updated recovery information.",
      status: "published",
    }, "admin-1", at);
    const draft = await createKnowledgeArticle(db, {
      title: "Draft internal procedure",
      bodyMarkdown: "This internal draft must not be available in the public Popular article search.",
      status: "draft",
    }, "admin-1", at);
    return { db, first, second, third, draft, at };
  }

  const visitorA = "a".repeat(64);
  const visitorB = "b".repeat(64);

  it("keeps the saved manual order ahead of automatic view-ranked articles", async () => {
    const { db, first, second, third, at } = await setup();
    await recordKnowledgeArticleView(db, first.slug, visitorA, at);
    await recordKnowledgeArticleView(db, first.slug, visitorB, at);
    await recordKnowledgeArticleView(db, second.slug, visitorA, at);

    const saved = await replaceCuratedPopularArticles(db, [third.articleId, second.articleId], at);
    expect(saved.total).toBe(2);
    expect(saved.items.map(item => item.articleId)).toEqual([third.articleId, second.articleId]);

    const ranked = await listPopularPublishedKnowledgeArticles(db, 6);
    expect(ranked.map(item => item.articleId)).toEqual([
      third.articleId,
      second.articleId,
      first.articleId,
    ]);
    expect(ranked[2]).toMatchObject({ views: 2, readingTimeMinutes: 1 });
  });

  it("searches published article titles and excludes already curated entries and drafts", async () => {
    const { db, first, second, draft } = await setup();
    await replaceCuratedPopularArticles(db, [first.articleId]);

    const results = await searchPublishedArticlesForPopular(db, "guide");
    expect(results.map(item => item.articleId)).toContain(second.articleId);
    expect(results.map(item => item.articleId)).not.toContain(first.articleId);
    expect(results.map(item => item.articleId)).not.toContain(draft.articleId);
  });

  it("removing all curated entries restores automatic ranking without hiding articles", async () => {
    const { db, first, second, third } = await setup();
    await replaceCuratedPopularArticles(db, [third.articleId, first.articleId]);
    const cleared = await replaceCuratedPopularArticles(db, []);
    expect(cleared.items).toEqual([]);
    expect(await listCuratedPopularArticles(db)).toEqual([]);

    const publicList = await listPopularPublishedKnowledgeArticles(db, 6);
    expect(publicList.map(item => item.articleId).sort()).toEqual(
      [first.articleId, second.articleId, third.articleId].sort(),
    );
  });

  it("rejects duplicate IDs and more than 100 curated articles", async () => {
    const { db, first } = await setup();
    await expect(replaceCuratedPopularArticles(db, [first.articleId, first.articleId]))
      .rejects.toMatchObject({ code: "knowledge_popular_ids_duplicate" });
    await expect(replaceCuratedPopularArticles(db, Array.from({ length: 101 }, (_, index) => "article-" + index)))
      .rejects.toMatchObject({ code: "knowledge_popular_ids_invalid" });
  });

  it("skips a curated article after it is no longer published", async () => {
    const { db, first, second } = await setup();
    await replaceCuratedPopularArticles(db, [first.articleId, second.articleId]);
    await db.prepare("UPDATE support_knowledge_articles SET status='draft' WHERE article_id=?").bind(first.articleId).run();

    const curated = await listCuratedPopularArticles(db);
    const publicList = await listPopularPublishedKnowledgeArticles(db, 6);
    expect(curated.map(item => item.articleId)).toEqual([second.articleId]);
    expect(publicList.map(item => item.articleId)).not.toContain(first.articleId);
  });
});
