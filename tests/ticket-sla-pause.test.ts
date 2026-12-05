import { afterEach, describe, expect, it } from "vitest";
import { applyMigrations } from "../src/db/migrations";
import { migrations } from "../src/db/registry";
import { SQLiteD1 } from "./sqlite-d1";
import { setSupportTicketSlaPause } from "../src/support/ticket-sla-pause";
import { detectSupportTicketSlaBreaches } from "../src/support/ticket-sla";

describe("ticket resolution SLA pause and resume",()=>{
 let database:SQLiteD1|undefined;afterEach(()=>database?.close());
 async function setup(){
  database=new SQLiteD1();const db=database as unknown as D1Database;await applyMigrations(db,migrations);
  const at="2026-12-05T10:00:00.000Z";
  await database.prepare("INSERT INTO support_principals (principal_id,principal_type,status,created_at,updated_at) VALUES ('admin-1','admin','active',?,?)").bind(at,at).run();
  await database.prepare("INSERT INTO support_tickets (ticket_id,ticket_number,subject,status,priority,first_response_at,resolution_due_at,last_activity_at,created_at,updated_at) VALUES ('ticket-1','HC-1','Order issue','active','normal',?,'2026-12-05T12:00:00.000Z',?,?,?)").bind(at,at,at,at).run();
  return db;
 }
 it("pauses only eligible active tickets and extends resolution due by exact pause duration",async()=>{
  const db=await setup();
  const paused=await setSupportTicketSlaPause(db,{ticketId:"ticket-1",actorPrincipalId:"admin-1",paused:true,now:new Date("2026-12-05T11:00:00.000Z")});
  expect(paused).toMatchObject({status:"waiting_customer",pausedAt:"2026-12-05T11:00:00.000Z",resolutionDueAt:"2026-12-05T12:00:00.000Z"});
  expect((await detectSupportTicketSlaBreaches(db,new Date("2026-12-05T13:00:00.000Z"))).breachesRecorded).toBe(0);
  const resumed=await setSupportTicketSlaPause(db,{ticketId:"ticket-1",actorPrincipalId:"admin-1",paused:false,now:new Date("2026-12-05T13:00:00.000Z")});
  expect(resumed).toMatchObject({status:"active",pausedAt:null,pausedTotalSeconds:7200,resolutionDueAt:"2026-12-05T14:00:00.000Z"});
  const events=await database!.prepare("SELECT action FROM support_audit_events WHERE target_id='ticket-1' ORDER BY created_at").all<{action:string}>();
  expect(events.results.map(x=>x.action)).toEqual(["ticket.sla_paused","ticket.sla_resumed"]);
 });
 it("is idempotent when the requested state is already set",async()=>{
  const db=await setup();
  const at=new Date("2026-12-05T11:00:00.000Z");
  await setSupportTicketSlaPause(db,{ticketId:"ticket-1",actorPrincipalId:"admin-1",paused:true,now:at});
  const repeated=await setSupportTicketSlaPause(db,{ticketId:"ticket-1",actorPrincipalId:"admin-1",paused:true,now:new Date("2026-12-05T11:05:00.000Z")});
  expect(repeated.pausedAt).toBe(at.toISOString());
  const resumed=await setSupportTicketSlaPause(db,{ticketId:"ticket-1",actorPrincipalId:"admin-1",paused:false,now:new Date("2026-12-05T12:00:00.000Z")});
  expect(resumed.pausedTotalSeconds).toBe(3600);
 });
 it("does not allow pausing before the first agent response",async()=>{
  const db=await setup();
  await database!.prepare("UPDATE support_tickets SET first_response_at=NULL WHERE ticket_id='ticket-1'").run();
  await expect(setSupportTicketSlaPause(db,{ticketId:"ticket-1",actorPrincipalId:"admin-1",paused:true}))
   .rejects.toMatchObject({code:"ticket_not_ready_for_customer_wait"});
 });
});
