import { afterEach, describe, expect, it } from "vitest";
import { applyMigrations } from "../src/db/migrations";
import { migrations } from "../src/db/registry";
import { createKnowledgeCategory } from "../src/support/knowledge-categories";
import { createKnowledgeArticle } from "../src/support/knowledge-base";
import {
  archiveKnowledgeFaq,
  createKnowledgeFaq,
  listKnowledgeFaqRevisions,
  listKnowledgeFaqs,
  listPublishedKnowledgeFaqs,
  updateKnowledgeFaq,
} from "../src/support/knowledge-faqs";
import { SQLiteD1 } from "./sqlite-d1";

describe("Knowledge Base FAQ management", () => {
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
    const draftCategory = await createKnowledgeCategory(db, {
      name: "Internal operations", slug: "internal-operations", status: "draft",
    }, "admin-1", at);
    return { db, at, category, draftCategory };
  }

  const faq = {
    question: "How can I track my order?",
    answerMarkdown: "Open your account, select **Orders**, and choose the order to see its latest tracking status.",
  };

  it("creates a draft FAQ with an immutable first revision and keeps it out of public results", async () => {
    const { db, at, category } = await setup();
    const created = await createKnowledgeFaq(db, {
      ...faq, categoryId: category.categoryId, sortOrder: 5,
    }, "admin-1", at);
    expect(created).toMatchObject({
      question: faq.question, categoryId: category.categoryId, status: "draft",
      sortOrder: 5, version: 1, categoryName: "Orders",
    });
    expect((await listPublishedKnowledgeFaqs(db)).total).toBe(0);
    const history = await listKnowledgeFaqRevisions(db, created.faqId);
    expect(history).toHaveLength(1);
    expect(history[0].snapshot).toMatchObject({ question: faq.question, status: "draft", version: 1 });
  });

  it("publishes FAQs for public listing, text search and category filtering", async () => {
    const { db, at, category } = await setup();
    const published = await createKnowledgeFaq(db, {
      ...faq, categoryId: category.categoryId, status: "published",
    }, "admin-1", at);
    await createKnowledgeFaq(db, {
      question: "How do I change my password?",
      answerMarkdown: "Open account settings and choose the password update option.",
      status: "draft",
    }, "admin-1", at);
    const homeFaq = await createKnowledgeFaq(db, {
      question: "How can I contact support?", answerMarkdown: "Open the Contact Support page to send a message.", status: "published",
    }, "admin-1", at);
    const all = await listPublishedKnowledgeFaqs(db);
    expect(all.items.map(item => item.faqId)).toEqual([homeFaq.faqId]);
    expect((await listPublishedKnowledgeFaqs(db, { search: "contact" })).total).toBe(1);
    expect((await listPublishedKnowledgeFaqs(db, { categoryId: category.categoryId, search: "tracking" })).items[0].faqId).toBe(published.faqId);
    expect((await listPublishedKnowledgeFaqs(db, { categoryId: category.categoryId })).items[0].faqId).toBe(published.faqId);
    expect((await listPublishedKnowledgeFaqs(db, { search: "password" })).total).toBe(0);
  });

  it("updates FAQ content with optimistic version checks and records revision snapshots", async () => {
    const { db, at, category } = await setup();
    const created = await createKnowledgeFaq(db, {
      ...faq, categoryId: category.categoryId, status: "published",
    }, "admin-1", at);
    const updated = await updateKnowledgeFaq(db, created.faqId, {
      question: "Where can I see my order tracking?",
      answerMarkdown: "Open **Orders** in your account and select the order to view tracking.",
      categoryId: category.categoryId, status: "published", sortOrder: 10, expectedVersion: created.version,
    }, "admin-1", "2026-12-08T00:00:00.000Z");
    expect(updated).toMatchObject({ version: 2, sortOrder: 10, question: "Where can I see my order tracking?" });
    await expect(updateKnowledgeFaq(db, created.faqId, {
      ...faq, categoryId: category.categoryId, status: "published", expectedVersion: created.version,
    }, "admin-1")).rejects.toMatchObject({ status: 409, code: "knowledge_faq_version_conflict" });
    const history = await listKnowledgeFaqRevisions(db, created.faqId);
    expect(history.map(item => item.version)).toEqual([2, 1]);
    expect(history[1].snapshot.question).toBe(faq.question);
    expect(history[0].snapshot.question).toBe(updated.question);
  });


  it("attaches published FAQs to a specific published article and records the article in revisions", async () => {
    const { db, at, category } = await setup();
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
    expect(articleFaq).toMatchObject({ articleId: article.articleId, articleTitle: article.title, categoryId: null });
    expect((await listPublishedKnowledgeFaqs(db, { articleId: article.articleId })).items[0].faqId).toBe(articleFaq.faqId);
    expect((await listPublishedKnowledgeFaqs(db, { categoryId: category.categoryId })).items).toHaveLength(0);
    expect((await listPublishedKnowledgeFaqs(db)).items).toHaveLength(0);
    expect((await listKnowledgeFaqRevisions(db, articleFaq.faqId))[0].snapshot.articleId).toBe(article.articleId);
    expect((await listKnowledgeFaqs(db)).items[0].articleTitle).toBe(article.title);
  });

  it("prevents assigning one FAQ to both a category and an article", async () => {
    const { db, at, category } = await setup();
    const article = await createKnowledgeArticle(db, {
      title: "Track an order",
      summary: "Find the latest tracking status for your order.",
      bodyMarkdown: "Open your account and select the order to view its latest tracking details.",
      categoryIds: [category.categoryId],
      status: "published",
    }, "admin-1", at);
    await expect(createKnowledgeFaq(db, {
      question: "Where do I find the tracking number?",
      answerMarkdown: "Open **My Orders** and select the order.",
      articleId: article.articleId,
      categoryId: category.categoryId,
    }, "admin-1", at)).rejects.toMatchObject({
      status: 400, code: "knowledge_faq_context_conflict",
    });
  });

  it("retains FAQ content when archived and removes it from public results", async () => {
    const { db, at } = await setup();
    const created = await createKnowledgeFaq(db, { ...faq, status: "published" }, "admin-1", at);
    await archiveKnowledgeFaq(db, created.faqId, "admin-1", "2026-12-08T00:00:00.000Z");
    expect((await listPublishedKnowledgeFaqs(db)).items).toHaveLength(0);
    const archived = await listKnowledgeFaqs(db, { status: "archived" });
    expect(archived.items[0]).toMatchObject({ faqId: created.faqId, question: faq.question, status: "archived", version: 2 });
    expect((await listKnowledgeFaqRevisions(db, created.faqId)).map(item => item.snapshot.status)).toEqual(["archived", "published"]);
  });

  it("does not expose FAQs assigned to a draft category and rejects new assignments to archived categories", async () => {
    const { db, at, draftCategory } = await setup();
    await createKnowledgeFaq(db, {
      ...faq, categoryId: draftCategory.categoryId, status: "published",
    }, "admin-1", at);
    expect((await listPublishedKnowledgeFaqs(db)).total).toBe(0);
    await database!.prepare("UPDATE support_knowledge_categories SET status='archived' WHERE category_id=?")
      .bind(draftCategory.categoryId).run();
    await expect(createKnowledgeFaq(db, {
      question: "Can I update my delivery address?",
      answerMarkdown: "Contact support before the order is dispatched.",
      categoryId: draftCategory.categoryId,
    }, "admin-1", at)).rejects.toMatchObject({
      status: 400, code: "knowledge_faq_category_unavailable",
    });
  });

  it("keeps Contact page FAQs separate from Help Center home FAQs", async () => {
    const { db, at } = await setup();
    const homeFaq = await createKnowledgeFaq(db, {
      question: "How can I contact support?",
      answerMarkdown: "Use the Help Center home contact link.",
      status: "published",
    }, "admin-1", at);
    const contactFaq = await createKnowledgeFaq(db, {
      question: "How do I contact the support team?",
      answerMarkdown: "Use the message form on this page.",
      placement: "contact",
      status: "published",
    }, "admin-1", at);

    const home = await listPublishedKnowledgeFaqs(db, { placement: "home" });
    const contact = await listPublishedKnowledgeFaqs(db, { placement: "contact" });
    expect(home.items.map(item => item.faqId)).toContain(homeFaq.faqId);
    expect(home.items.map(item => item.faqId)).not.toContain(contactFaq.faqId);
    expect(contact.items.map(item => item.faqId)).toEqual([contactFaq.faqId]);
  });

  it("rejects Contact page FAQs that are also assigned to a category", async () => {
    const { db, category, at } = await setup();
    await expect(createKnowledgeFaq(db, {
      question: "Contact us",
      answerMarkdown: "Use the contact page form.",
      categoryId: category.categoryId,
      placement: "contact",
      status: "published",
    }, "admin-1", at)).rejects.toMatchObject({ code: "knowledge_faq_context_conflict" });
  });

  it("validates FAQ question, answer, category reference and sort order", async () => {
    const { db, at } = await setup();
    await expect(createKnowledgeFaq(db, {
      question: "No", answerMarkdown: "This answer is long enough for validation.",
    }, "admin-1", at)).rejects.toMatchObject({ status: 400, code: "knowledge_faq_input_invalid" });
    await expect(createKnowledgeFaq(db, {
      question: "How do I get help?", answerMarkdown: "This answer is long enough for validation.", sortOrder: -1,
    }, "admin-1", at)).rejects.toMatchObject({ status: 400, code: "knowledge_faq_sort_invalid" });
    await expect(createKnowledgeFaq(db, {
      question: "How do I get help?", answerMarkdown: "This answer is long enough for validation.", categoryId: "bad id",
    }, "admin-1", at)).rejects.toMatchObject({ status: 400, code: "knowledge_faq_category_invalid" });
  });
});
