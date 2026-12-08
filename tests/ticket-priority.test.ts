import { afterEach, describe, expect, it } from "vitest";
import { applyMigrations } from "../src/db/migrations";
import { migrations } from "../src/db/registry";
import { updateSupportTicketPriority } from "../src/support/ticket-priority";
import { SQLiteD1 } from "./sqlite-d1";

describe("ticket priority changes",()=>{
 let database:SQLiteD1|undefined;
 afterEach(()=>database?.close());
 async function setup(status="active",assigned="agent-1"){
  database=new SQLiteD1();const db=database as unknown as D1Database;
  await applyMigrations(db,migrations);
  const at="2026-12-07T00:00:00.000Z";
  await database.prepare(`INSERT INTO support_principals(principal_id,principal_type,status,created_at,updated_at)
    VALUES ('agent-1','agent','active',?,?),('agent-2','agent','active',?,?),('supervisor-1','admin','active',?,?)`)
    .bind(at,at,at,at,at,at).run();
  await database.prepare(`INSERT INTO support_tickets
    (ticket_id,ticket_number,assigned_agent_principal_id,subject,status,priority,last_activity_at,created_at,updated_at)
    VALUES ('ticket-1','HC-2026-000001',?,'Order issue',?,'normal',?,?,?)`)
    .bind(assigned,status,at,at,at).run();
  return {db,at};
 }
 it("allows the assigned agent to change an active ticket priority and writes audit/outbox",async()=>{
  const {db,at}=await setup();
  const result=await updateSupportTicketPriority(db,{ticketId:"ticket-1",priority:"urgent",actorPrincipalId:"agent-1",canUpdateAny:false},new Date(at));
  expect(result).toMatchObject({previousPriority:"normal",priority:"urgent",unchanged:false});
  const ticket=await database!.prepare("SELECT priority FROM support_tickets WHERE ticket_id='ticket-1'").first<{priority:string}>();
  expect(ticket?.priority).toBe("urgent");
  const audit=await database!.prepare("SELECT action FROM support_audit_events WHERE target_id='ticket-1'").first<{action:string}>();
  const event=await database!.prepare("SELECT event_type FROM support_outbox WHERE aggregate_id='ticket-1'").first<{event_type:string}>();
  expect(audit?.action).toBe("ticket.priority_changed");
  expect(event?.event_type).toBe("ticket.priority_changed");
 });
 it("blocks a non-assigned agent and terminal ticket changes",async()=>{
  const {db}=await setup();
  await expect(updateSupportTicketPriority(db,{ticketId:"ticket-1",priority:"high",actorPrincipalId:"agent-2",canUpdateAny:false}))
   .rejects.toMatchObject({status:403,code:"ticket_assignment_required"});
  await database!.prepare("UPDATE support_tickets SET status='closed' WHERE ticket_id='ticket-1'").run();
  await expect(updateSupportTicketPriority(db,{ticketId:"ticket-1",priority:"high",actorPrincipalId:"agent-1",canUpdateAny:false}))
   .rejects.toMatchObject({status:409,code:"ticket_priority_locked"});
 });
 it("allows an elevated user to change any active ticket",async()=>{
  const {db}=await setup("active","agent-1");
  const result=await updateSupportTicketPriority(db,{ticketId:"ticket-1",priority:"low",actorPrincipalId:"supervisor-1",canUpdateAny:true});
  expect(result.priority).toBe("low");
 });
 it("scopes tenant priority changes to the exact organization and leaves legacy scope isolated",async()=>{
  const {db,at}=await setup();
  const organizationId="00000000-0000-4000-8000-000000000011";
  const otherOrganizationId="00000000-0000-4000-8000-000000000012";
  await database!.prepare("INSERT INTO support_organizations (organization_id,slug,name,created_by_principal_id,created_at,updated_at) VALUES (?,'priority-tenant','Priority Tenant','supervisor-1',?,?)").bind(organizationId,at,at).run();
  await database!.prepare("INSERT INTO support_organizations (organization_id,slug,name,created_by_principal_id,created_at,updated_at) VALUES (?,'priority-other','Priority Other','supervisor-1',?,?)").bind(otherOrganizationId,at,at).run();
  await database!.prepare("UPDATE support_tickets SET organization_id=? WHERE ticket_id='ticket-1'").bind(organizationId).run();
  await expect(updateSupportTicketPriority(db,{ticketId:"ticket-1",organizationId,priority:"urgent",actorPrincipalId:"agent-1",canUpdateAny:false},new Date(at)))
   .resolves.toMatchObject({priority:"urgent"});
  const tenantEvent=await database!.prepare("SELECT payload_json FROM support_outbox WHERE aggregate_id='ticket-1' AND event_type='ticket.priority_changed' ORDER BY created_at DESC LIMIT 1").first<{payload_json:string}>();
  expect(JSON.parse(tenantEvent!.payload_json)).toMatchObject({organization_id:organizationId});
  await expect(updateSupportTicketPriority(db,{ticketId:"ticket-1",organizationId:otherOrganizationId,priority:"low",actorPrincipalId:"supervisor-1",canUpdateAny:true}))
   .rejects.toMatchObject({status:404,code:"ticket_not_found"});
  await expect(updateSupportTicketPriority(db,{ticketId:"ticket-1",priority:"low",actorPrincipalId:"supervisor-1",canUpdateAny:true}))
   .rejects.toMatchObject({status:404,code:"ticket_not_found"});
 });

});
