import { afterEach, describe, expect, it } from "vitest";
import { applyMigrations } from "../src/db/migrations";
import { migrations } from "../src/db/registry";
import { closeSupportTicket } from "../src/support/ticket-lifecycle";
import { reopenSupportTicket } from "../src/support/ticket-reopen";
import { appendSupportMessage } from "../src/support/messages";
import { markSupportConversationRead } from "../src/support/operations";
import { SQLiteD1 } from "./sqlite-d1";

describe("support ticket reopening", () => {
  let database: SQLiteD1 | undefined;
  afterEach(() => database?.close());

  async function seedClosed() {
    database = new SQLiteD1();
    const d1 = database as unknown as D1Database;
    await applyMigrations(d1, migrations);
    const at = "2026-12-05T12:00:00.000Z";
    await database.prepare("INSERT INTO support_principals (principal_id,principal_type,status,display_name,created_at,updated_at) VALUES ('customer-1','customer','active','Customer',?,?),('agent-1','agent','active','Agent',?,?),('agent-former','agent','active','Former Agent',?,?)").bind(at,at,at,at,at,at).run();
    await database.prepare("INSERT INTO support_conversations (conversation_id,principal_id,conversation_type,status,title,created_at,updated_at) VALUES ('conv-1','customer-1','human','active','Ticket conversation',?,?)").bind(at,at).run();
    await database.prepare("INSERT INTO support_conversation_participants (conversation_id,principal_id,participant_role,joined_at) VALUES ('conv-1','customer-1','customer',?),('conv-1','agent-1','agent',?),('conv-1','agent-former','agent',?)").bind(at,at,at).run();
    await database.prepare("INSERT INTO support_tickets (ticket_id,ticket_number,customer_principal_id,human_conversation_id,subject,status,assigned_agent_principal_id,last_activity_at,created_at,updated_at) VALUES ('ticket-1','HC-2026-000001','customer-1','conv-1','Order issue','active','agent-1',?,?,?)").bind(at,at,at).run();
    await closeSupportTicket(d1,{ticketId:"ticket-1",actorPrincipalId:"agent-1",canCloseAny:false},new Date(at));
    return { d1, at };
  }

  async function seedTenantClosed() {
    database = new SQLiteD1();
    const d1 = database as unknown as D1Database;
    await applyMigrations(d1, migrations);
    const at = "2026-12-05T12:00:00.000Z";
    const organizationId = "00000000-0000-4000-8000-000000000004";
    await database.prepare("INSERT INTO support_principals (principal_id,principal_type,status,display_name,created_at,updated_at) VALUES ('customer-1','customer','active','Customer',?,?),('agent-1','agent','active','Agent',?,?),('agent-former','agent','active','Former Agent',?,?)").bind(at,at,at,at,at,at).run();
    await database.prepare("INSERT INTO support_organizations (organization_id,slug,name,created_by_principal_id,created_at,updated_at) VALUES (?,'reopen-tenant','Reopen Tenant','agent-1',?,?)").bind(organizationId,at,at).run();
    await database.prepare("INSERT INTO support_conversations (conversation_id,principal_id,conversation_type,status,title,organization_id,created_at,updated_at) VALUES ('conv-1','customer-1','human','active','Ticket conversation',?,?,?)").bind(organizationId,at,at).run();
    await database.prepare("INSERT INTO support_conversation_participants (conversation_id,principal_id,participant_role,joined_at) VALUES ('conv-1','customer-1','customer',?),('conv-1','agent-1','agent',?),('conv-1','agent-former','agent',?)").bind(at,at,at).run();
    await database.prepare("INSERT INTO support_tickets (ticket_id,ticket_number,customer_principal_id,human_conversation_id,subject,status,assigned_agent_principal_id,organization_id,last_activity_at,created_at,updated_at) VALUES ('ticket-1','HC-2026-000001','customer-1','conv-1','Order issue','active','agent-1',?,?,?,?)").bind(organizationId,at,at,at).run();
    await closeSupportTicket(d1,{ticketId:"ticket-1",organizationId,actorPrincipalId:"agent-1",canCloseAny:false},new Date(at));
    return { d1, at, organizationId };
  }
  it("reopens ticket and conversation, restores participants, and emits audit/outbox", async () => {
    const {d1,at}=await seedClosed();
    const reopenedAt="2026-12-05T12:05:00.000Z";
    const result=await reopenSupportTicket(d1,{ticketId:"ticket-1",actorPrincipalId:"agent-1",canReopenAny:false},new Date(reopenedAt));
    expect(result).toEqual({ticketId:"ticket-1",status:"active",reopenedAt});
    expect(await database!.prepare("SELECT status,closed_at,closed_by_principal_id FROM support_tickets WHERE ticket_id='ticket-1'").first()).toMatchObject({status:"active",closed_at:null,closed_by_principal_id:null});
    expect(await database!.prepare("SELECT status FROM support_conversations WHERE conversation_id='conv-1'").first()).toMatchObject({status:"active"});
    expect(Number((await database!.prepare("SELECT COUNT(*) AS total FROM support_conversation_participants WHERE conversation_id='conv-1' AND left_at IS NULL").first<{total:number}>())?.total)).toBe(2);
    expect(await database!.prepare("SELECT left_at AS leftAt FROM support_conversation_participants WHERE conversation_id='conv-1' AND principal_id='agent-former'").first()).toMatchObject({leftAt:at});
    await expect(markSupportConversationRead(d1,"conv-1","agent-former",0,reopenedAt)).rejects.toMatchObject({status:403,code:"conversation_access_denied"});
    expect(Number((await database!.prepare("SELECT COUNT(*) AS total FROM support_audit_events WHERE target_id='ticket-1' AND action='ticket.reopened'").first<{total:number}>())?.total)).toBe(1);
    const outbox = await database!.prepare("SELECT event_type,payload_json FROM support_outbox WHERE event_key=?").bind("ticket.reopened:ticket-1:"+reopenedAt).first<{event_type:string;payload_json:string}>();
    expect(outbox?.event_type).toBe("ticket.reopened");
    expect(JSON.parse(outbox!.payload_json)).toMatchObject({ticket_id:"ticket-1",assigned_agent_principal_id:"agent-1",reopened_by_principal_id:"agent-1"});
    const reply = await appendSupportMessage(d1, {
      conversationId:"conv-1", ticketId:"ticket-1", senderPrincipalId:"customer-1",
      senderType:"customer", content:"Following up after reopening", clientMessageId:"reopened-reply-001",
    });
    expect(reply.duplicate).toBe(false);
    expect(reply.ticketId).toBe("ticket-1");
        expect(at).toBeTruthy();
  });

  it("does not allow an unrelated agent to reopen a closed ticket", async () => {
    const {d1}=await seedClosed();
    await expect(reopenSupportTicket(d1,{ticketId:"ticket-1",actorPrincipalId:"agent-2",canReopenAny:false})).rejects.toMatchObject({status:409,code:"ticket_not_reopenable"});
    expect((await database!.prepare("SELECT status FROM support_tickets WHERE ticket_id='ticket-1'").first<{status:string}>())?.status).toBe("closed");
  });

  it("requires an exact organization scope before reopening a tenant-owned ticket", async () => {
    const { d1, at, organizationId } = await seedTenantClosed();

    await expect(reopenSupportTicket(d1, {
      ticketId:"ticket-1", actorPrincipalId:"agent-1", canReopenAny:false,
    }, new Date("2026-12-05T12:05:00.000Z"))).rejects.toMatchObject({status:409,code:"ticket_not_reopenable"});
    expect(await database!.prepare("SELECT status FROM support_tickets WHERE ticket_id='ticket-1'").first())
      .toMatchObject({status:"closed"});

    await expect(reopenSupportTicket(d1, {
      ticketId:"ticket-1", organizationId, actorPrincipalId:"agent-1", canReopenAny:false,
    }, new Date("2026-12-05T12:06:00.000Z"))).resolves.toMatchObject({status:"active"});
  });

});
