import { afterEach, describe, expect, it } from "vitest";
import { applyMigrations } from "../src/db/migrations";
import { migrations } from "../src/db/registry";
import { closeSupportTicket } from "../src/support/ticket-lifecycle";
import { appendSupportMessage } from "../src/support/messages";
import { assignSupportTicket } from "../src/support/operations";
import { HttpError } from "../src/http/errors";
import { SQLiteD1 } from "./sqlite-d1";

describe("support ticket lifecycle", () => {
  let database: SQLiteD1 | undefined;
  afterEach(() => database?.close());

  async function seed() {
    database = new SQLiteD1();
    const d1 = database as unknown as D1Database;
    await applyMigrations(d1, migrations);
    const at = "2026-12-05T12:00:00.000Z";
    await database.prepare("INSERT INTO support_principals (principal_id,principal_type,status,display_name,created_at,updated_at) VALUES ('customer-1','customer','active','Customer',?,?),('agent-1','agent','active','Agent',?,?)").bind(at,at,at,at).run();
    await database.prepare("INSERT INTO support_conversations (conversation_id,principal_id,conversation_type,status,title,created_at,updated_at) VALUES ('conv-1','customer-1','human','active','Ticket conversation',?,?)").bind(at,at).run();
    await database.prepare("INSERT INTO support_conversation_participants (conversation_id,principal_id,participant_role,joined_at) VALUES ('conv-1','customer-1','customer',?),('conv-1','agent-1','agent',?)").bind(at,at).run();
    await database.prepare("INSERT INTO support_tickets (ticket_id,ticket_number,customer_principal_id,human_conversation_id,subject,status,assigned_agent_principal_id,last_activity_at,created_at,updated_at) VALUES ('ticket-1','HC-2026-000001','customer-1','conv-1','Order issue','active','agent-1',?,?,?)").bind(at,at,at).run();
    return { d1, at };
  }

  async function seedTenant() {
    database = new SQLiteD1();
    const d1 = database as unknown as D1Database;
    await applyMigrations(d1, migrations);
    const at = "2026-12-05T12:00:00.000Z";
    const organizationId = "00000000-0000-4000-8000-000000000003";
    await database.prepare("INSERT INTO support_principals (principal_id,principal_type,status,display_name,created_at,updated_at) VALUES ('customer-1','customer','active','Customer',?,?),('agent-1','agent','active','Agent',?,?)").bind(at,at,at,at).run();
    await database.prepare("INSERT INTO support_organizations (organization_id,slug,name,created_by_principal_id,created_at,updated_at) VALUES (?,'lifecycle-tenant','Lifecycle Tenant','agent-1',?,?)").bind(organizationId,at,at).run();
    await database.prepare("INSERT INTO support_conversations (conversation_id,principal_id,conversation_type,status,title,organization_id,created_at,updated_at) VALUES ('conv-1','customer-1','human','active','Ticket conversation',?,?,?)").bind(organizationId,at,at).run();
    await database.prepare("INSERT INTO support_conversation_participants (conversation_id,principal_id,participant_role,joined_at) VALUES ('conv-1','customer-1','customer',?),('conv-1','agent-1','agent',?)").bind(at,at).run();
    await database.prepare("INSERT INTO support_tickets (ticket_id,ticket_number,customer_principal_id,human_conversation_id,subject,status,assigned_agent_principal_id,organization_id,last_activity_at,created_at,updated_at) VALUES ('ticket-1','HC-2026-000001','customer-1','conv-1','Order issue','active','agent-1',?,?,?,?)").bind(organizationId,at,at,at).run();
    return { d1, at, organizationId };
  }
  it("closes the ticket and human conversation atomically with audit and outbox events", async () => {
    const { d1, at } = await seed();
    const result = await closeSupportTicket(d1, { ticketId: "ticket-1", actorPrincipalId: "agent-1", canCloseAny: false }, new Date(at));
    expect(result).toEqual({ ticketId: "ticket-1", status: "closed", closedAt: at });
    expect((await database!.prepare("SELECT status,closed_by_principal_id FROM support_tickets WHERE ticket_id='ticket-1'").first())).toMatchObject({status:"closed",closed_by_principal_id:"agent-1"});
    expect((await database!.prepare("SELECT status FROM support_conversations WHERE conversation_id='conv-1'").first())).toMatchObject({status:"closed"});
    expect(Number((await database!.prepare("SELECT COUNT(*) AS total FROM support_conversation_participants WHERE conversation_id='conv-1' AND left_at IS NOT NULL").first<{total:number}>())?.total)).toBe(2);
    expect(Number((await database!.prepare("SELECT COUNT(*) AS total FROM support_audit_events WHERE target_id='ticket-1' AND action='ticket.closed'").first<{total:number}>())?.total)).toBe(1);
    const event=await database!.prepare("SELECT event_type,payload_json FROM support_outbox WHERE event_key LIKE 'ticket.closed:ticket-1:%'").first<{event_type:string;payload_json:string}>();
    expect(event?.event_type).toBe("ticket.closed");
    expect(JSON.parse(event!.payload_json)).toMatchObject({ticket_id:"ticket-1",closed_by_principal_id:"agent-1",assigned_agent_principal_id:"agent-1"});
  });

  it("rejects closing another agent's ticket without changing it", async () => {
    const { d1, at } = await seed();
    await expect(closeSupportTicket(d1, { ticketId:"ticket-1", actorPrincipalId:"agent-2", canCloseAny:false }, new Date(at))).rejects.toMatchObject({status:409,code:"ticket_not_closable"});
    expect((await database!.prepare("SELECT status FROM support_tickets WHERE ticket_id='ticket-1'").first<{status:string}>())?.status).toBe("active");
    expect(Number((await database!.prepare("SELECT COUNT(*) AS total FROM support_outbox WHERE event_type='ticket.closed'").first<{total:number}>())?.total)).toBe(0);
  });
  it("rejects replies and reassignment after a ticket is closed", async () => {
    const { d1, at } = await seed();
    await closeSupportTicket(d1, { ticketId:"ticket-1", actorPrincipalId:"agent-1", canCloseAny:false }, new Date(at));
    await expect(appendSupportMessage(d1, {
      conversationId:"conv-1", ticketId:"ticket-1", senderPrincipalId:"customer-1",
      senderType:"customer", content:"A late reply", clientMessageId:"closed-reply-001",
    })).rejects.toMatchObject({status:409,code:"conversation_not_writable"});
    await expect(assignSupportTicket(d1, {
      ticketId:"ticket-1", agentPrincipalId:"agent-1", actorPrincipalId:"agent-1", assignmentType:"manual",
    })).rejects.toMatchObject({status:409,code:"ticket_not_assignable"});
    expect(Number((await database!.prepare("SELECT COUNT(*) AS total FROM support_messages WHERE conversation_id='conv-1'").first<{total:number}>())?.total)).toBe(0);
  });


  it("requires an exact organization scope before closing a tenant-owned ticket", async () => {
    const { d1, at, organizationId } = await seedTenant();

    await expect(closeSupportTicket(d1, {
      ticketId:"ticket-1", actorPrincipalId:"agent-1", canCloseAny:false,
    }, new Date(at))).rejects.toMatchObject({status:409,code:"ticket_not_closable"});
    expect(await database!.prepare("SELECT status FROM support_tickets WHERE ticket_id='ticket-1'").first())
      .toMatchObject({status:"active"});

    await expect(closeSupportTicket(d1, {
      ticketId:"ticket-1", organizationId, actorPrincipalId:"agent-1", canCloseAny:false,
    }, new Date(at))).resolves.toMatchObject({status:"closed"});
  });

});
