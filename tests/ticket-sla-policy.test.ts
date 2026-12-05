import { afterEach, describe, expect, it } from "vitest";
import { applyMigrations } from "../src/db/migrations";
import { migrations } from "../src/db/registry";
import { SQLiteD1 } from "./sqlite-d1";
import { getSupportSlaPolicy, updateSupportSlaPolicy, readTicketSlaDeadlineSnapshot } from "../src/support/ticket-sla-policy";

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
 it("previews business-hours deadlines without changing saved policy",async()=>{
  database=new SQLiteD1();const db=database as unknown as D1Database;await applyMigrations(db,migrations);
  const at="2026-12-04T16:00:00.000Z";
  await database.prepare("UPDATE support_sla_business_hours SET enabled=1,timezone='UTC',weekdays_json='[1,2,3,4,5]',start_time='09:00',end_time='17:00',holidays_json='[]' WHERE singleton_id=1").run();
  const before=await getSupportSlaPolicy(db);
  const preview=await readTicketSlaDeadlineSnapshot(db,"urgent",at);
  expect(preview).toEqual({firstResponseDueAt:"2026-12-07T09:15:00.000Z",resolutionDueAt:"2026-12-07T13:00:00.000Z",slaPolicyVersion:1});
  expect(await getSupportSlaPolicy(db)).toEqual(before);
 });
 it("rejects missing, duplicate or out-of-range priority targets",async()=>{
  database=new SQLiteD1();const db=database as unknown as D1Database;await applyMigrations(db,migrations);
  await expect(updateSupportSlaPolicy(db,{targets:[],actorPrincipalId:"admin-1"})).rejects.toMatchObject({code:"sla_targets_required"});
  const invalid=[{priority:"low",firstResponseMinutes:0,resolutionMinutes:60},{priority:"low",firstResponseMinutes:1,resolutionMinutes:60},{priority:"high",firstResponseMinutes:1,resolutionMinutes:60},{priority:"urgent",firstResponseMinutes:1,resolutionMinutes:60}];
  await expect(updateSupportSlaPolicy(db,{targets:invalid,actorPrincipalId:"admin-1"})).rejects.toMatchObject({code:"invalid_sla_target"});
 });
});
