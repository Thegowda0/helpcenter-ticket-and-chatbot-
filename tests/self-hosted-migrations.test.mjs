import { describe, expect, it } from "vitest";
import { expectedSchemaObjects, existingHelpCenterSchemaObjects } from "../scripts/apply-self-hosted-migrations.mjs";

describe("D1 schema integrity inventory", () => {
  it("collects registered tables, indexes and triggers and includes the migration ledger", () => {
    const migrations = [
      {
        id: "0001_core",
        statements: [
          "CREATE TABLE support_principals (principal_id TEXT PRIMARY KEY)",
          "CREATE UNIQUE INDEX idx_support_principals_email ON support_principals (email)",
          "CREATE TRIGGER trg_support_principals_audit AFTER INSERT ON support_principals BEGIN SELECT 1; END",
        ],
      },
      {
        id: "0002_chat",
        statements: [
          "CREATE TABLE IF NOT EXISTS support_conversations (conversation_id TEXT PRIMARY KEY)",
          "CREATE INDEX IF NOT EXISTS idx_support_conversations_updated ON support_conversations (updated_at)",
        ],
      },
    ];
    expect(expectedSchemaObjects(migrations)).toEqual([
      "index:idx_support_conversations_updated",
      "index:idx_support_principals_email",
      "table:hc_schema_migrations",
      "table:support_conversations",
      "table:support_principals",
      "trigger:trg_support_principals_audit",
    ]);
  });

  it("ignores non-DDL statements when building the integrity inventory", () => {
    expect(expectedSchemaObjects([{
      id: "0001_seed",
      statements: [
        "INSERT INTO support_policy (id) VALUES (1)",
        "UPDATE support_tickets SET status='active'",
        "ALTER TABLE support_tickets ADD COLUMN timezone TEXT",
      ],
    }])).toEqual(["table:hc_schema_migrations"]);
  });
});

describe("D1 migration ledger bootstrap guard", () => {
  const migrations = [{
    id: "0001_core",
    statements: [
      "CREATE TABLE support_principals (principal_id TEXT PRIMARY KEY)",
      "CREATE INDEX idx_support_principals_type ON support_principals (principal_type)",
    ],
  }];

  it("ignores Cloudflare-managed bookkeeping tables in an otherwise empty D1 database", () => {
    expect(existingHelpCenterSchemaObjects(
      new Set(["table:_cf_KV"]),
      migrations,
    )).toEqual([]);
  });

  it("still blocks bootstrap when registered HelpCenter schema objects exist without a ledger", () => {
    expect(existingHelpCenterSchemaObjects(
      new Set(["table:_cf_KV", "table:support_principals", "index:idx_support_principals_type"]),
      migrations,
    )).toEqual(["table:support_principals", "index:idx_support_principals_type"]);
  });

  it("does not mistake unrelated tables for registered HelpCenter schema", () => {
    expect(existingHelpCenterSchemaObjects(
      new Set(["table:custom_extension_state", "table:_cf_KV"]),
      migrations,
    )).toEqual([]);
  });
});
