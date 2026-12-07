import { describe, expect, it, vi } from "vitest";
import { updateAdminAgent } from "../src/support/admin-agents";

function mockDatabase(options:{targetRole:string|null;changes?:number}) {
 const calls:string[]=[];
 const statement:any={bind:(..._values:unknown[])=>statement,first:vi.fn(async()=>({principalId:"target_1",status:"active",role:options.targetRole})),all:vi.fn(async()=>({success:true,results:[]})),run:vi.fn(async()=>({success:true,meta:{changes:options.changes??1}}))};
 const db:any={prepare:vi.fn((sql:string)=>{calls.push(sql);return statement;}),batch:vi.fn(async(stmts:any[])=>stmts.map((_s,i)=>({success:true,meta:{changes:i===0?(options.changes??1):1}})))};
 return {database:db as D1Database,calls,raw:db};
}
describe("admin agent account updates",()=>{
 it("guards removal and gates every subsequent batch statement on the guarded update",async()=>{
  const mock=mockDatabase({targetRole:"admin"});
  await updateAdminAgent(mock.database,{targetPrincipalId:"target_1",actorPrincipalId:"admin_1",role:"agent",status:"active"});
  expect(mock.raw.batch).toHaveBeenCalledTimes(1);
  const sql=mock.calls.join("\n");
  expect(sql).toContain("COUNT(*)");
  expect(mock.calls.slice(2).every(q=>q.includes("changes()=1"))).toBe(true);
 });
 it("rejects a last-admin removal when the guarded update changes no role row",async()=>{
  const mock=mockDatabase({targetRole:"admin",changes:0});
  await expect(updateAdminAgent(mock.database,{targetPrincipalId:"target_1",actorPrincipalId:"admin_2",role:"supervisor",status:"active"})).rejects.toMatchObject({status:409,code:"last_admin_protected"});
  expect(mock.raw.batch).toHaveBeenCalledTimes(1);
 });
 it("does not apply the last-admin guard to a non-admin account",async()=>{
  const mock=mockDatabase({targetRole:"agent"});
  await expect(updateAdminAgent(mock.database,{targetPrincipalId:"target_1",actorPrincipalId:"admin_1",role:"supervisor",status:"active"})).resolves.toBeUndefined();
  expect(mock.calls.slice(2).every(q=>!q.includes("changes()=1"))).toBe(true);
 });

 it("saves a validated per-agent active-ticket limit with the account update",async()=>{
  const mock=mockDatabase({targetRole:"agent"});
  await updateAdminAgent(mock.database,{targetPrincipalId:"target_1",actorPrincipalId:"admin_1",role:"agent",status:"active",maxActiveTickets:7});
  expect(mock.calls.some(sql=>sql.includes("INSERT INTO support_agent_ticket_settings"))).toBe(true);
  expect(mock.raw.batch).toHaveBeenCalledTimes(1);
 });
 it("rejects ticket capacities outside the supported range",async()=>{
  const mock=mockDatabase({targetRole:"agent"});
  await expect(updateAdminAgent(mock.database,{targetPrincipalId:"target_1",actorPrincipalId:"admin_1",role:"agent",status:"active",maxActiveTickets:101}))
   .rejects.toMatchObject({status:400,code:"invalid_agent_ticket_capacity"});
  expect(mock.raw.batch).not.toHaveBeenCalled();
 });
});
