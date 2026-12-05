import { afterEach, describe, expect, it } from "vitest";
import { applyMigrations } from "../src/db/migrations";
import { migrations } from "../src/db/registry";
import { SQLiteD1 } from "./sqlite-d1";
import { detectSupportTicketSlaBreaches, listSupportTicketSlaBreaches, getSupportTicketSlaAnalytics } from "../src/support/ticket-sla";

describe("ticket SLA breach tracking", () => {
 let database: SQLiteD1 | undefined;
 afterEach(() => database?.close());
 it("records first response and resolution breaches once", async () => {
  database = new SQLiteD1();
  const db = database as unknown as D1Database;
  await applyMigrations(db, migrations);
  const at = "2026-12-01T00:00:00.000Z";
  await database.prepare("INSERT INTO support_principals (principal_id,principal_type,status,display_name,created_at,updated_at) VALUES ('customer-1','customer','active','Customer',?,?),('agent-1','agent','active','Agent One',?,?)").bind(at,at,at,at).run();
  await database.prepare("INSERT INTO support_tickets (ticket_id,ticket_number,customer_principal_id,subject,status,assigned_agent_principal_id,first_response_due_at,resolution_due_at,last_activity_at,created_at,updated_at) VALUES ('t1','HC-2026-000001','customer-1','Refund request','active','agent-1','2026-12-02T00:00:00.000Z','2026-12-03T00:00:00.000Z',?,?,?)").bind(at,at,at).run();
  expect((await detectSupportTicketSlaBreaches(db,new Date("2026-12-05T00:00:00.000Z"))).breachesRecorded).toBe(2);
  expect((await detectSupportTicketSlaBreaches(db,new Date("2026-12-06T00:00:00.000Z"))).breachesRecorded).toBe(0);
  const list = await listSupportTicketSlaBreaches(db,{});
  expect(list.items).toHaveLength(2);
  expect(list.summary.reduce((n,x)=>n+x.total,0)).toBe(2);
 });
 it("excludes tickets that have responded or are terminal", async () => {
  database = new SQLiteD1();
  const db = database as unknown as D1Database;
  await applyMigrations(db,migrations);
  const at = "2026-12-01T00:00:00.000Z";
  await database.prepare("INSERT INTO support_principals (principal_id,principal_type,status,display_name,created_at,updated_at) VALUES ('customer-1','customer','active','Customer',?,?)").bind(at,at).run();
  await database.prepare("INSERT INTO support_tickets (ticket_id,ticket_number,customer_principal_id,subject,status,first_response_due_at,resolution_due_at,first_response_at,resolved_at,last_activity_at,created_at,updated_at) VALUES ('t1','HC-1','customer-1','Responded','active','2026-12-02T00:00:00.000Z','2026-12-03T00:00:00.000Z',?,?,?, ?,? ),('t2','HC-2','customer-1','Closed','closed','2026-12-02T00:00:00.000Z','2026-12-03T00:00:00.000Z',NULL,NULL,?,?,?)").bind("2026-12-01T01:00:00.000Z","2026-12-01T02:00:00.000Z",at,at,at,at,at,at).run();
  expect((await detectSupportTicketSlaBreaches(db,new Date("2026-12-05T00:00:00.000Z"))).breachesRecorded).toBe(0);
 });
 it("does not record resolution breaches while a ticket is paused for the customer",async()=>{
  database=new SQLiteD1();const db=database as unknown as D1Database;await applyMigrations(db,migrations);
  const at="2026-12-01T00:00:00.000Z";
  await database.prepare("INSERT INTO support_principals (principal_id,principal_type,status,display_name,created_at,updated_at) VALUES ('customer-1','customer','active','Customer',?,?)").bind(at,at).run();
  await database.prepare("INSERT INTO support_tickets (ticket_id,ticket_number,customer_principal_id,subject,status,priority,first_response_at,resolution_due_at,sla_paused_at,last_activity_at,created_at,updated_at) VALUES ('paused','HC-PAUSED','customer-1','Waiting for customer','waiting_customer','normal',?,'2026-12-02T00:00:00.000Z','2026-12-02T01:00:00.000Z',?,?,?)").bind(at,at,at,at).run();
  expect((await detectSupportTicketSlaBreaches(db,new Date("2026-12-05T00:00:00.000Z"))).breachesRecorded).toBe(0);
 });

 it("reports SLA breach analytics by date and priority with a bounded window",async()=>{
  database=new SQLiteD1();const db=database as unknown as D1Database;await applyMigrations(db,migrations);
  const at="2026-12-01T00:00:00.000Z";
  await database.prepare("INSERT INTO support_principals (principal_id,principal_type,status,display_name,created_at,updated_at) VALUES ('customer-1','customer','active','Customer',?,?)").bind(at,at).run();
  await database.prepare("INSERT INTO support_tickets (ticket_id,ticket_number,customer_principal_id,subject,status,priority,last_activity_at,created_at,updated_at) VALUES ('t1','HC-AN-1','customer-1','Analytics ticket','active','urgent',?,?,?)").bind(at,at,at).run();
  await database.prepare("INSERT INTO support_ticket_sla_breaches (breach_id,ticket_id,metric,due_at,breached_at,created_at) VALUES ('b1','t1','first_response',?,?,?),('b2','t1','resolution',?,?,?)").bind(at,at,at,at,at,at).run();
  const result=await getSupportTicketSlaAnalytics(db,{days:7,now:new Date("2026-12-05T00:00:00.000Z")});
  expect(result.totals.totalBreaches).toBe(2);expect(result.totals.affectedTickets).toBe(1);
  expect(result.byPriority[0].priority).toBe("urgent");expect(result.daily).toHaveLength(1);
  await expect(getSupportTicketSlaAnalytics(db,{days:14})).rejects.toMatchObject({code:"invalid_sla_analytics_window"});
 });

});
