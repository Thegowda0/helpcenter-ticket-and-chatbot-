import { afterEach, describe, expect, it } from "vitest";
import { applyMigrations } from "../src/db/migrations";
import { migrations } from "../src/db/registry";
import { transferSupportTicket } from "../src/support/ticket-transfer";
import { assignSupportTicket } from "../src/support/operations";
import { SQLiteD1 } from "./sqlite-d1";

describe("support ticket transfer", () => {
  let database: SQLiteD1 | undefined;
  afterEach(() => database?.close());

  async function seed(targetAvailable = true) {
    database = new SQLiteD1();
    const d1 = database as unknown as D1Database;
    await applyMigrations(d1, migrations);
    const at = "2026-12-07T12:00:00.000Z";
    await database.prepare(
      "INSERT INTO support_principals (principal_id,principal_type,status,display_name,created_at,updated_at) VALUES ('customer-1','customer','active','Customer',?,?),('agent-1','agent','active','Agent One',?,?),('agent-2','agent','active','Agent Two',?,?),('supervisor-1','admin','active','Supervisor',?,?)",
    ).bind(at,at,at,at,at,at,at,at).run();
    await database.prepare(
      "INSERT INTO principal_roles (assignment_id,principal_id,role,granted_at) VALUES ('role-agent-1','agent-1','agent',?),('role-agent-2','agent-2','agent',?),('role-supervisor','supervisor-1','supervisor',?)",
    ).bind(at,at,at).run();
    await database.prepare(
      "INSERT INTO support_agent_presence (principal_id,is_available,last_seen_at,cooldown_until,force_logged_out,daily_available_from,daily_available_until,updated_at,timezone) VALUES ('agent-2',?,?,NULL,0,NULL,NULL,?,'UTC')",
    ).bind(targetAvailable ? 1 : 0, at, at).run();
    await database.prepare(
      "INSERT INTO support_conversations (conversation_id,principal_id,conversation_type,status,title,created_at,updated_at) VALUES ('conv-1','customer-1','human','active','Ticket conversation',?,?)",
    ).bind(at,at).run();
    await database.prepare(
      "INSERT INTO support_conversation_participants (conversation_id,principal_id,participant_role,joined_at) VALUES ('conv-1','customer-1','customer',?),('conv-1','agent-1','agent',?),('conv-1','supervisor-1','supervisor',?)",
    ).bind(at,at,at).run();
    await database.prepare(
      "INSERT INTO support_tickets (ticket_id,ticket_number,customer_principal_id,human_conversation_id,subject,status,assigned_agent_principal_id,assigned_agent_name_snapshot,last_activity_at,created_at,updated_at) VALUES ('ticket-1','HC-2026-000001','customer-1','conv-1','Order issue','active','agent-1','Agent One',?,?,?)",
    ).bind(at,at,at).run();
    await database.prepare(
      "INSERT INTO support_ticket_assignments (assignment_id,ticket_id,agent_principal_id,assigned_by_principal_id,assignment_type,assigned_at) VALUES ('assignment-1','ticket-1','agent-1','supervisor-1','manual',?)",
    ).bind(at).run();
    return { d1, at };
  }

  async function seedTenant() {
    database = new SQLiteD1();
    const d1 = database as unknown as D1Database;
    await applyMigrations(d1, migrations);
    const at = "2026-12-07T12:00:00.000Z";
    const organizationId = "00000000-0000-4000-8000-000000000002";
    await database.prepare("INSERT INTO support_principals (principal_id,principal_type,status,display_name,created_at,updated_at) VALUES ('customer-1','customer','active','Customer',?,?),('agent-1','agent','active','Agent One',?,?),('agent-2','agent','active','Agent Two',?,?),('supervisor-1','admin','active','Supervisor',?,?)").bind(at,at,at,at,at,at,at,at).run();
    await database.prepare("INSERT INTO principal_roles (assignment_id,principal_id,role,granted_at) VALUES ('role-agent-1','agent-1','agent',?),('role-agent-2','agent-2','agent',?),('role-supervisor','supervisor-1','supervisor',?)").bind(at,at,at).run();
    await database.prepare("INSERT INTO support_agent_presence (principal_id,is_available,last_seen_at,cooldown_until,force_logged_out,daily_available_from,daily_available_until,updated_at,timezone) VALUES ('agent-2',1,?,NULL,0,NULL,NULL,?,'UTC')").bind(at,at).run();
    await database.prepare("INSERT INTO support_organizations (organization_id,slug,name,created_by_principal_id,created_at,updated_at) VALUES (?,'transfer-tenant','Transfer Tenant','supervisor-1',?,?)").bind(organizationId,at,at).run();
    await database.prepare("INSERT INTO support_organization_memberships (organization_id,principal_id,role,status,joined_at,created_at,updated_at) VALUES (?,'agent-1','agent','active',?,?,?),(?,'agent-2','agent','active',?,?,?)").bind(organizationId,at,at,at,organizationId,at,at,at).run();
    await database.prepare("INSERT INTO support_conversations (conversation_id,principal_id,conversation_type,status,title,organization_id,created_at,updated_at) VALUES ('conv-1','customer-1','human','active','Ticket conversation',?,?,?)").bind(organizationId,at,at).run();
    await database.prepare("INSERT INTO support_conversation_participants (conversation_id,principal_id,participant_role,joined_at) VALUES ('conv-1','customer-1','customer',?),('conv-1','agent-1','agent',?),('conv-1','supervisor-1','supervisor',?)").bind(at,at,at).run();
    await database.prepare("INSERT INTO support_tickets (ticket_id,ticket_number,customer_principal_id,human_conversation_id,subject,status,assigned_agent_principal_id,assigned_agent_name_snapshot,organization_id,last_activity_at,created_at,updated_at) VALUES ('ticket-1','HC-2026-000001','customer-1','conv-1','Order issue','active','agent-1','Agent One',?,?,?,?)").bind(organizationId,at,at,at).run();
    await database.prepare("INSERT INTO support_ticket_assignments (assignment_id,ticket_id,agent_principal_id,assigned_by_principal_id,assignment_type,assigned_at) VALUES ('assignment-1','ticket-1','agent-1','supervisor-1','manual',?)").bind(at).run();
    return { d1, at, organizationId };
  }
  it("transfers ownership and updates membership, history, audit and outbox atomically", async () => {
    const { d1, at } = await seed();
    const result = await transferSupportTicket(d1, {
      ticketId: "ticket-1", targetAgentPrincipalId: "agent-2",
      actorPrincipalId: "agent-1", canTransferAny: false,
    }, new Date(at));
    expect(result).toMatchObject({
      ticketId: "ticket-1", previousAgentPrincipalId: "agent-1",
      assignedAgentPrincipalId: "agent-2", assignedAt: at,
    });
    expect(await database!.prepare("SELECT assigned_agent_principal_id,status,assigned_agent_name_snapshot FROM support_tickets WHERE ticket_id='ticket-1'").first())
      .toMatchObject({assigned_agent_principal_id:"agent-2",status:"active",assigned_agent_name_snapshot:"Agent Two"});
    expect(await database!.prepare("SELECT ended_at FROM support_ticket_assignments WHERE assignment_id='assignment-1'").first())
      .toMatchObject({ended_at:at});
    expect(await database!.prepare("SELECT agent_principal_id,ended_at FROM support_ticket_assignments WHERE ticket_id='ticket-1' AND ended_at IS NULL").first())
      .toMatchObject({agent_principal_id:"agent-2",ended_at:null});
    expect(await database!.prepare("SELECT left_at FROM support_conversation_participants WHERE conversation_id='conv-1' AND principal_id='agent-1'").first())
      .toMatchObject({left_at:at});
    expect(await database!.prepare("SELECT left_at FROM support_conversation_participants WHERE conversation_id='conv-1' AND principal_id='agent-2'").first())
      .toMatchObject({left_at:null});
    expect(await database!.prepare("SELECT left_at FROM support_conversation_participants WHERE conversation_id='conv-1' AND principal_id='supervisor-1'").first())
      .toMatchObject({left_at:null});

    expect(Number((await database!.prepare("SELECT COUNT(*) AS total FROM support_audit_events WHERE target_id='ticket-1' AND action='ticket.transferred'").first<{total:number}>())?.total)).toBe(1);
    expect(await database!.prepare("SELECT event_type,payload_json FROM support_outbox WHERE aggregate_id='ticket-1'").first())
      .toMatchObject({event_type:"ticket.transferred"});
  });

  it("preserves the current agent's conversation access when a concurrent assignment consumes the target's final capacity slot", async () => {
    const { d1, at } = await seed();
    const racingDatabase = {
      prepare: d1.prepare.bind(d1),
      batch: async (statements: D1PreparedStatement[]) => {
        // Simulate another request committing after capacity preflight but
        // before this assignment's conditional D1 batch executes.
        await database!.prepare(
          "INSERT INTO support_tickets (ticket_id,ticket_number,customer_principal_id,subject,status,assigned_agent_principal_id,last_activity_at,created_at,updated_at) VALUES ('race-ticket','HC-2026-000099','customer-1','Concurrent assignment','active','agent-2',?,?,?)",
        ).bind(at,at,at).run();
        return d1.batch(statements);
      },
    } as unknown as D1Database;

    await expect(assignSupportTicket(racingDatabase, {
      ticketId: "ticket-1",
      agentPrincipalId: "agent-2",
      actorPrincipalId: "agent-1",
      assignmentType: "manual",
    },)).rejects.toMatchObject({status:409,code:"agent_ticket_capacity_reached"});

    expect(await database!.prepare(
      "SELECT assigned_agent_principal_id FROM support_tickets WHERE ticket_id='ticket-1'",
    ).first()).toMatchObject({assigned_agent_principal_id:"agent-1"});
    expect(await database!.prepare(
      "SELECT left_at FROM support_conversation_participants WHERE conversation_id='conv-1' AND principal_id='agent-1'",
    ).first()).toMatchObject({left_at:null});
    expect(await database!.prepare(
      "SELECT COUNT(*) AS total FROM support_ticket_assignments WHERE ticket_id='ticket-1' AND ended_at IS NULL",
    ).first()).toMatchObject({total:1});
    expect(await database!.prepare(
      "SELECT COUNT(*) AS total FROM support_outbox WHERE aggregate_id='ticket-1'",
    ).first()).toMatchObject({total:0});
  });

  it("rejects a reassignment when another agent changes ownership after the ticket snapshot is read", async () => {
    const { d1, at } = await seed();
    await database!.prepare(
      "INSERT INTO support_principals (principal_id,principal_type,status,display_name,created_at,updated_at) VALUES ('agent-3','agent','active','Agent Three',?,?)",
    ).bind(at,at).run();
    await database!.prepare(
      "INSERT INTO principal_roles (assignment_id,principal_id,role,granted_at) VALUES ('role-agent-3','agent-3','agent',?)",
    ).bind(at).run();

    const racingDatabase = {
      prepare: d1.prepare.bind(d1),
      batch: async (statements: D1PreparedStatement[]) => {
        // Commit a competing reassignment after the outer operation read the
        // ticket, so its captured previous assignee is intentionally stale.
        await assignSupportTicket(d1, {
          ticketId: "ticket-1",
          agentPrincipalId: "agent-2",
          actorPrincipalId: "supervisor-1",
          assignmentType: "manual",
        });
        return d1.batch(statements);
      },
    } as unknown as D1Database;

    await expect(assignSupportTicket(racingDatabase, {
      ticketId: "ticket-1",
      agentPrincipalId: "agent-3",
      actorPrincipalId: "supervisor-1",
      assignmentType: "manual",
    })).rejects.toMatchObject({status:409,code:"ticket_not_assignable"});

    expect(await database!.prepare(
      "SELECT assigned_agent_principal_id FROM support_tickets WHERE ticket_id='ticket-1'",
    ).first()).toMatchObject({assigned_agent_principal_id:"agent-2"});
    expect(await database!.prepare(
      "SELECT left_at FROM support_conversation_participants WHERE conversation_id='conv-1' AND principal_id='agent-2'",
    ).first()).toMatchObject({left_at:null});
    expect(await database!.prepare(
      "SELECT left_at FROM support_conversation_participants WHERE conversation_id='conv-1' AND principal_id='agent-3'",
    ).first()).toBeNull();
    expect(await database!.prepare(
      "SELECT COUNT(*) AS total FROM support_ticket_assignments WHERE ticket_id='ticket-1' AND ended_at IS NULL",
    ).first()).toMatchObject({total:1});
  });

  it("rejects a transfer initiated by an agent who does not own the ticket", async () => {
    const { d1 } = await seed();
    await expect(transferSupportTicket(d1, {
      ticketId:"ticket-1", targetAgentPrincipalId:"agent-2",
      actorPrincipalId:"agent-2", canTransferAny:false,
    })).rejects.toMatchObject({status:403,code:"ticket_transfer_forbidden"});
    expect((await database!.prepare("SELECT assigned_agent_principal_id FROM support_tickets WHERE ticket_id='ticket-1'").first<{assigned_agent_principal_id:string}>())?.assigned_agent_principal_id).toBe("agent-1");
  });

  it("rejects transfers to an unavailable agent", async () => {
    const { d1 } = await seed(false);
    await expect(transferSupportTicket(d1, {
      ticketId:"ticket-1", targetAgentPrincipalId:"agent-2",
      actorPrincipalId:"agent-1", canTransferAny:false,
    })).rejects.toMatchObject({status:409,code:"transfer_target_unavailable"});
  });

  it("allows an elevated actor to return a ticket to the unassigned queue", async () => {
    const { d1, at } = await seed();
    const result = await transferSupportTicket(d1, {
      ticketId:"ticket-1", targetAgentPrincipalId:null,
      actorPrincipalId:"supervisor-1", canTransferAny:true,
    }, new Date(at));
    expect(result.assignedAgentPrincipalId).toBeNull();
    expect(await database!.prepare("SELECT assigned_agent_principal_id,status FROM support_tickets WHERE ticket_id='ticket-1'").first())
      .toMatchObject({assigned_agent_principal_id:null,status:"queued"});
    expect(await database!.prepare("SELECT ended_at FROM support_ticket_assignments WHERE assignment_id='assignment-1'").first())
      .toMatchObject({ended_at:at});
  });

  it("rejects transfers when the receiving agent has reached the configured ticket limit", async () => {
    const { d1, at } = await seed();
    await database!.prepare(
      "INSERT INTO support_tickets (ticket_id,ticket_number,customer_principal_id,subject,status,assigned_agent_principal_id,last_activity_at,created_at,updated_at) VALUES ('ticket-2','HC-2026-000002','customer-1','Existing ticket','active','agent-2',?,?,?)",
    ).bind(at, at, at).run();

    await expect(transferSupportTicket(d1, {
      ticketId: "ticket-1", targetAgentPrincipalId: "agent-2",
      actorPrincipalId: "agent-1", canTransferAny: false,
    }, new Date(at))).rejects.toMatchObject({ status: 409, code: "transfer_target_at_capacity" });

    expect(await database!.prepare(
      "SELECT assigned_agent_principal_id FROM support_tickets WHERE ticket_id='ticket-1'",
    ).first()).toMatchObject({ assigned_agent_principal_id: "agent-1" });
  });

  it.each([
    ["manual availability", "UPDATE support_agent_presence SET is_available=0 WHERE principal_id='agent-2'"],
    ["forced logout", "UPDATE support_agent_presence SET force_logged_out=1 WHERE principal_id='agent-2'"],
    ["cooldown", "UPDATE support_agent_presence SET cooldown_until='2026-12-07T12:10:00.000Z' WHERE principal_id='agent-2'"],
    ["expired heartbeat", "UPDATE support_agent_presence SET last_seen_at='2026-12-07T11:57:59.000Z' WHERE principal_id='agent-2'"],
    ["daily schedule", "UPDATE support_agent_presence SET daily_available_from='13:00',daily_available_until='14:00' WHERE principal_id='agent-2'"],
  ])("rejects transfer when receiving agent %s changes after availability preflight", async (_condition, mutationSql) => {
    const { d1, at } = await seed();
    const raw = database!;
    const racingDatabase = {
      prepare: raw.prepare.bind(raw),
      batch: async (statements: D1PreparedStatement[]) => {
        await raw.prepare(mutationSql).run();
        return raw.batch(statements);
      },
    } as unknown as D1Database;

    await expect(transferSupportTicket(racingDatabase, {
      ticketId: "ticket-1",
      targetAgentPrincipalId: "agent-2",
      actorPrincipalId: "agent-1",
      canTransferAny: false,
    }, new Date(at))).rejects.toMatchObject({ status: 409, code: "transfer_target_unavailable" });

    expect(await raw.prepare("SELECT assigned_agent_principal_id FROM support_tickets WHERE ticket_id='ticket-1'").first())
      .toMatchObject({ assigned_agent_principal_id: "agent-1" });
    expect(await raw.prepare("SELECT ended_at FROM support_ticket_assignments WHERE assignment_id='assignment-1'").first())
      .toMatchObject({ ended_at: null });
    expect(await raw.prepare("SELECT left_at FROM support_conversation_participants WHERE conversation_id='conv-1' AND principal_id='agent-1'").first())
      .toMatchObject({ left_at: null });
    expect(Number((await raw.prepare("SELECT COUNT(*) AS total FROM support_ticket_assignments WHERE ticket_id='ticket-1' AND ended_at IS NULL").first<{total:number}>())?.total)).toBe(1);
    expect(Number((await raw.prepare("SELECT COUNT(*) AS total FROM support_outbox WHERE aggregate_id='ticket-1' AND event_type='ticket.transferred'").first<{total:number}>())?.total)).toBe(0);
    expect(Number((await raw.prepare("SELECT COUNT(*) AS total FROM support_audit_events WHERE target_id='ticket-1' AND action='ticket.transferred'").first<{total:number}>())?.total)).toBe(0);
  });

  it("scopes a tenant transfer to active assignees in the same organization", async () => {
    const { d1, at, organizationId } = await seedTenant();

    await expect(transferSupportTicket(d1, {
      ticketId:"ticket-1", organizationId, targetAgentPrincipalId:"agent-2",
      actorPrincipalId:"agent-1", canTransferAny:false,
    }, new Date(at))).resolves.toMatchObject({assignedAgentPrincipalId:"agent-2"});

    await database!.prepare(
      "UPDATE support_organization_memberships SET status='suspended' WHERE organization_id=? AND principal_id='agent-1'",
    ).bind(organizationId).run();
    await expect(transferSupportTicket(d1, {
      ticketId:"ticket-1", organizationId, targetAgentPrincipalId:"agent-1",
      actorPrincipalId:"agent-2", canTransferAny:false,
    }, new Date(at))).rejects.toMatchObject({status:400,code:"transfer_target_not_agent"});
    expect(await database!.prepare("SELECT assigned_agent_principal_id FROM support_tickets WHERE ticket_id='ticket-1'").first())
      .toMatchObject({assigned_agent_principal_id:"agent-2"});
  });

});
