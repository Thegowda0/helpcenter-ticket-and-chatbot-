import { HttpError } from "../http/errors";
import { normalizeOrganizationInvitationEmail } from "./service";

export type OrganizationInviteRole = "admin" | "agent" | "customer";
const INVITE_ROLES: readonly OrganizationInviteRole[] = ["admin", "agent", "customer"];

async function sha256(value: string): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value)));
  return Array.from(digest, byte => byte.toString(16).padStart(2, "0")).join("");
}
function makeToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");
}
async function requireOrganizationManager(database: D1Database, organizationId: string, actorPrincipalId: string) {
  const row = await database.prepare(`SELECT o.status,m.role,m.status AS membershipStatus
    FROM support_organizations o JOIN support_organization_memberships m
      ON m.organization_id=o.organization_id
    WHERE o.organization_id=? AND m.principal_id=? LIMIT 1`)
    .bind(organizationId, actorPrincipalId)
    .first<{status:string;role:string;membershipStatus:string}>();
  if (!row || row.status !== "active" || row.membershipStatus !== "active" || !["owner","admin"].includes(row.role)) {
    throw new HttpError(403, "organization_admin_required", "Only an active organization owner or administrator can manage its invitations.");
  }
}
export async function createOrganizationInvitation(
  database: D1Database,
  input: { organizationId:string; actorPrincipalId:string; email:unknown; role:unknown },
  nowSeconds = Math.floor(Date.now()/1000),
) {
  const email=normalizeOrganizationInvitationEmail(input.email);
  if (typeof input.role !== "string" || !INVITE_ROLES.includes(input.role as OrganizationInviteRole)) {
    throw new HttpError(400,"organization_invitation_role_invalid","Choose an organization admin, agent or customer role.");
  }
  const role=input.role as OrganizationInviteRole;
  await requireOrganizationManager(database,input.organizationId,input.actorPrincipalId);
  const existing=await database.prepare(`SELECT p.principal_id,m.status FROM support_principals p
    JOIN support_organization_memberships m ON m.principal_id=p.principal_id AND m.organization_id=?
    WHERE p.email_normalized=? AND m.status IN ('active','pending') LIMIT 1`)
    .bind(input.organizationId,email).first<{principal_id:string;status:string}>();
  if(existing) throw new HttpError(409,"organization_member_exists","This email already has an active or pending membership in this organization.");
  const pending=await database.prepare(`SELECT invitation_id FROM support_organization_invitations
    WHERE organization_id=? AND email_normalized=? AND accepted_at IS NULL AND revoked_at IS NULL AND expires_at>? LIMIT 1`)
    .bind(input.organizationId,email,nowSeconds).first<{invitation_id:string}>();
  if(pending) throw new HttpError(409,"organization_invitation_pending","An unexpired invitation already exists for this email.");
  const token=makeToken(), tokenHash=await sha256(token), invitationId=crypto.randomUUID();
  const createdAt=nowSeconds, expiresAt=nowSeconds+72*60*60, auditAt=new Date(nowSeconds*1000).toISOString();
  const results=await database.batch([
    database.prepare(`UPDATE support_organization_invitations SET revoked_at=?
      WHERE organization_id=? AND email_normalized=? AND accepted_at IS NULL AND revoked_at IS NULL AND expires_at<=?`)
      .bind(nowSeconds,input.organizationId,email,nowSeconds),
    database.prepare(`INSERT INTO support_organization_invitations
      (invitation_id,organization_id,email_normalized,role,token_hash,invited_by_principal_id,expires_at,created_at)
      SELECT ?,?,?,?,?,?,?,? WHERE EXISTS (
        SELECT 1 FROM support_organizations o JOIN support_organization_memberships m
          ON m.organization_id=o.organization_id
        WHERE o.organization_id=? AND o.status='active' AND m.principal_id=?
          AND m.status='active' AND m.role IN ('owner','admin')
      )`)
       .bind(invitationId,input.organizationId,email,role,tokenHash,input.actorPrincipalId,expiresAt,createdAt,input.organizationId,input.actorPrincipalId),
    database.prepare(`INSERT INTO support_organization_audit_events
      (event_id,organization_id,actor_principal_id,event_type,target_principal_id,metadata_json,created_at)
      SELECT ?,?,?,'organization.invitation_created',NULL,?,?
      WHERE EXISTS (SELECT 1 FROM support_organization_invitations WHERE invitation_id=? AND organization_id=?)`)
      .bind(crypto.randomUUID(),input.organizationId,input.actorPrincipalId,JSON.stringify({invitationId,email,role,expiresAt}),auditAt,invitationId,input.organizationId),
  ]);
  if(results.some(item=>!item.success) || results[1]?.meta?.changes!==1) throw new HttpError(503,"organization_invitation_create_failed","The organization invitation could not be created.");
  return {invitationId,organizationId:input.organizationId,email,role,token,createdAt,expiresAt};
}
export async function listOrganizationInvitations(database:D1Database,organizationId:string,actorPrincipalId:string,nowSeconds=Math.floor(Date.now()/1000)){
  await requireOrganizationManager(database,organizationId,actorPrincipalId);
  const result=await database.prepare(`SELECT invitation_id AS invitationId,email_normalized AS email,role,
    created_at AS createdAt,expires_at AS expiresAt,accepted_at AS acceptedAt,revoked_at AS revokedAt,
    CASE WHEN accepted_at IS NOT NULL THEN 'accepted' WHEN revoked_at IS NOT NULL THEN 'revoked'
      WHEN expires_at<=? THEN 'expired' ELSE 'pending' END AS status
    FROM support_organization_invitations WHERE organization_id=? ORDER BY created_at DESC LIMIT 200`)
    .bind(nowSeconds,organizationId).all();
  if(!result.success) throw new HttpError(503,"organization_invitation_list_failed","Organization invitations could not be loaded.");
  return result.results;
}
export async function revokeOrganizationInvitation(database:D1Database,input:{organizationId:string;invitationId:string;actorPrincipalId:string},nowSeconds=Math.floor(Date.now()/1000)){
  await requireOrganizationManager(database,input.organizationId,input.actorPrincipalId);
  const results=await database.batch([
    database.prepare(`UPDATE support_organization_invitations SET revoked_at=?
      WHERE invitation_id=? AND organization_id=? AND accepted_at IS NULL AND revoked_at IS NULL AND expires_at>?
        AND EXISTS (SELECT 1 FROM support_organization_memberships m
          WHERE m.organization_id=support_organization_invitations.organization_id AND m.principal_id=?
            AND m.status='active' AND m.role IN ('owner','admin'))`)
      .bind(nowSeconds,input.invitationId,input.organizationId,nowSeconds,input.actorPrincipalId),
    database.prepare(`INSERT INTO support_organization_audit_events
      (event_id,organization_id,actor_principal_id,event_type,target_principal_id,metadata_json,created_at)
      SELECT ?,?,?,'organization.invitation_revoked',NULL,?,?
      WHERE EXISTS (SELECT 1 FROM support_organization_invitations WHERE invitation_id=? AND organization_id=? AND revoked_at=?)`)
      .bind(crypto.randomUUID(),input.organizationId,input.actorPrincipalId,JSON.stringify({invitationId:input.invitationId}),new Date(nowSeconds*1000).toISOString(),input.invitationId,input.organizationId,nowSeconds),
  ]);
  if(results.some(item=>!item.success)) throw new HttpError(503,"organization_invitation_revoke_failed","The invitation could not be revoked.");
  if(results[0]?.meta?.changes!==1) throw new HttpError(409,"organization_invitation_not_revocable","The invitation is already accepted, expired, revoked or unavailable.");
}
export async function acceptOrganizationInvitation(
 database:D1Database,input:{token:unknown;principalId:string},nowSeconds=Math.floor(Date.now()/1000)
):Promise<{organizationId:string;role:OrganizationInviteRole}>{
 if(typeof input.token!=="string"||!/^[A-Za-z0-9_-]{40,64}$/.test(input.token)) throw new HttpError(400,"organization_invitation_invalid","The invitation is invalid, expired or does not match this account.");
 const identity=await database.prepare(`SELECT p.email_normalized AS email,p.principal_type AS principalType,p.status,
   EXISTS(SELECT 1 FROM principal_roles r WHERE r.principal_id=p.principal_id AND r.revoked_at IS NULL AND r.role IN ('agent','supervisor','admin')) AS isStaff,
   EXISTS(SELECT 1 FROM principal_roles r WHERE r.principal_id=p.principal_id AND r.revoked_at IS NULL AND r.role='customer') AS isCustomer
   FROM support_principals p WHERE p.principal_id=? LIMIT 1`)
   .bind(input.principalId).first<{email:string|null;principalType:string;status:string;isStaff:number;isCustomer:number}>();
 if(!identity||identity.status!=="active"||!identity.email) throw new HttpError(403,"organization_identity_ineligible","An active account with a verified email is required.");
 const tokenHash=await sha256(input.token),claimId=crypto.randomUUID(),nowIso=new Date(nowSeconds*1000).toISOString();
 const invite=await database.prepare(`SELECT invitation_id,organization_id,role FROM support_organization_invitations
   WHERE token_hash=? AND email_normalized=? AND accepted_at IS NULL AND revoked_at IS NULL AND expires_at>?
   LIMIT 1`).bind(tokenHash,identity.email,nowSeconds).first<{invitation_id:string;organization_id:string;role:OrganizationInviteRole}>();
 if(!invite) throw new HttpError(401,"organization_invitation_invalid","The invitation is invalid, expired or does not match this account.");
 if((invite.role==="customer" && (!identity.isCustomer || identity.principalType!=="customer")) ||
    (invite.role!=="customer" && (!identity.isStaff || !["agent","admin"].includes(identity.principalType)))) {
   throw new HttpError(403,"organization_invitation_role_mismatch","This account type is not eligible for the invited organization role.");
 }
 const results=await database.batch([
  database.prepare(`UPDATE support_organization_invitations SET accepted_at=?,accepted_by_principal_id=?,claim_id=?
    WHERE invitation_id=? AND token_hash=? AND email_normalized=? AND accepted_at IS NULL AND revoked_at IS NULL AND expires_at>?
      AND EXISTS (SELECT 1 FROM support_organizations o WHERE o.organization_id=support_organization_invitations.organization_id AND o.status='active')`)
    .bind(nowSeconds,input.principalId,claimId,invite.invitation_id,tokenHash,identity.email,nowSeconds),
  database.prepare(`INSERT INTO support_organization_memberships
    (organization_id,principal_id,role,status,invited_by_principal_id,joined_at,created_at,updated_at)
    SELECT organization_id,?,role,'active',invited_by_principal_id,?,?,?
    FROM support_organization_invitations WHERE claim_id=? AND accepted_at=?`)
    .bind(input.principalId,nowIso,nowIso,nowIso,claimId,nowSeconds),
  database.prepare(`INSERT INTO support_organization_audit_events
    (event_id,organization_id,actor_principal_id,event_type,target_principal_id,metadata_json,created_at)
    SELECT ?,organization_id,?,'organization.invitation_accepted',?,json_object('invitationId',invitation_id,'role',role),?
    FROM support_organization_invitations WHERE claim_id=? AND accepted_at=?`)
    .bind(crypto.randomUUID(),input.principalId,input.principalId,nowIso,claimId,nowSeconds),
 ]);
 if(results.some(item=>!item.success)||results.some(item=>item.meta.changes!==1)) throw new HttpError(409,"organization_invitation_already_used","The invitation could not be accepted. It may have expired, been used, or this account may already belong to the organization.");
 return {organizationId:invite.organization_id,role:invite.role};
}
