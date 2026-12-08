import { HttpError } from "../http/errors";

export interface SessionOrganization {
  organizationId: string;
  slug: string;
  name: string;
  role: "owner" | "admin" | "agent" | "customer";
}

export async function listSessionOrganizations(database:D1Database,principalId:string):Promise<SessionOrganization[]>{
  const result=await database.prepare(`SELECT o.organization_id AS organizationId,o.slug,o.name,m.role
    FROM support_organization_memberships m
    JOIN support_organizations o ON o.organization_id=m.organization_id
    WHERE m.principal_id=? AND m.status='active' AND o.status='active'
    ORDER BY o.name COLLATE NOCASE,o.organization_id LIMIT 100`)
    .bind(principalId).all<SessionOrganization>();
  if(!result.success)throw new HttpError(503,"organization_memberships_unavailable","Your organization memberships could not be loaded.");
  return result.results;
}

export async function selectSessionOrganization(
 database:D1Database,input:{sessionId:string;principalId:string;organizationId:unknown}
):Promise<void>{
 if(input.organizationId!==null&&(typeof input.organizationId!=="string"||!/^[0-9a-f-]{36}$/i.test(input.organizationId))){
  throw new HttpError(400,"invalid_organization_selection","Choose a valid organization.");
 }
 const result=await database.prepare(`UPDATE support_sessions SET active_organization_id=?
   WHERE session_id=? AND principal_id=? AND revoked_at IS NULL AND expires_at>?
   AND (? IS NULL OR EXISTS(
     SELECT 1 FROM support_organization_memberships m
     JOIN support_organizations o ON o.organization_id=m.organization_id
     WHERE m.organization_id=? AND m.principal_id=support_sessions.principal_id
       AND m.status='active' AND o.status='active'
   ))`)
  .bind(input.organizationId,input.sessionId,input.principalId,Math.floor(Date.now()/1000),input.organizationId,input.organizationId).run();
 if(!result.success)throw new HttpError(503,"organization_selection_failed","The active organization could not be changed.");
 if(result.meta.changes!==1)throw new HttpError(403,"organization_membership_required","You are not an active member of that organization.");
}
