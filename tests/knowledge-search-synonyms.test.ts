import { afterEach, describe, expect, it } from "vitest";
import { applyMigrations } from "../src/db/migrations";
import { migrations } from "../src/db/registry";
import { createKnowledgeArticle, searchPublishedKnowledge } from "../src/support/knowledge-base";
import {
  createKnowledgeSearchSynonym,
  deleteKnowledgeSearchSynonym,
  listKnowledgeSearchSynonyms,
  updateKnowledgeSearchSynonym,
} from "../src/support/knowledge-search-synonyms";
import { SQLiteD1 } from "./sqlite-d1";

describe("Knowledge Base search synonym dictionary", () => {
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
      title: "OTP account recovery",
      summary: "Secure your account access with a temporary credential.",
      bodyMarkdown: "Open the account security page and enter the temporary credential displayed on your device to restore access.",
      status: "published",
    }, "admin-1", at);
    return { db, at, article };
  }

  it("creates, lists, updates, disables and deletes synonym rules", async () => {
    const { db, at } = await setup();
    const created = await createKnowledgeSearchSynonym(db, {
      canonicalTerm: "OTP",
      synonyms: ["one-time password", "verification code", "one-time password"],
    }, "admin-1", at);
    expect(created).toMatchObject({
      canonicalTerm: "OTP",
      synonyms: ["one-time password", "verification code"],
      status: "active",
    });
    expect((await listKnowledgeSearchSynonyms(db))[0].synonymId).toBe(created.synonymId);

    const updated = await updateKnowledgeSearchSynonym(db, created.synonymId, {
      canonicalTerm: "One Time Password",
      synonyms: ["OTP", "login code"],
      status: "inactive",
    }, "admin-1", "2026-12-08T00:00:00.000Z");
    expect(updated).toMatchObject({
      canonicalTerm: "One Time Password",
      synonyms: ["OTP", "login code"],
      status: "inactive",
    });
    expect(await searchPublishedKnowledge(db, "login code", 10)).toHaveLength(0);
    await deleteKnowledgeSearchSynonym(db, created.synonymId);
    expect(await listKnowledgeSearchSynonyms(db)).toHaveLength(0);
  });

  it("expands approved alternative phrases into article search", async () => {
    const { db, at, article } = await setup();
    await createKnowledgeSearchSynonym(db, {
      canonicalTerm: "OTP",
      synonyms: ["one-time password", "verification code"],
    }, "admin-1", at);
    expect((await searchPublishedKnowledge(db, "one-time password", 10)).map(item => item.articleId))
      .toContain(article.articleId);
    expect((await searchPublishedKnowledge(db, "verification code", 10)).map(item => item.articleId))
      .toContain(article.articleId);
  });

  it("rejects duplicate canonical terms, malformed values and unknown updates", async () => {
    const { db, at } = await setup();
    await createKnowledgeSearchSynonym(db, {
      canonicalTerm: "OTP", synonyms: ["one-time password"],
    }, "admin-1", at);
    await expect(createKnowledgeSearchSynonym(db, {
      canonicalTerm: " otp ", synonyms: ["login code"],
    }, "admin-1", at)).rejects.toMatchObject({ status: 409, code: "knowledge_synonym_exists" });
    await expect(createKnowledgeSearchSynonym(db, {
      canonicalTerm: "x", synonyms: [],
    }, "admin-1", at)).rejects.toMatchObject({ status: 400, code: "knowledge_synonym_invalid" });
    await expect(createKnowledgeSearchSynonym(db, {
      canonicalTerm: "Returns", synonyms: "refund",
    }, "admin-1", at)).rejects.toMatchObject({ status: 400, code: "knowledge_synonyms_invalid" });
    await expect(updateKnowledgeSearchSynonym(db, "missing-rule", {
      canonicalTerm: "Refund", synonyms: ["return"],
    }, "admin-1", at)).rejects.toMatchObject({ status: 404, code: "knowledge_synonym_not_found" });
  });

  it("does not expand inactive rules", async () => {
    const { db, at } = await setup();
    await createKnowledgeSearchSynonym(db, {
      canonicalTerm: "OTP", synonyms: ["login token"], status: "inactive",
    }, "admin-1", at);
    expect(await searchPublishedKnowledge(db, "login token", 10)).toHaveLength(0);
  });
});
