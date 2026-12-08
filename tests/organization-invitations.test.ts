import { describe, expect, it, vi } from "vitest";
import { acceptOrganizationInvitation, createOrganizationInvitation, listOrganizationInvitations, revokeOrganizationInvitation } from "../src/organizations/invitations";

function mockDb(first: (sql:string)=>unknown = () => null, changes=1) {
 const calls:string[]=[];
 const db:any={prepare:vi.fn((sql:string)=>{calls.push(sql);const stmt:any={bind:vi.fn(()=>stmt),first:vi.fn(async()=>first(sql)),all:vi.fn(async()=>({success:true,results:[]})),run:vi.fn(async()=>({success:true,meta:{changes}}))};return stmt;}),
  batch:vi.fn(async (statements:any[])=>statements.map(()=>({success:true,meta:{changes}})))};
 return {db:db as D1Database,calls,raw:db};
}
const organizationId="11111111-1111-4111-8111-111111111111";
const actorId="22222222-2222-4222-8222-222222222222";
const principalId="33333333-3333-4333-8333-333333333333";
describe("organization invitation lifecycle",()=>{
 it("requires an active owner/admin membership before listing or creating invitations",async()=>{
  const denied=mockDb(()=>({status:"active",role:"agent",membershipStatus:"active"}));
  await expect(createOrganizationInvitation(denied.db,{organizationId,actorPrincipalId:actorId,email:"new@example.com",role:"agent"})).rejects.toMatchObject({code:"organization_admin_required"});
  expect(denied.raw.batch).not.toHaveBeenCalled();
  await expect(listOrganizationInvitations(denied.db,organizationId,actorId)).rejects.toMatchObject({code:"organization_admin_required"});
 });
 it("creates a scoped invitation using a hashed token and a 72-hour expiry",async()=>{
  const mock=mockDb(sql=>sql.includes("support_organizations o JOIN support_organization_memberships")?{status:"active",role:"owner",membershipStatus:"active"}:null);
  const result=await createOrganizationInvitation(mock.db,{organizationId,actorPrincipalId:actorId,email:" New.User@Example.com ",role:"agent"},1_800_000_000);
  expect(result.email).toBe("new.user@example.com");
  expect(result.expiresAt).toBe(1_800_259_200);
  expect(result.token).toMatch(/^[A-Za-z0-9_-]{40,64}$/);
  expect(mock.raw.batch).toHaveBeenCalledTimes(1);
  expect(mock.calls.join("\n")).toContain("token_hash");
  expect(mock.calls.join("\n")).toContain("m.role IN ('owner','admin')");
  expect(mock.calls.join("\n")).not.toContain("VALUES (?,?,?,?,?,?,?,?)");
 });
 it("accepts only a verified existing account matching the invitation email and adds membership atomically",async()=>{
  const mock=mockDb(sql=>sql.includes("FROM support_principals p WHERE")?{email:"agent@example.com",principalType:"agent",status:"active",isStaff:1,isCustomer:0}:sql.includes("FROM support_organization_invitations")?{invitation_id:"44444444-4444-4444-8444-444444444444",organization_id:organizationId,role:"agent"}:null);
  const result=await acceptOrganizationInvitation(mock.db,{token:"A".repeat(43),principalId},1_800_000_000);
  expect(result).toEqual({organizationId,role:"agent"});
  expect(mock.raw.batch).toHaveBeenCalledTimes(1);
  expect(mock.raw.batch.mock.calls[0][0]).toHaveLength(3);
  expect(mock.calls.join("\n")).toContain("claim_id");
  expect(mock.calls.join("\n")).toContain("INSERT INTO support_organization_memberships");
 });
 it("does not allow a customer identity to accept an agent invitation",async()=>{
  const mock=mockDb(sql=>sql.includes("FROM support_principals p WHERE")?{email:"customer@example.com",principalType:"customer",status:"active",isStaff:0,isCustomer:1}:sql.includes("FROM support_organization_invitations")?{invitation_id:"44444444-4444-4444-8444-444444444444",organization_id:organizationId,role:"agent"}:null);
  await expect(acceptOrganizationInvitation(mock.db,{token:"B".repeat(43),principalId},1_800_000_000)).rejects.toMatchObject({code:"organization_invitation_role_mismatch"});
  expect(mock.raw.batch).not.toHaveBeenCalled();
 });
 it("rejects reused or expired invitation tokens when the atomic claim changes no rows",async()=>{
  const mock=mockDb(sql=>sql.includes("FROM support_principals p WHERE")?{email:"agent@example.com",principalType:"agent",status:"active",isStaff:1,isCustomer:0}:sql.includes("FROM support_organization_invitations")?{invitation_id:"44444444-4444-4444-8444-444444444444",organization_id:organizationId,role:"agent"}:null,0);
  await expect(acceptOrganizationInvitation(mock.db,{token:"C".repeat(43),principalId},1_800_000_000)).rejects.toMatchObject({code:"organization_invitation_already_used"});
 });
});