import { afterEach, describe, expect, it } from "vitest";
import { applyMigrations } from "../src/db/migrations";
import { migrations } from "../src/db/registry";
import { SQLiteD1 } from "./sqlite-d1";
import { getSupportSlaPolicy, updateSupportSlaPolicy, readTicketSlaDeadlineSnapshot, getSupportSlaPolicyHistory } from "../src/support/ticket-sla-policy";

describe("priority-based ticket SLA policy",()=>{
 let database:SQLiteD1|undefined;afterEach(()=>database?.close());
 it("loads seeded targets, versions updates and snapshots elapsed-time deadlines",async()=>{
  database=new SQLiteD1();const db=database as unknown as D1Database;await applyMigrations(db,migrations);
  const at="2026-12-05T12:00:00.000Z";
  await database.prepare("INSERT INTO support_principals (principal_id,principal_type,status,created_at,updated_at) VALUES ('admin-1','admin','active',?,?)").bind(at,at).run();
  const initial=await getSupportSlaPolicy(db);expect(initial).toHaveLength(4);
  expect(initial.find(x=>x.priority==="urgent")).toMatchObject({firstResponseMinutes:15,resolutionMinutes:240,version:1});
  const targets=initial.map(x=>({priority:x.priority,firstResponseMinutes:x.firstResponseMinutes+1,resolutionMinutes:x.resolutionMinutes+2}));
  const saved=await updateSupportSlaPolicy(db,{targets,actorPrincipalId:"admin-1",now:new Date(at)});
  expect(saved.every(x=>x.version===2)).toBe(true);
  const snapshot=await readTicketSlaDeadlineSnapshot(db,"urgent",at);
  expect(snapshot).toEqual({firstResponseDueAt:"2026-12-05T12:16:00.000Z",resolutionDueAt:"2026-12-05T16:02:00.000Z",slaPolicyVersion:2});
 });
 it("records immutable policy history and reports open tickets on older policy versions",async()=>{
  database=new SQLiteD1();const db=database as unknown as D1Database;await applyMigrations(db,migrations);
  const at="2026-12-05T12:00:00.000Z";
  await database.prepare("INSERT INTO support_principals (principal_id,principal_type,status,created_at,updated_at) VALUES ('admin-1','admin','active',?,?)").bind(at,at).run();
  await database.prepare("INSERT INTO support_tickets (ticket_id,ticket_number,subject,status,priority,last_activity_at,created_at,updated_at) VALUES ('t-old','T-OLD','Old version ticket','active','urgent',?,?,?)").bind(at,at,at).run();
  const before=await getSupportSlaPolicy(db);const targets=before.map(x=>({priority:x.priority,firstResponseMinutes:x.firstResponseMinutes+5,resolutionMinutes:x.resolutionMinutes+10}));
  await updateSupportSlaPolicy(db,{targets,actorPrincipalId:"admin-1",now:new Date(at)});
  const history=await getSupportSlaPolicyHistory(db);
  expect(history.history).toHaveLength(1);expect(history.history[0].actorName).toBe("admin-1");expect(history.history[0].targets).toHaveLength(4);
  expect(history.impact.totalAffectedTickets).toBe(1);expect(history.impact.byPriority[0]).toMatchObject({priority:"urgent",affectedTickets:1,oldestAppliedVersion:1,currentVersion:2});
  const ticket=await database.prepare("SELECT first_response_due_at AS firstResponseDueAt,resolution_due_at AS resolutionDueAt,sla_policy_version AS version FROM support_tickets WHERE ticket_id='t-old'").first<any>();
  expect(ticket).toMatchObject({firstResponseDueAt:null,resolutionDueAt:null,version:1});
 });
 it("previews deadlines from the saved SLA targets without changing policy",async()=>{
  database=new SQLiteD1();const db=database as unknown as D1Database;await applyMigrations(db,migrations);
  const at="2026-12-04T16:00:00.000Z";
  const before=await getSupportSlaPolicy(db);
  const preview=await readTicketSlaDeadlineSnapshot(db,"urgent",at);
  expect(preview).toEqual({firstResponseDueAt:"2026-12-04T16:15:00.000Z",resolutionDueAt:"2026-12-04T20:00:00.000Z",slaPolicyVersion:1});
  expect(await getSupportSlaPolicy(db)).toEqual(before);
 });
 it("rejects missing, duplicate or out-of-range priority targets",async()=>{
  database=new SQLiteD1();const db=database as unknown as D1Database;await applyMigrations(db,migrations);
  await expect(updateSupportSlaPolicy(db,{targets:[],actorPrincipalId:"admin-1"})).rejects.toMatchObject({code:"sla_targets_required"});
  const invalid=[{priority:"low",firstResponseMinutes:0,resolutionMinutes:60},{priority:"low",firstResponseMinutes:1,resolutionMinutes:60},{priority:"high",firstResponseMinutes:1,resolutionMinutes:60},{priority:"urgent",firstResponseMinutes:1,resolutionMinutes:60}];
  await expect(updateSupportSlaPolicy(db,{targets:invalid,actorPrincipalId:"admin-1"})).rejects.toMatchObject({code:"invalid_sla_target"});
 });
});
