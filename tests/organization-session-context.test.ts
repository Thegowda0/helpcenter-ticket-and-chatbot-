import { describe,expect,it,vi } from "vitest";
import { listSessionOrganizations,selectSessionOrganization } from "../src/organizations/session-context";

function dbMock(rows:any[]=[],changes=1){
 const calls:string[]=[];
 const db:any={prepare:vi.fn((sql:string)=>{calls.push(sql);const statement:any={bind:vi.fn(()=>statement),all:vi.fn(async()=>({success:true,results:rows})),run:vi.fn(async()=>({success:true,meta:{changes}}))};return statement;})};
 return {db:db as D1Database,calls,raw:db};
}
const principalId="11111111-1111-4111-8111-111111111111";
const sessionId="22222222-2222-4222-8222-222222222222";
const organizationId="33333333-3333-4333-8333-333333333333";
describe("session organization context",()=>{
 it("lists only active memberships in active organizations",async()=>{
  const mock=dbMock([{organizationId,slug:"acme",name:"Acme Support",role:"owner"}]);
  const result=await listSessionOrganizations(mock.db,principalId);
  expect(result).toEqual([{organizationId,slug:"acme",name:"Acme Support",role:"owner"}]);
  expect(mock.calls[0]).toContain("m.status='active' AND o.status='active'");
  expect(mock.calls[0]).toContain("m.principal_id=?");
 });
 it("sets the active organization only when the same principal has active membership",async()=>{
  const mock=dbMock([],1);
  await selectSessionOrganization(mock.db,{sessionId,principalId,organizationId});
  expect(mock.calls[0]).toContain("UPDATE support_sessions SET active_organization_id=?");
  expect(mock.calls[0]).toContain("m.principal_id=support_sessions.principal_id");
  expect(mock.calls[0]).toContain("m.status='active' AND o.status='active'");
 });
 it("allows clearing the active organization",async()=>{
  const mock=dbMock([],1);
  await selectSessionOrganization(mock.db,{sessionId,principalId,organizationId:null});
  expect(mock.calls[0]).toContain("(? IS NULL OR EXISTS(");
 });
 it("rejects a non-member organization without changing the session",async()=>{
  const mock=dbMock([],0);
  await expect(selectSessionOrganization(mock.db,{sessionId,principalId,organizationId})).rejects.toMatchObject({code:"organization_membership_required"});
 });
 it("rejects malformed organization identifiers",async()=>{
  const mock=dbMock();
  await expect(selectSessionOrganization(mock.db,{sessionId,principalId,organizationId:"acme"})).rejects.toMatchObject({code:"invalid_organization_selection"});
  expect(mock.raw.prepare).not.toHaveBeenCalled();
 });
});