import { afterEach, describe, expect, it } from "vitest";
import { applyMigrations } from "../src/db/migrations";
import { migrations } from "../src/db/registry";
import { requireActiveOrganizationContext, requireLegacyConversation, requireLegacyTicket, requireOrganizationConversation, requireOrganizationTicket, requireOrganizationAssignableStaff } from "../src/organizations/tenant-context";
import { SQLiteD1 } from "./sqlite-d1";

describe("organization tenant context", () => {
  let database: SQLiteD1 | undefined;
  afterEach(() => database?.close());

  async function setup() {
    database = new SQLiteD1();
    const db = database as unknown as D1Database;
    await applyMigrations(db, migrations);
    const now = "2026-12-08T00:00:00.000Z";
    await database.prepare("INSERT INTO support_principals (principal_id,principal_type,status,created_at,updated_at) VALUES ('owner-1','admin','active',?,?),('customer-1','customer','active',?,?),('agent-1','agent','active',?,?)")
      .bind(now,now,now,now,now,now).run();
    await database.prepare("INSERT INTO support_organizations (organization_id,slug,name,created_by_principal_id,created_at,updated_at) VALUES ('org-1','acme-support','Acme Support','owner-1',?,?)")
      .bind(now,now).run();
    await database.prepare("INSERT INTO support_organization_memberships (organization_id,principal_id,role,status,joined_at,created_at,updated_at) VALUES ('org-1','owner-1','owner','active',?,?,?),('org-1','customer-1','customer','active',?,?,?),('org-1','agent-1','agent','active',?,?,?)")
      .bind(now,now,now,now,now,now,now,now,now).run();
    await database.prepare("INSERT INTO principal_roles (assignment_id,principal_id,role,granted_at) VALUES ('role-agent-1','agent-1','agent',?),('role-owner-1','owner-1','admin',?)").bind(now,now).run();
    await database.prepare("INSERT INTO support_sessions (session_id,token_hash,principal_id,issued_at,expires_at,revoked_at,last_seen_at,active_organization_id) VALUES ('session-1','hash','owner-1',1,2000000000,NULL,1,'org-1'),('session-2','hash-2','customer-1',1,2000000000,NULL,1,'org-1')")
      .run();
    return db;
  }

  it("adds nullable organization ownership without assigning legacy records", async () => {
    const db = await setup();
    const tickets = await database!.prepare("PRAGMA table_info(support_tickets)").all<{ name: string; notnull: number }>();
    const conversations = await database!.prepare("PRAGMA table_info(support_conversations)").all<{ name: string; notnull: number }>();
    expect(tickets.results.find(column => column.name === "organization_id")?.notnull).toBe(0);
    expect(conversations.results.find(column => column.name === "organization_id")?.notnull).toBe(0);
    expect(await database!.prepare("SELECT COUNT(*) AS total FROM support_tickets WHERE organization_id IS NULL").first<{total:number}>()).toMatchObject({total:0});
    expect(migrations.find(migration => migration.id === "0045_support_domain_organization_scope")).toBeDefined();
    void db;
  });

  it("resolves only an active membership for the authenticated selected session", async () => {
    const db = await setup();
    await expect(requireActiveOrganizationContext(db, {
      sessionId:"session-1",principalId:"owner-1",activeOrganizationId:"org-1",
    })).resolves.toEqual({organizationId:"org-1",role:"owner"});
    await expect(requireActiveOrganizationContext(db, {
      sessionId:"session-1",principalId:"customer-1",activeOrganizationId:"org-1",
    })).rejects.toMatchObject({code:"active_organization_membership_required"});
    await database!.prepare("UPDATE support_principals SET status='suspended' WHERE principal_id='owner-1'").run();
    await expect(requireActiveOrganizationContext(db, {
      sessionId:"session-1",principalId:"owner-1",activeOrganizationId:"org-1",
    })).rejects.toMatchObject({code:"active_organization_membership_required"});
    await database!.prepare("UPDATE support_principals SET status='active' WHERE principal_id='owner-1'").run();
    await database!.prepare("UPDATE support_organization_memberships SET role='customer' WHERE organization_id='org-1' AND principal_id='owner-1'").run();
    await expect(requireActiveOrganizationContext(db, {
      sessionId:"session-1",principalId:"owner-1",activeOrganizationId:"org-1",
    })).rejects.toMatchObject({code:"active_organization_membership_required"});
  });

  it("fails closed when selection is missing or membership/organization is suspended", async () => {
    const db = await setup();
    await expect(requireActiveOrganizationContext(db, {
      sessionId:"session-1",principalId:"owner-1",activeOrganizationId:null,
    })).rejects.toMatchObject({code:"active_organization_required"});
    await database!.prepare("UPDATE support_organization_memberships SET status='suspended' WHERE organization_id='org-1' AND principal_id='owner-1'").run();
    await expect(requireActiveOrganizationContext(db, {
      sessionId:"session-1",principalId:"owner-1",activeOrganizationId:"org-1",
    })).rejects.toMatchObject({code:"active_organization_membership_required"});
    await database!.prepare("UPDATE support_organization_memberships SET status='active' WHERE organization_id='org-1' AND principal_id='owner-1'").run();
    await database!.prepare("UPDATE support_organizations SET status='suspended' WHERE organization_id='org-1'").run();
    await expect(requireActiveOrganizationContext(db, {
      sessionId:"session-1",principalId:"owner-1",activeOrganizationId:"org-1",
    })).rejects.toMatchObject({code:"active_organization_membership_required"});
  });


  it("allows assignment targets only when they are active staff members of the same organization", async () => {
    const db = await setup();
    await expect(requireOrganizationAssignableStaff(db, "org-1", "agent-1")).resolves.toBeUndefined();
    await expect(requireOrganizationAssignableStaff(db, "org-1", "customer-1"))
      .rejects.toMatchObject({ code: "organization_assignment_target_invalid" });
    await expect(requireOrganizationAssignableStaff(db, "another-org", "agent-1"))
      .rejects.toMatchObject({ code: "organization_assignment_target_invalid" });
    await database!.prepare("UPDATE support_organization_memberships SET status='suspended' WHERE organization_id='org-1' AND principal_id='agent-1'").run();
    await expect(requireOrganizationAssignableStaff(db, "org-1", "agent-1"))
      .rejects.toMatchObject({ code: "organization_assignment_target_invalid" });
  });

  it("does not resolve a ticket outside the selected organization", async () => {
    const db = await setup();
    const now = "2026-12-08T00:00:00.000Z";
    await database!.prepare("INSERT INTO support_conversations (conversation_id,principal_id,conversation_type,status,title,organization_id,created_at,updated_at) VALUES ('conv-1','owner-1','human','active','Ticket chat','org-1',?,?)").bind(now,now).run();
    await database!.prepare("INSERT INTO support_tickets (ticket_id,ticket_number,customer_principal_id,human_conversation_id,subject,status,priority,last_activity_at,organization_id,created_at,updated_at) VALUES ('ticket-1','T-1','owner-1','conv-1','Order issue','active','normal',?,'org-1',?,?)").bind(now,now,now).run();
    await expect(requireOrganizationTicket(db,"org-1","ticket-1")).resolves.toBeUndefined();
    await expect(requireOrganizationTicket(db,"another-org","ticket-1")).rejects.toMatchObject({status:404});
    await expect(requireOrganizationConversation(db,"org-1","conv-1")).resolves.toBeUndefined();
    await expect(requireLegacyConversation(db,"conv-1")).rejects.toMatchObject({status:404});
    await expect(requireLegacyTicket(db,"ticket-1")).rejects.toMatchObject({status:404});
  });
});

describe("organization ticket read route contract", () => {
  it("keeps tenant ticket collection and detail routes behind the active-organization guard", async () => {
    const source = await import("../src/routes/support");
    expect(typeof source.supportApiRoute).toBe("function");
    // The general legacy ticket routes remain separate; organization routes
    // require the selected session organization and add organization_id SQL predicates.
    const { readFileSync } = await import("node:fs");
    const routeSource = readFileSync(new URL("../src/routes/support.ts", import.meta.url), "utf8");
    expect(routeSource).toContain("/v1/organizations/");
    expect(routeSource).toContain("requireActiveOrganizationContext(database");
    expect(routeSource).toContain("t.organization_id = ?");
    expect(routeSource).toContain("organizationMessageMatch");
    expect(routeSource).toContain("organizationReadMatch");
    expect(routeSource).toContain("organizationConversationAttachmentMatch");
    expect(routeSource).toContain("organizationAttachmentDownloadMatch");
    expect(routeSource).toContain("requireOrganizationConversation(database, tenant.organizationId");
    expect(routeSource).toContain("c.organization_id=?");
    expect(routeSource).toContain("requireLegacyConversation(database, legacyConversationId)");
    expect(routeSource).toContain("requireLegacyTicket(database, legacyTicketId)");
    expect(routeSource).toContain("organizationTicketOperationMatch");
    expect(routeSource).toContain("organizationTicketTagCollection");
    expect(routeSource).toContain("organizationTicketTagItem");
    expect(routeSource).toContain("organizationTicketTagsMatch");
    expect(routeSource).toContain("support_organization_ticket_tag_links");
    expect(routeSource).toContain("organization_id IS NULL");
    expect(routeSource).toContain("requireOrganizationAssignableStaff(database, tenant.organizationId");
    expect(routeSource).toContain("ticket_claim_unavailable");
    expect(routeSource).toContain("closeSupportTicket(database, {");
    expect(routeSource).toContain("reopenSupportTicket(database, {");
    expect(routeSource).toContain("assignments|priority");
    expect(routeSource).toContain('if (action === "priority" && request.method !== "PUT")');
    expect(routeSource).toContain("organizationId: tenant.organizationId");
    expect(routeSource).toContain("updateSupportTicketPriority(database, {");
    expect(routeSource).toContain("t.organization_id IS NULL");
    const workerSource = readFileSync(new URL("../src/index.ts", import.meta.url), "utf8");
    expect(workerSource).toContain("dispatchWaitingOrganizationSupportTickets(env.DB");
    expect(workerSource).toContain("organization_capacity_released_dispatch");
    expect(workerSource).toContain("scheduled_organization_queue_dispatch");
    expect(workerSource).toContain("mayCreateOutboxEvent");
    expect(workerSource).toContain("(assignment|claim|transfer|close|reopen|priority|tags)$/.test(path)");

    expect(routeSource).toContain("c.organization_id IS NULL");
  });
});
