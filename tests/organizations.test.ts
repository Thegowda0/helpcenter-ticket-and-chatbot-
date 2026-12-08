import { describe, expect, it } from "vitest";
import { normalizeOrganizationInvitationEmail, normalizeOrganizationSlug } from "../src/organizations/service";
import { migrations } from "../src/db/registry";
import { readFileSync } from "node:fs";

describe("SaaS organization foundation",()=>{
  it("normalizes and validates organization URL slugs",()=>{
    expect(normalizeOrganizationSlug(" Acme-Support ")).toBe("acme-support");
    expect(()=>normalizeOrganizationSlug("ab")).toThrow();
    expect(()=>normalizeOrganizationSlug("-acme")).toThrow();
    expect(()=>normalizeOrganizationSlug("acme--support")).toThrow();
    expect(()=>normalizeOrganizationSlug("acme/support")).toThrow();
    expect(()=>normalizeOrganizationSlug("a".repeat(64))).toThrow();
  });
  it("normalizes invitation email addresses",()=>{
    expect(normalizeOrganizationInvitationEmail(" OWNER@Example.COM ")).toBe("owner@example.com");
    expect(()=>normalizeOrganizationInvitationEmail("not-an-email")).toThrow();
    expect(()=>normalizeOrganizationInvitationEmail(" ")).toThrow();
  });
  it("adds tenant organization, membership, invitation and audit tables without rewriting support data",()=>{
    const migration=migrations.find(item=>item.id==="0043_organizations_and_memberships");
    const sql=migration?.statements.join("\n")??"";
    expect(migration).toBeDefined();
    expect(sql).toContain("CREATE TABLE support_organizations");
    expect(sql).toContain("CREATE TABLE support_organization_memberships");
    expect(sql).toContain("PRIMARY KEY (organization_id, principal_id)");
    expect(sql).toContain("CREATE TABLE support_organization_invitations");
    expect(sql).toContain("token_hash TEXT NOT NULL UNIQUE");
    expect(sql).toContain("claim_id TEXT");
    expect(sql).toContain("CREATE TABLE support_organization_audit_events");
    expect(sql).not.toMatch(/DROP TABLE|DELETE FROM|UPDATE support_tickets/i);
  });
  it("exposes organization management only through the authenticated platform admin API",()=>{
    const route=readFileSync(new URL("../src/routes/support.ts",import.meta.url),"utf8");
    expect(route).toContain('url.pathname === "/v1/admin/organizations"');
    expect(route).toContain('requireAnyRole(context as never, ["admin"])');
    expect(route).toContain("ownerPrincipalId: context.principalId");
    expect(route).toContain("listOrganizations(database, limit)");
    expect(route).toContain("createOrganizationInvitation(database");
    expect(route).toContain("acceptOrganizationInvitation(database");
    expect(route).toContain("revokeOrganizationInvitation(database");
  });
});
