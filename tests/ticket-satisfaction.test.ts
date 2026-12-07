import { afterEach, describe, expect, it } from "vitest";
import { applyMigrations } from "../src/db/migrations";
import { migrations } from "../src/db/registry";
import { listTicketSatisfaction, submitTicketSatisfaction } from "../src/support/ticket-satisfaction";
import { SQLiteD1 } from "./sqlite-d1";

describe("ticket satisfaction", () => {
  let database: SQLiteD1 | undefined;
  afterEach(() => database?.close());

  async function setup(status = "closed") {
    database = new SQLiteD1();
    const db = database as unknown as D1Database;
    await applyMigrations(db, migrations);
    const at = "2026-12-07T00:00:00.000Z";
    await database.prepare(`INSERT INTO support_principals
      (principal_id,principal_type,status,created_at,updated_at)
      VALUES ('customer-1','customer','active',?,?),('customer-2','customer','active',?,?)`)
      .bind(at,at,at,at).run();
    await database.prepare(`INSERT INTO support_tickets
      (ticket_id,ticket_number,customer_principal_id,subject,status,last_activity_at,created_at,updated_at)
      VALUES ('ticket-1','HC-2026-000001','customer-1','Order issue',?,?,?,?)`)
      .bind(status,at,at,at).run();
    return { db, at };
  }

  it("accepts a score for the customer's own closed ticket and reports aggregates", async () => {
    const { db, at } = await setup();
    const saved = await submitTicketSatisfaction(db, {
      ticketId:"ticket-1",customerPrincipalId:"customer-1",actorPrincipalId:"customer-1",rating:5,comment:"Resolved quickly",
      now:new Date(at),
    });
    expect(saved).toMatchObject({ticketId:"ticket-1",rating:5,comment:"Resolved quickly"});
    const report = await listTicketSatisfaction(db);
    expect(report.summary).toMatchObject({total:1,averageRating:5});
    expect(report.summary.distribution[4]).toEqual({rating:5,count:1});
  });

  it("updates an existing response instead of creating duplicate survey rows", async () => {
    const { db, at } = await setup();
    const input = {ticketId:"ticket-1",customerPrincipalId:"customer-1",actorPrincipalId:"customer-1",rating:2,now:new Date(at)};
    await submitTicketSatisfaction(db,input);
    const updated = await submitTicketSatisfaction(db,{...input,rating:4,comment:"Follow-up correction",now:new Date("2026-12-07T00:05:00.000Z")});
    expect(updated.rating).toBe(4);
    const report = await listTicketSatisfaction(db);
    expect(report.summary.total).toBe(1);
    expect(report.summary.averageRating).toBe(4);
  });

  it("does not allow another customer to rate a ticket or rate an active ticket", async () => {
    const { db } = await setup();
    await expect(submitTicketSatisfaction(db,{
      ticketId:"ticket-1",customerPrincipalId:"customer-2",actorPrincipalId:"customer-2",rating:5,
    })).rejects.toMatchObject({status:404,code:"ticket_not_found"});
    await database?.prepare("UPDATE support_tickets SET status='active' WHERE ticket_id='ticket-1'").run();
    await expect(submitTicketSatisfaction(db,{
      ticketId:"ticket-1",customerPrincipalId:"customer-1",actorPrincipalId:"customer-1",rating:5,
    })).rejects.toMatchObject({status:409,code:"ticket_satisfaction_not_available"});
  });

  it("validates score and comment bounds", async () => {
    const { db } = await setup();
    await expect(submitTicketSatisfaction(db,{
      ticketId:"ticket-1",customerPrincipalId:"customer-1",actorPrincipalId:"customer-1",rating:6,
    })).rejects.toMatchObject({status:400,code:"ticket_satisfaction_rating_invalid"});
    await expect(submitTicketSatisfaction(db,{
      ticketId:"ticket-1",customerPrincipalId:"customer-1",actorPrincipalId:"customer-1",rating:5,comment:"x".repeat(2001),
    })).rejects.toMatchObject({status:400,code:"ticket_satisfaction_comment_invalid"});
  });
});
