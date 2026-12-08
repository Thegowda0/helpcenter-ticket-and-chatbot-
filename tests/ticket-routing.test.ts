import { afterEach, describe, expect, it, vi } from "vitest";
import { applyMigrations } from "../src/db/migrations";
import { migrations } from "../src/db/registry";
import { SQLiteD1 } from "./sqlite-d1";
import { dispatchWaitingOrganizationSupportTickets, dispatchWaitingSupportTickets, routeWaitingSupportTicket } from "../src/support/ticket-routing";
import { assignSupportTicket } from "../src/support/operations";

describe("automatic ticket routing", () => {
  it("leaves the ticket unassigned when there are no effectively available agents", async () => {
    const db = {
      prepare: vi.fn((sql: string) => {
        const statement = {
          bind: vi.fn(() => statement),
          first: vi.fn(async () => sql.includes("FROM support_tickets")
            ? { assignedAgentPrincipalId: null, status: "queued" } : null),
          all: vi.fn(async () => ({ success: true, results: [] })),
        };
        return statement;
      }),
      batch: vi.fn(),
    } as unknown as D1Database;
    const result = await routeWaitingSupportTicket(db, "ticket-1", new Date("2026-12-05T12:00:00.000Z"));
    expect(result).toEqual({ status: "unassigned", assignedAgentPrincipalId: null, assignment: null });
    expect(db.batch).not.toHaveBeenCalled();
  });

  it("does not change a ticket already assigned manually", async () => {
    const db = {
      prepare: vi.fn(() => {
        const statement = { bind: vi.fn(() => statement), first: vi.fn(async () => ({ assignedAgentPrincipalId: "agent-manual", status: "queued" })) };
        return statement;
      }),
      batch: vi.fn(),
    } as unknown as D1Database;
    const result = await routeWaitingSupportTicket(db, "ticket-1");
    expect(result).toMatchObject({ status: "assigned", assignedAgentPrincipalId: "agent-manual", assignment: null });
    expect(db.batch).not.toHaveBeenCalled();
  });

  describe("per-agent ticket capacity", () => {
    let database: SQLiteD1 | undefined;
    afterEach(() => database?.close());

    async function seedCapacity(maxActiveTickets: number): Promise<D1Database> {
      database = new SQLiteD1();
      const d1 = database as unknown as D1Database;
      await applyMigrations(d1, migrations);
      const at = "2026-12-07T12:00:00.000Z";
      await database.prepare(
        "INSERT INTO support_principals (principal_id,principal_type,status,display_name,created_at,updated_at) VALUES ('customer-cap','customer','active','Customer',?,?),('agent-cap','agent','active','Available agent',?,?),('admin-cap','admin','active','Administrator',?,?)",
      ).bind(at, at, at, at, at, at).run();
      await database.prepare(
        "INSERT INTO principal_roles (assignment_id,principal_id,role,granted_at) VALUES ('role-cap-agent','agent-cap','agent',?),('role-cap-admin','admin-cap','admin',?)",
      ).bind(at, at).run();
      await database.prepare(
        "INSERT INTO support_agent_presence (principal_id,is_available,last_seen_at,cooldown_until,force_logged_out,daily_available_from,daily_available_until,updated_at,timezone) VALUES ('agent-cap',1,?,NULL,0,NULL,NULL,?,'UTC')",
      ).bind(at, at).run();
      await database.prepare(
        "INSERT INTO support_agent_ticket_settings (principal_id,max_active_tickets,updated_by_principal_id,updated_at) VALUES ('agent-cap',?,'admin-cap',?)",
      ).bind(maxActiveTickets, at).run();
      await database.prepare(
        "INSERT INTO support_organizations (organization_id,slug,name,created_by_principal_id,created_at,updated_at) VALUES ('00000000-0000-4000-8000-000000000001','tenant-cap','Tenant Capacity','admin-cap',?,?)",
      ).bind(at, at).run();
      await database.prepare(
        "INSERT INTO support_organization_memberships (organization_id,principal_id,role,status,joined_at,created_at,updated_at) VALUES ('00000000-0000-4000-8000-000000000001','agent-cap','agent','active',?,?,?)",
      ).bind(at, at, at).run();
      await database.prepare(
        "INSERT INTO support_tickets (ticket_id,ticket_number,customer_principal_id,subject,status,assigned_agent_principal_id,organization_id,last_activity_at,created_at,updated_at) VALUES ('ticket-active','HC-2026-000101','customer-cap','Existing ticket','active','agent-cap',NULL,?,?,?),('ticket-queued','HC-2026-000102','customer-cap','New ticket','queued',NULL,NULL,?,?,?),('ticket-tenant-queued','HC-2026-000103','customer-cap','Tenant ticket','queued',NULL,'00000000-0000-4000-8000-000000000001',?,?,?)",
      ).bind(at, at, at, at, at, at, at, at, at).run();
      return d1;
    }

    it("does not auto-assign a new ticket when an agent has reached capacity", async () => {
      const d1 = await seedCapacity(1);
      const result = await routeWaitingSupportTicket(d1, "ticket-queued", new Date("2026-12-07T12:00:00.000Z"));
      expect(result).toEqual({ status: "unassigned", assignedAgentPrincipalId: null, assignment: null });
      expect(await database!.prepare(
        "SELECT assigned_agent_principal_id FROM support_tickets WHERE ticket_id='ticket-queued'",
      ).first()).toMatchObject({ assigned_agent_principal_id: null });
    });


    it("rejects a direct claim when the agent has no remaining ticket capacity", async () => {
      const d1 = await seedCapacity(1);
      await expect(assignSupportTicket(d1, {
        ticketId: "ticket-queued",
        agentPrincipalId: "agent-cap",
        actorPrincipalId: "agent-cap",
        assignmentType: "claim",
        onlyIfUnassigned: true,
      })).rejects.toMatchObject({ status: 409, code: "agent_ticket_capacity_reached" });
      expect(await database!.prepare(
        "SELECT assigned_agent_principal_id FROM support_tickets WHERE ticket_id='ticket-queued'",
      ).first()).toMatchObject({ assigned_agent_principal_id: null });
    });

    it("dispatches tenant tickets only to an available member of that same organization", async () => {
      const d1 = await seedCapacity(2);
      const result = await dispatchWaitingOrganizationSupportTickets(d1, new Date("2026-12-07T12:00:00.000Z"));
      expect(result).toEqual({ scanned: 1, assigned: 1, remaining: 0 });
      expect(await database!.prepare(
        "SELECT assigned_agent_principal_id,status,organization_id FROM support_tickets WHERE ticket_id='ticket-tenant-queued'",
      ).first()).toMatchObject({
        assigned_agent_principal_id: "agent-cap",
        status: "active",
        organization_id: "00000000-0000-4000-8000-000000000001",
      });
    });

    it("leaves tenant tickets queued when the organization's staff membership is suspended", async () => {
      const d1 = await seedCapacity(2);
      await database!.prepare(
        "UPDATE support_organization_memberships SET status='suspended' WHERE organization_id='00000000-0000-4000-8000-000000000001' AND principal_id='agent-cap'",
      ).run();
      const result = await dispatchWaitingOrganizationSupportTickets(d1, new Date("2026-12-07T12:00:00.000Z"));
      expect(result).toEqual({ scanned: 1, assigned: 0, remaining: 1 });
      expect(await database!.prepare(
        "SELECT assigned_agent_principal_id,status FROM support_tickets WHERE ticket_id='ticket-tenant-queued'",
      ).first()).toMatchObject({ assigned_agent_principal_id: null, status: "queued" });
    });

    it("does not route an organization-owned ticket through the legacy automatic router", async () => {
      const d1 = await seedCapacity(2);
      const result = await routeWaitingSupportTicket(d1, "ticket-tenant-queued", new Date("2026-12-07T12:00:00.000Z"));
      expect(result).toEqual({ status: "unassigned", assignedAgentPrincipalId: null, assignment: null });
      expect(await database!.prepare(
        "SELECT assigned_agent_principal_id,status FROM support_tickets WHERE ticket_id='ticket-tenant-queued'",
      ).first()).toMatchObject({ assigned_agent_principal_id: null, status: "queued" });
    });

    it("auto-assigns when the agent has capacity remaining", async () => {
      const d1 = await seedCapacity(2);
      const result = await dispatchWaitingSupportTickets(d1, new Date("2026-12-07T12:00:00.000Z"));
      expect(result).toEqual({ scanned: 1, assigned: 1, remaining: 0 });
      expect(await database!.prepare(
        "SELECT assigned_agent_principal_id,status FROM support_tickets WHERE ticket_id='ticket-queued'",
      ).first()).toMatchObject({ assigned_agent_principal_id: "agent-cap", status: "active" });
      expect(await database!.prepare(
        "SELECT assigned_agent_principal_id,status FROM support_tickets WHERE ticket_id='ticket-tenant-queued'",
      ).first()).toMatchObject({ assigned_agent_principal_id: null, status: "queued" });
    });

    it("keeps a queued ticket unassigned when availability is revoked after candidate selection", async () => {
      const d1 = await seedCapacity(2);
      const raw = database!;
      const racingDatabase = {
        prepare: raw.prepare.bind(raw),
        batch: async (statements: D1PreparedStatement[]) => {
          await raw.prepare("UPDATE support_agent_presence SET force_logged_out=1 WHERE principal_id='agent-cap'").run();
          return raw.batch(statements);
        },
      } as unknown as D1Database;

      const result = await routeWaitingSupportTicket(
        racingDatabase, "ticket-queued", new Date("2026-12-07T12:00:00.000Z"),
      );
      expect(result).toEqual({ status: "unassigned", assignedAgentPrincipalId: null, assignment: null });
      expect(await raw.prepare("SELECT assigned_agent_principal_id FROM support_tickets WHERE ticket_id='ticket-queued'").first())
        .toMatchObject({ assigned_agent_principal_id: null });
      expect(Number((await raw.prepare("SELECT COUNT(*) AS total FROM support_ticket_assignments WHERE ticket_id='ticket-queued'").first<{total:number}>())?.total)).toBe(0);
      expect(Number((await raw.prepare("SELECT COUNT(*) AS total FROM support_audit_events WHERE target_id='ticket-queued' AND action='ticket.assigned'").first<{total:number}>())?.total)).toBe(0);
      expect(Number((await raw.prepare("SELECT COUNT(*) AS total FROM support_outbox WHERE aggregate_id='ticket-queued' AND event_type='ticket.assigned'").first<{total:number}>())?.total)).toBe(0);
    });

    it("rejects a direct claim when effective availability changes before the assignment write", async () => {
      const d1 = await seedCapacity(2);
      const raw = database!;
      const racingDatabase = {
        prepare: raw.prepare.bind(raw),
        batch: async (statements: D1PreparedStatement[]) => {
          await raw.prepare("UPDATE support_agent_presence SET is_available=0 WHERE principal_id='agent-cap'").run();
          return raw.batch(statements);
        },
      } as unknown as D1Database;

      await expect(assignSupportTicket(racingDatabase, {
        ticketId: "ticket-queued",
        agentPrincipalId: "agent-cap",
        actorPrincipalId: "agent-cap",
        assignmentType: "claim",
        onlyIfUnassigned: true,
        requireEffectiveAvailability: true,
        assignedAt: "2026-12-07T12:00:00.000Z",
      })).rejects.toMatchObject({ status: 409, code: "agent_not_available" });
      expect(await raw.prepare("SELECT assigned_agent_principal_id FROM support_tickets WHERE ticket_id='ticket-queued'").first())
        .toMatchObject({ assigned_agent_principal_id: null });
      expect(Number((await raw.prepare("SELECT COUNT(*) AS total FROM support_ticket_assignments WHERE ticket_id='ticket-queued'").first<{total:number}>())?.total)).toBe(0);
      expect(Number((await raw.prepare("SELECT COUNT(*) AS total FROM support_outbox WHERE aggregate_id='ticket-queued' AND event_type='ticket.assigned'").first<{total:number}>())?.total)).toBe(0);
    });
  });
});
