import { afterEach, describe, expect, it } from "vitest";
import { applyMigrations } from "../src/db/migrations";
import { migrations } from "../src/db/registry";
import { setSupportTicketRetentionHold } from "../src/support/ticket-retention";
import { SQLiteD1 } from "./sqlite-d1";

describe("ticket retention holds", () => {
  let database: SQLiteD1 | undefined;
  afterEach(() => database?.close());

  async function seed() {
    database = new SQLiteD1();
    const d1 = database as unknown as D1Database;
    await applyMigrations(d1, migrations);
    const at = "2026-12-05T12:00:00.000Z";
    await database.prepare(
      "INSERT INTO support_principals (principal_id,principal_type,status,display_name,created_at,updated_at) VALUES ('customer-1','customer','active','Customer',?,?),('admin-1','admin','active','Admin',?,?)",
    ).bind(at,at,at,at).run();
    await database.prepare(
      "INSERT INTO support_tickets (ticket_id,ticket_number,customer_principal_id,subject,status,last_activity_at,created_at,updated_at) VALUES ('ticket-1','HC-2026-000001','customer-1','Order issue','archived',?,?,?)",
    ).bind(at,at,at).run();
    return {d1,at};
  }

  it("places a hold with an audit record and preserves ticket state", async () => {
    const {d1,at}=await seed();
    const result=await setSupportTicketRetentionHold(d1,{ticketId:"ticket-1",actorPrincipalId:"admin-1",onHold:true,reason:"Regulatory review in progress",now:new Date(at)});
    expect(result).toEqual({ticketId:"ticket-1",onHold:true,holdAt:at,reason:"Regulatory review in progress"});
    expect(await database!.prepare("SELECT status,retention_hold_by_principal_id FROM support_tickets WHERE ticket_id='ticket-1'").first()).toMatchObject({status:"archived",retention_hold_by_principal_id:"admin-1"});
    const audit=await database!.prepare("SELECT action,actor_principal_id,details_json FROM support_audit_events WHERE target_id='ticket-1'").first<{action:string;actor_principal_id:string;details_json:string}>();
    expect(audit?.action).toBe("ticket.retention_hold.placed");
    expect(audit?.actor_principal_id).toBe("admin-1");
    expect(JSON.parse(audit!.details_json)).toMatchObject({on_hold:1,reason:"Regulatory review in progress"});
  });

  it("requires a reason and releases the hold with a separate audit event", async () => {
    const {d1,at}=await seed();
    await expect(setSupportTicketRetentionHold(d1,{ticketId:"ticket-1",actorPrincipalId:"admin-1",onHold:true,reason:"short"}))
      .rejects.toMatchObject({status:400,code:"retention_hold_reason_required"});
    await setSupportTicketRetentionHold(d1,{ticketId:"ticket-1",actorPrincipalId:"admin-1",onHold:true,reason:"Preserve pending legal review",now:new Date(at)});
    const released=await setSupportTicketRetentionHold(d1,{ticketId:"ticket-1",actorPrincipalId:"admin-1",onHold:false,now:new Date("2026-12-05T13:00:00.000Z")});
    expect(released).toMatchObject({ticketId:"ticket-1",onHold:false,holdAt:null,reason:null});
    const actions=await database!.prepare("SELECT action FROM support_audit_events WHERE target_id='ticket-1' ORDER BY created_at").all<{action:string}>();
    expect(actions.results.map(x=>x.action)).toEqual(["ticket.retention_hold.placed","ticket.retention_hold.released"]);
  });

  it("returns 404 for a missing ticket and makes repeated state changes idempotent", async () => {
    const {d1,at}=await seed();
    await expect(setSupportTicketRetentionHold(d1,{ticketId:"missing",actorPrincipalId:"admin-1",onHold:true,reason:"Preserve legal records"}))
      .rejects.toMatchObject({status:404,code:"ticket_not_found"});
    const first=await setSupportTicketRetentionHold(d1,{ticketId:"ticket-1",actorPrincipalId:"admin-1",onHold:true,reason:"Preserve legal records",now:new Date(at)});
    const second=await setSupportTicketRetentionHold(d1,{ticketId:"ticket-1",actorPrincipalId:"admin-1",onHold:true,reason:"Different reason",now:new Date("2026-12-05T13:00:00.000Z")});
    expect(second).toEqual(first);
    expect(Number((await database!.prepare("SELECT COUNT(*) AS n FROM support_audit_events WHERE target_id='ticket-1'").first<{n:number}>())?.n)).toBe(1);
  });
});


describe("purge eligibility guard", () => {
  let database: SQLiteD1 | undefined;
  afterEach(() => database?.close());

  it("excludes held and non-archived tickets from purge eligibility", async () => {
    database = new SQLiteD1();
    const d1 = database as unknown as D1Database;
    await applyMigrations(d1, migrations);
    const at = "2026-12-01T00:00:00.000Z";
    await database.prepare("INSERT INTO support_principals (principal_id,principal_type,status,display_name,created_at,updated_at) VALUES ('customer-1','customer','active','Customer',?,?),('admin-1','admin','active','Admin',?,?)").bind(at,at,at,at).run();
    await database.prepare(`INSERT INTO support_tickets (ticket_id,ticket_number,customer_principal_id,subject,status,last_activity_at,created_at,updated_at,retention_hold_at,retention_hold_by_principal_id,retention_hold_reason)
      VALUES ('held','HC-2026-000001','customer-1','Held','archived',?,?,?,?,'admin-1','Legal review'),
             ('eligible','HC-2026-000002','customer-1','Eligible','archived',?,?,?,NULL,NULL,NULL),
             ('active','HC-2026-000003','customer-1','Active','active',?,?,?,NULL,NULL,NULL)`).bind(at,at,at,at,at,at,at,at,at,at).run();
    const {listPurgeEligibleSupportTicketIds}=await import("../src/support/ticket-retention");
    expect(await listPurgeEligibleSupportTicketIds(d1,"2026-12-05T00:00:00.000Z")).toEqual(["eligible"]);
  });

  it("rejects invalid retention cutoffs", async () => {
    database = new SQLiteD1();
    const d1 = database as unknown as D1Database;
    await applyMigrations(d1, migrations);
    const {listPurgeEligibleSupportTicketIds}=await import("../src/support/ticket-retention");
    await expect(listPurgeEligibleSupportTicketIds(d1,"not-a-date")).rejects.toMatchObject({status:400,code:"invalid_retention_cutoff"});
  });
});


describe("retention hold review list", () => {
  let database: SQLiteD1 | undefined;
  afterEach(() => database?.close());
  it("returns only active holds and supports search and status filtering", async () => {
    database=new SQLiteD1();const d1=database as unknown as D1Database;
    await applyMigrations(d1,migrations);
    const at="2026-12-01T00:00:00.000Z";
    await database.prepare("INSERT INTO support_principals (principal_id,principal_type,status,display_name,created_at,updated_at) VALUES ('customer-1','customer','active','Customer',?,?),('admin-1','admin','active','Admin',?,?)").bind(at,at,at,at).run();
    await database.prepare(`INSERT INTO support_tickets (ticket_id,ticket_number,customer_principal_id,subject,status,last_activity_at,created_at,updated_at,retention_hold_at,retention_hold_by_principal_id,retention_hold_reason)
      VALUES ('held-a','HC-2026-000001','customer-1','Refund dispute','archived',?,?,?,?,'admin-1','Legal review'),
             ('held-b','HC-2026-000002','customer-1','Delivery complaint','closed',?,?,?,?,'admin-1','Customer escalation'),
             ('free','HC-2026-000003','customer-1','No hold','archived',?,?,?,NULL,NULL,NULL)`).bind(at,at,at,at,at,at,at,at,at,at,at).run();
    const {listSupportTicketRetentionHolds}=await import("../src/support/ticket-retention");
    const all=await listSupportTicketRetentionHolds(d1,{limit:1});
    expect(all.items).toHaveLength(1);expect(all.hasMore).toBe(true);expect(all.items[0].reason).toBe("Customer escalation");
    const archived=await listSupportTicketRetentionHolds(d1,{status:"archived"});
    expect(archived.items.map(x=>x.ticketId)).toEqual(["held-a"]);
    const searched=await listSupportTicketRetentionHolds(d1,{search:"Refund"});
    expect(searched.items.map(x=>x.ticketId)).toEqual(["held-a"]);
  });
});


describe("retention hold audit history",()=>{
 let database:SQLiteD1|undefined;afterEach(()=>database?.close());
 it("preserves placement and release events with actor and reason",async()=>{
  database=new SQLiteD1();const d1=database as unknown as D1Database;await applyMigrations(d1,migrations);
  const at="2026-12-01T00:00:00.000Z";
  await database.prepare("INSERT INTO support_principals (principal_id,principal_type,status,display_name,created_at,updated_at) VALUES ('customer-1','customer','active','Customer',?,?),('admin-1','admin','active','Admin User',?,?)").bind(at,at,at,at).run();
  await database.prepare("INSERT INTO support_tickets (ticket_id,ticket_number,customer_principal_id,subject,status,last_activity_at,created_at,updated_at) VALUES ('ticket-1','HC-2026-000001','customer-1','Refund dispute','archived',?,?,?)").bind(at,at,at).run();
  const {setSupportTicketRetentionHold,listSupportTicketRetentionHistory}=await import("../src/support/ticket-retention");
  await setSupportTicketRetentionHold(d1,{ticketId:"ticket-1",actorPrincipalId:"admin-1",onHold:true,reason:"Legal review required",now:new Date("2026-12-02T00:00:00.000Z")});
  await setSupportTicketRetentionHold(d1,{ticketId:"ticket-1",actorPrincipalId:"admin-1",onHold:false,now:new Date("2026-12-03T00:00:00.000Z")});
  const history=await listSupportTicketRetentionHistory(d1,{});
  expect(history.items).toHaveLength(2);expect(history.items[0].action).toBe("ticket.retention_hold.released");
  expect(history.items[1].action).toBe("ticket.retention_hold.placed");expect(history.items[0].actorName).toBe("Admin User");
  expect(history.items[1].reason).toBe("Legal review required");
 });
});


describe("retention policy and eligibility preview",()=>{
 let database:SQLiteD1|undefined;afterEach(()=>database?.close());
 it("updates policy, audits the change and previews eligible archived tickets without deletion",async()=>{
  database=new SQLiteD1();const d1=database as unknown as D1Database;await applyMigrations(d1,migrations);
  const at="2026-12-01T00:00:00.000Z";
  await database.prepare("INSERT INTO support_principals (principal_id,principal_type,status,display_name,created_at,updated_at) VALUES ('admin-1','admin','active','Admin',?,?)").bind(at,at).run();
  await database.prepare("INSERT INTO support_tickets (ticket_id,ticket_number,subject,status,last_activity_at,created_at,updated_at) VALUES ('old','HC-2026-000001','Old archived','archived',?,?,?),('new','HC-2026-000002','Recent archived','archived',?,?,?),('held','HC-2026-000003','Held archived','archived',?,?,?)").bind("2025-01-01T00:00:00.000Z","2025-01-01T00:00:00.000Z","2025-01-01T00:00:00.000Z",at,at,at,"2025-01-01T00:00:00.000Z","2025-01-01T00:00:00.000Z","2025-01-01T00:00:00.000Z").run();
  await database.prepare("UPDATE support_tickets SET retention_hold_at=?,retention_hold_by_principal_id='admin-1',retention_hold_reason='Legal preservation' WHERE ticket_id='held'").bind("2025-01-02T00:00:00.000Z").run();
  const {getSupportRetentionPolicy,updateSupportRetentionPolicy,previewSupportTicketRetention}=await import("../src/support/ticket-retention");
  expect((await getSupportRetentionPolicy(d1)).retentionDays).toBe(365);
  await updateSupportRetentionPolicy(d1,{retentionDays:180,actorPrincipalId:"admin-1",now:new Date("2026-12-02T00:00:00.000Z")});
  const preview=await previewSupportTicketRetention(d1,{now:new Date("2026-12-05T00:00:00.000Z")});
  expect(preview.totalEligible).toBe(1);expect(preview.items[0].ticketId).toBe("old");expect(preview.automaticDeletionEnabled).toBe(false);
  await expect(updateSupportRetentionPolicy(d1,{retentionDays:2,actorPrincipalId:"admin-1"})).rejects.toMatchObject({status:400,code:"invalid_retention_days"});
  const audit=await database.prepare("SELECT action FROM support_audit_events WHERE target_type='retention_policy'").all<{action:string}>();
  expect(audit.results.map(x=>x.action)).toContain("retention_policy.updated");
 });
});
