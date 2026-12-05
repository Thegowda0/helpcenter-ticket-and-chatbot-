import { afterEach, describe, expect, it } from "vitest";
import { applyMigrations } from "../src/db/migrations";
import { migrations } from "../src/db/registry";
import { closeSupportTicket } from "../src/support/ticket-lifecycle";
import { archiveSupportTicket } from "../src/support/ticket-archive";
import { reopenSupportTicket } from "../src/support/ticket-reopen";
import { appendSupportMessage } from "../src/support/messages";
import { SQLiteD1 } from "./sqlite-d1";

describe("support ticket archiving", () => {
  let database: SQLiteD1 | undefined;
  afterEach(() => database?.close());

  async function seedClosed() {
    database = new SQLiteD1();
    const d1 = database as unknown as D1Database;
    await applyMigrations(d1, migrations);
    const at = "2026-12-05T12:00:00.000Z";
    await database.prepare("INSERT INTO support_principals (principal_id,principal_type,status,display_name,created_at,updated_at) VALUES ('customer-1','customer','active','Customer',?,?),('agent-1','agent','active','Agent',?,?),('supervisor-1','agent','active','Supervisor',?,?)").bind(at,at,at,at,at,at).run();
    await database.prepare("INSERT INTO support_conversations (conversation_id,principal_id,conversation_type,status,title,created_at,updated_at) VALUES ('conv-1','customer-1','human','active','Ticket conversation',?,?)").bind(at,at).run();
    await database.prepare("INSERT INTO support_conversation_participants (conversation_id,principal_id,participant_role,joined_at) VALUES ('conv-1','customer-1','customer',?),('conv-1','agent-1','agent',?)").bind(at,at).run();
    await database.prepare("INSERT INTO support_tickets (ticket_id,ticket_number,customer_principal_id,human_conversation_id,subject,status,assigned_agent_principal_id,last_activity_at,created_at,updated_at) VALUES ('ticket-1','HC-2026-000001','customer-1','conv-1','Order issue','active','agent-1',?,?,?)").bind(at,at,at).run();
    await closeSupportTicket(d1,{ticketId:"ticket-1",actorPrincipalId:"agent-1",canCloseAny:false},new Date(at));
    return {d1,at};
  }

  it("archives only closed tickets and preserves transcript and closure metadata", async () => {
    const {d1}=await seedClosed();
    const archivedAt="2026-12-05T12:10:00.000Z";
    const result=await archiveSupportTicket(d1,{ticketId:"ticket-1",actorPrincipalId:"supervisor-1"},new Date(archivedAt));
    expect(result).toEqual({ticketId:"ticket-1",status:"archived",archivedAt});
    expect(await database!.prepare("SELECT status,closed_at,closed_by_principal_id FROM support_tickets WHERE ticket_id='ticket-1'").first()).toMatchObject({status:"archived",closed_by_principal_id:"agent-1"});
    expect(await database!.prepare("SELECT status FROM support_conversations WHERE conversation_id='conv-1'").first()).toMatchObject({status:"closed"});
    expect(Number((await database!.prepare("SELECT COUNT(*) AS total FROM support_audit_events WHERE target_id='ticket-1' AND action='ticket.archived'").first<{total:number}>())?.total)).toBe(1);
    const event=await database!.prepare("SELECT event_type,payload_json FROM support_outbox WHERE event_key=?").bind("ticket.archived:ticket-1:"+archivedAt).first<{event_type:string;payload_json:string}>();
    expect(event?.event_type).toBe("ticket.archived");
    expect(JSON.parse(event!.payload_json)).toMatchObject({ticket_id:"ticket-1",assigned_agent_principal_id:"agent-1",archived_by_principal_id:"supervisor-1"});
    expect(Number((await database!.prepare("SELECT COUNT(*) AS total FROM support_conversation_participants WHERE conversation_id='conv-1' AND left_at IS NOT NULL").first<{total:number}>())?.total)).toBe(2);
  });

  it("rejects archiving active tickets and prevents archived tickets from reopening or accepting replies", async () => {
    const {d1}=await seedClosed();
    await archiveSupportTicket(d1,{ticketId:"ticket-1",actorPrincipalId:"supervisor-1"});
    await expect(archiveSupportTicket(d1,{ticketId:"ticket-1",actorPrincipalId:"supervisor-1"})).rejects.toMatchObject({status:409,code:"ticket_not_archivable"});
    await expect(reopenSupportTicket(d1,{ticketId:"ticket-1",actorPrincipalId:"supervisor-1",canReopenAny:true})).rejects.toMatchObject({status:409,code:"ticket_not_reopenable"});
    await expect(appendSupportMessage(d1,{conversationId:"conv-1",ticketId:"ticket-1",senderPrincipalId:"customer-1",senderType:"customer",content:"Reply after archive",clientMessageId:"archived-reply-001"})).rejects.toMatchObject({status:409,code:"conversation_not_writable"});
    expect((await database!.prepare("SELECT status FROM support_tickets WHERE ticket_id='ticket-1'").first<{status:string}>())?.status).toBe("archived");
  });
});
