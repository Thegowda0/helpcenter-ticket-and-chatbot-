import { describe, expect, it } from "vitest";
import { isApplicationSchemaObject } from "./apply-self-hosted-migrations.mjs";

describe("D1 schema object classification", () => {
  it("ignores Cloudflare-managed internal tables", () => {
    expect(isApplicationSchemaObject({ type: "table", name: "_cf_KV" })).toBe(false);
    expect(isApplicationSchemaObject({ type: "table", name: "_cf_internal" })).toBe(false);
  });

  it("ignores SQLite internal objects", () => {
    expect(isApplicationSchemaObject({ type: "table", name: "sqlite_sequence" })).toBe(false);
  });

  it("keeps real HelpCenter application schema objects", () => {
    expect(isApplicationSchemaObject({ type: "table", name: "hc_tickets" })).toBe(true);
    expect(isApplicationSchemaObject({ type: "index", name: "idx_hc_tickets_status" })).toBe(true);
    expect(isApplicationSchemaObject({ type: "trigger", name: "hc_ticket_updated" })).toBe(true);
  });

  it("rejects unsupported schema object types", () => {
    expect(isApplicationSchemaObject({ type: "view", name: "hc_ticket_view" })).toBe(false);
  });
});
