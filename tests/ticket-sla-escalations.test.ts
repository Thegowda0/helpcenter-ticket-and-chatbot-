import { afterEach, describe, expect, it } from "vitest";
import { applyMigrations } from "../src/db/migrations";
import { migrations } from "../src/db/registry";
import { SQLiteD1 } from "./sqlite-d1";
import { getSupportSlaEscalationPolicy, processSupportTicketSlaEscalations, updateSupportSlaEscalationPolicy } from "../src/support/ticket-sla-escalations";

describe("SLA escalation policy and worker",()=>{
 let database:SQLiteD1|undefined;
 afterEach(()=>database?.close());
 async function setup(){
  database=new SQLiteD1();const db=database as unknown as D1Database;await applyMigrations(db,migrations);
  const at="2026-12-01T00:00:00.000Z";
  await database.prepare("INSERT INTO support_principals (principal_id,principal_type,status,display_name,created_at,updated_at) VALUES ('customer-1','customer','active','Customer',?,?),('admin-1','admin','active','Admin',?,?)").bind(at,at,at,at).run();
  return db;
 }
 it("creates one due-soon supervisor notification and does not duplicate it",async()=>{
  const db=await setup(),at="2026-12-05T10:00:00.000Z";
  await database!.prepare("INSERT INTO support_tickets (ticket_id,ticket_number,customer_principal_id,subject,status,first_response_due_at,last_activity_at,created_at,updated_at) VALUES ('t1','HC-1','customer-1','Refund','active','2026-12-05T10:20:00.000Z',?,?,?)").bind(at,at,at).run();
  expect((await processSupportTicketSlaEscalations(db,new Date(at))).escalationsCreated).toBe(1);
  expect((await processSupportTicketSlaEscalations(db,new Date(at))).escalationsCreated).toBe(0);
  const rows=await database!.prepare("SELECT stage FROM support_ticket_sla_escalations").all<{stage:string}>();
  expect(rows.results.map(x=>x.stage)).toEqual(["due_soon"]);
  const outbox=await database!.prepare("SELECT event_type FROM support_outbox").all<{event_type:string}>();
  expect(outbox.results).toEqual([{event_type:"ticket.sla_escalated"}]);
 });
 it("records breach escalation once and honours disabled/breach-notification settings",async()=>{
  const db=await setup(),at="2026-12-05T10:00:00.000Z";
  await database!.prepare("INSERT INTO support_tickets (ticket_id,ticket_number,customer_principal_id,subject,status,first_response_due_at,last_activity_at,created_at,updated_at) VALUES ('t1','HC-1','customer-1','Refund','active','2026-12-05T09:00:00.000Z',?,?,?)").bind(at,at,at).run();
  await updateSupportSlaEscalationPolicy(db,{enabled:true,warningMinutes:30,notifyOnBreach:false,actorPrincipalId:"admin-1",now:new Date(at)});
  expect((await processSupportTicketSlaEscalations(db,new Date(at))).escalationsCreated).toBe(0);
  await updateSupportSlaEscalationPolicy(db,{enabled:false,warningMinutes:30,notifyOnBreach:true,actorPrincipalId:"admin-1",now:new Date(at)});
  expect((await processSupportTicketSlaEscalations(db,new Date(at))).disabled).toBe(true);
  await updateSupportSlaEscalationPolicy(db,{enabled:true,warningMinutes:30,notifyOnBreach:true,actorPrincipalId:"admin-1",now:new Date(at)});
  expect((await processSupportTicketSlaEscalations(db,new Date(at))).escalationsCreated).toBe(1);
  expect((await processSupportTicketSlaEscalations(db,new Date(at))).escalationsCreated).toBe(0);
  expect((await getSupportSlaEscalationPolicy(db)).version).toBe(4);
 });
 it("does not escalate paused, resolved or terminal tickets",async()=>{
  const db=await setup(),at="2026-12-05T10:00:00.000Z";
  await database!.prepare("INSERT INTO support_tickets (ticket_id,ticket_number,customer_principal_id,subject,status,first_response_due_at,first_response_at,sla_paused_at,last_activity_at,created_at,updated_at) VALUES ('paused','HC-1','customer-1','Paused','active','2026-12-05T09:00:00.000Z',NULL,'2026-12-05T09:30:00.000Z',?,?,?),('done','HC-2','customer-1','Done','closed','2026-12-05T09:00:00.000Z',NULL,NULL,?,?,?)").bind(at,at,at,at,at,at).run();
  expect((await processSupportTicketSlaEscalations(db,new Date(at))).escalationsCreated).toBe(0);
 });
});
