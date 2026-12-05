import { afterEach, describe, expect, it } from "vitest";
import { applyMigrations } from "../src/db/migrations";
import { migrations } from "../src/db/registry";
import { SQLiteD1 } from "./sqlite-d1";
import { createTicketQualityReview, updateTicketQualityReview, listTicketQualityReviews } from "../src/support/ticket-quality";

describe("ticket quality reviews",()=>{
 let database:SQLiteD1|undefined;afterEach(()=>database?.close());
 async function seed(){
  database=new SQLiteD1();const db=database as unknown as D1Database;await applyMigrations(db,migrations);
  const at="2026-12-01T00:00:00.000Z";
  await database.prepare("INSERT INTO support_principals (principal_id,principal_type,status,display_name,created_at,updated_at) VALUES ('customer-1','customer','active','Customer',?,?),('admin-1','admin','active','Admin User',?,?),('supervisor-1','agent','active','Supervisor',?,?)").bind(at,at,at,at,at,at).run();
  await database.prepare("INSERT INTO principal_roles (assignment_id,principal_id,role,granted_by_principal_id,granted_at) VALUES ('role-1','admin-1','admin','admin-1',?),('role-2','supervisor-1','supervisor','admin-1',?)").bind(at,at).run();
  await database.prepare("INSERT INTO support_tickets (ticket_id,ticket_number,customer_principal_id,subject,status,last_activity_at,created_at,updated_at) VALUES ('ticket-1','HC-2026-000001','customer-1','Refund dispute','closed',?,?,?)").bind(at,at,at).run();
  return {db,at};
 }
 it("creates, assigns, completes and audits a review",async()=>{
  const {db}=await seed();const created=await createTicketQualityReview(db,{ticketId:"ticket-1",reviewerPrincipalId:"supervisor-1",actorPrincipalId:"admin-1",now:new Date("2026-12-02T00:00:00.000Z")});
  const updated=await updateTicketQualityReview(db,{reviewId:created.reviewId,actorPrincipalId:"admin-1",status:"completed",score:4,outcome:"coaching",notes:"Please improve the clarity of the resolution.",now:new Date("2026-12-03T00:00:00.000Z")});
  expect(updated?.status).toBe("completed");expect(updated?.score).toBe(4);
  const list=await listTicketQualityReviews(db,{status:"completed"});expect(list.items).toHaveLength(1);
  const audit=await database!.prepare("SELECT action FROM support_audit_events WHERE target_type='ticket_quality_review'").all<{action:string}>();
  expect(audit.results.map(x=>x.action)).toEqual(["ticket.quality_review.created","ticket.quality_review.updated"]);
 });
 it("rejects active tickets, duplicate reviews and invalid completion data",async()=>{
  const {db}=await seed();
  await database!.prepare("UPDATE support_tickets SET status='active' WHERE ticket_id='ticket-1'").run();
  await expect(createTicketQualityReview(db,{ticketId:"ticket-1",actorPrincipalId:"admin-1"})).rejects.toMatchObject({status:409});
  await database!.prepare("UPDATE support_tickets SET status='closed' WHERE ticket_id='ticket-1'").run();
  const review=await createTicketQualityReview(db,{ticketId:"ticket-1",actorPrincipalId:"admin-1"});
  await expect(createTicketQualityReview(db,{ticketId:"ticket-1",actorPrincipalId:"admin-1"})).rejects.toMatchObject({status:409});
  await expect(updateTicketQualityReview(db,{reviewId:review.reviewId,actorPrincipalId:"admin-1",status:"completed"})).rejects.toMatchObject({status:400});
 });
});
