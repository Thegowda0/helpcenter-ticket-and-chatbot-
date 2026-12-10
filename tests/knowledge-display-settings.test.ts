import { afterEach, describe, expect, it } from "vitest";
import { handleRequest } from "../src/app";
import { applyMigrations } from "../src/db/migrations";
import { migrations } from "../src/db/registry";
import { getKnowledgeDisplaySettings, updateKnowledgeDisplaySettings } from "../src/support/knowledge-display-settings";
import { createKnowledgeArticle } from "../src/support/knowledge-base";
import { createKnowledgeCategory } from "../src/support/knowledge-categories";
import { SQLiteD1 } from "./sqlite-d1";

describe("Knowledge Base display settings", () => {
  let database: SQLiteD1 | undefined;
  afterEach(() => database?.close());

  async function setup() {
    database = new SQLiteD1();
    const db = database as unknown as D1Database;
    await applyMigrations(db, migrations);
    const at = "2026-12-10T00:00:00.000Z";
    await database.prepare(`INSERT INTO support_principals
      (principal_id,principal_type,status,created_at,updated_at)
      VALUES ('admin-1','admin','active',?,?)`).bind(at, at).run();
    return { db, at };
  }

  const baseSettings = {
    faqPosition: "top",
    showBreadcrumbs: false,
    showFaqs: true,
    showRelated: false,
    showToc: true,
    showHelpful: false,
    showReadingTime: true,
    showViewCount: false,
    showShare: true,
    showPrint: false,
    categoryArticlesPerPage: 5,
    expectedVersion: 0,
    actorPrincipalId: "admin-1",
  } as const;

  it("returns source-compatible defaults before the first save", async () => {
    const { db } = await setup();
    expect(await getKnowledgeDisplaySettings(db)).toEqual({
      faqPosition: "bottom",
      showBreadcrumbs: true,
      showFaqs: true,
      showRelated: true,
      showToc: true,
      showHelpful: true,
      showReadingTime: true,
      showViewCount: true,
      showShare: true,
      showPrint: true,
      categoryArticlesPerPage: 12,
      version: 0,
      updatedAt: null,
    });
  });

  it("persists every display control and advances the optimistic version", async () => {
    const { db } = await setup();
    const saved = await updateKnowledgeDisplaySettings(db, baseSettings, "2026-12-10T00:01:00.000Z");
    expect(saved).toMatchObject({
      faqPosition: "top",
      showBreadcrumbs: false,
      showFaqs: true,
      showRelated: false,
      showToc: true,
      showHelpful: false,
      showReadingTime: true,
      showViewCount: false,
      showShare: true,
      showPrint: false,
      categoryArticlesPerPage: 5,
      version: 1,
      updatedAt: "2026-12-10T00:01:00.000Z",
    });
  });

  it("rejects invalid FAQ placement, non-boolean toggles and unsafe page sizes", async () => {
    const { db } = await setup();
    await expect(updateKnowledgeDisplaySettings(db, { ...baseSettings, faqPosition: "middle" }))
      .rejects.toMatchObject({ code: "knowledge_display_faq_position_invalid" });
    await expect(updateKnowledgeDisplaySettings(db, { ...baseSettings, showRelated: "yes" }))
      .rejects.toMatchObject({ code: "knowledge_display_toggle_invalid" });
    await expect(updateKnowledgeDisplaySettings(db, { ...baseSettings, categoryArticlesPerPage: 4 }))
      .rejects.toMatchObject({ code: "knowledge_display_page_size_invalid" });
    await expect(updateKnowledgeDisplaySettings(db, { ...baseSettings, categoryArticlesPerPage: 1001 }))
      .rejects.toMatchObject({ code: "knowledge_display_page_size_invalid" });
  });

  it("rejects stale settings saves instead of overwriting a newer version", async () => {
    const { db } = await setup();
    await updateKnowledgeDisplaySettings(db, baseSettings);
    await expect(updateKnowledgeDisplaySettings(db, { ...baseSettings, showRelated: true }))
      .rejects.toMatchObject({ code: "knowledge_display_conflict" });
  });

  it("serves public display settings and applies the configured category page size", async () => {
    const { db, at } = await setup();
    const category = await createKnowledgeCategory(db, {
      name: "Orders", slug: "orders", status: "published",
    }, "admin-1", at);
    await updateKnowledgeDisplaySettings(db, baseSettings, at);
    for (let index = 1; index <= 6; index++) {
      await createKnowledgeArticle(db, {
        title: "Order guide " + index,
        summary: "Reference guide number " + index,
        bodyMarkdown: "Read this order guide for the steps and details you need.",
        categoryIds: [category.categoryId],
        status: "published",
      }, "admin-1", at);
    }

    const settingsResponse = await handleRequest(
      new Request("https://support.test/v1/public/knowledge/display-settings"),
      { APP_ENV: "local", DB: db } as never,
    );
    expect(settingsResponse.status).toBe(200);
    const settingsBody = await settingsResponse.json() as { data: { faqPosition: string; categoryArticlesPerPage: number } };
    expect(settingsBody.data).toMatchObject({ faqPosition: "top", categoryArticlesPerPage: 5 });

    const categoryResponse = await handleRequest(
      new Request("https://support.test/v1/public/knowledge/categories/orders/articles?page=1"),
      { APP_ENV: "local", DB: db } as never,
    );
    expect(categoryResponse.status).toBe(200);
    const categoryBody = await categoryResponse.json() as { data: { items: unknown[]; total: number; perPage: number; totalPages: number } };
    expect(categoryBody.data).toMatchObject({ total: 6, perPage: 5, totalPages: 2 });
    expect(categoryBody.data.items).toHaveLength(5);
  });
});
