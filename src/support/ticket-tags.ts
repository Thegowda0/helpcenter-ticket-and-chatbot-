import { HttpError } from "../http/errors";
export interface SupportTicketTag { tagId:string; slug:string; name:string; color:string; status:"active"|"archived"; version:number; createdAt:string; updatedAt:string; }
function normalizeTag(input:{name?:unknown;color?:unknown}){
 if(typeof input.name!=="string")throw new HttpError(400,"ticket_tag_name_required","A tag name is required.");
 const name=input.name.trim().replace(/\s+/g," ");
 if(name.length<2||name.length>60)throw new HttpError(400,"ticket_tag_name_invalid","Tag names must contain 2 to 60 characters.");
 const slug=name.normalize("NFKD").replace(/[\u0300-\u036f]/g,"").toLowerCase().replace(/[^a-z0-9]+/g,"-").replace(/^-|-$/g,"").slice(0,80);
 if(!slug)throw new HttpError(400,"ticket_tag_slug_invalid","The tag name must contain letters or numbers.");
 const color=input.color===undefined?"#64748b":input.color;
 if(typeof color!=="string"||!/^#[0-9a-f]{6}$/i.test(color))throw new HttpError(400,"ticket_tag_color_invalid","Tag color must be a six-digit hexadecimal color.");
 return {name,slug,color:color.toLowerCase()};
}
export async function listSupportTicketTags(db:D1Database,includeArchived=false,organizationId?:string):Promise<SupportTicketTag[]>{
 const table=organizationId?"support_organization_ticket_tags":"support_ticket_tags";
 const sql=organizationId
  ? "SELECT tag_id AS tagId,slug,name,color,status,version,created_at AS createdAt,updated_at AS updatedAt FROM support_organization_ticket_tags WHERE organization_id=? AND (?=1 OR status='active') ORDER BY CASE status WHEN 'active' THEN 0 ELSE 1 END,name COLLATE NOCASE"
  : "SELECT tag_id AS tagId,slug,name,color,status,version,created_at AS createdAt,updated_at AS updatedAt FROM support_ticket_tags WHERE (?=1 OR status='active') ORDER BY CASE status WHEN 'active' THEN 0 ELSE 1 END,name COLLATE NOCASE";
 const r=await db.prepare(sql).bind(...(organizationId?[organizationId,includeArchived?1:0]:[includeArchived?1:0])).all<SupportTicketTag>();
 if(!r.success)throw new HttpError(503,"ticket_tags_unavailable","Ticket tags could not be loaded.");return r.results;
}
export async function createSupportTicketTag(db:D1Database,input:{name?:unknown;color?:unknown;actorPrincipalId:string;organizationId?:string},now=new Date()){
 const tag=normalizeTag(input),id=crypto.randomUUID(),at=now.toISOString();
 try{
  const r=input.organizationId
   ? await db.prepare("INSERT INTO support_organization_ticket_tags (organization_id,tag_id,slug,name,color,status,version,created_by_principal_id,updated_by_principal_id,created_at,updated_at) VALUES (?,?,?,?,?,'active',1,?,?,?,?)").bind(input.organizationId,id,tag.slug,tag.name,tag.color,input.actorPrincipalId,input.actorPrincipalId,at,at).run()
   : await db.prepare("INSERT INTO support_ticket_tags (tag_id,slug,name,color,status,version,created_by_principal_id,updated_by_principal_id,created_at,updated_at) VALUES (?,?,?,?,'active',1,?,?,?,?)").bind(id,tag.slug,tag.name,tag.color,input.actorPrincipalId,input.actorPrincipalId,at,at).run();
  if(!r.success||r.meta.changes!==1)throw new Error("insert_failed");
 } catch{throw new HttpError(409,"ticket_tag_conflict","A tag with this name or slug already exists.");}
 return {tagId:id,...tag,status:"active" as const,version:1,createdAt:at,updatedAt:at};
}
export async function updateSupportTicketTag(db:D1Database,input:{tagId:string;name?:unknown;color?:unknown;expectedVersion?:unknown;actorPrincipalId:string;organizationId?:string},now=new Date()){
 if(!Number.isInteger(input.expectedVersion)||Number(input.expectedVersion)<1)throw new HttpError(400,"ticket_tag_version_required","A valid expectedVersion is required.");
 const tag=normalizeTag(input),at=now.toISOString();let r:D1Result;
 try{r=input.organizationId
  ? await db.prepare("UPDATE support_organization_ticket_tags SET slug=?,name=?,color=?,version=version+1,updated_by_principal_id=?,updated_at=? WHERE organization_id=? AND tag_id=? AND status='active' AND version=?").bind(tag.slug,tag.name,tag.color,input.actorPrincipalId,at,input.organizationId,input.tagId,input.expectedVersion).run()
  : await db.prepare("UPDATE support_ticket_tags SET slug=?,name=?,color=?,version=version+1,updated_by_principal_id=?,updated_at=? WHERE tag_id=? AND status='active' AND version=?").bind(tag.slug,tag.name,tag.color,input.actorPrincipalId,at,input.tagId,input.expectedVersion).run();}
 catch{throw new HttpError(409,"ticket_tag_conflict","A tag with this name or slug already exists.");}
 if(!r.success)throw new HttpError(503,"ticket_tag_update_failed","The tag could not be updated.");
 if(r.meta.changes!==1){const x=input.organizationId
  ? await db.prepare("SELECT status FROM support_organization_ticket_tags WHERE organization_id=? AND tag_id=?").bind(input.organizationId,input.tagId).first<{status:string}>()
  : await db.prepare("SELECT status FROM support_ticket_tags WHERE tag_id=?").bind(input.tagId).first<{status:string}>();if(!x)throw new HttpError(404,"ticket_tag_not_found","The tag was not found.");throw new HttpError(409,"ticket_tag_version_conflict","The tag changed or was archived. Refresh before updating.");}
 return {tagId:input.tagId,...tag,version:Number(input.expectedVersion)+1,updatedAt:at};
}
export async function archiveSupportTicketTag(db:D1Database,id:string,actor:string,now=new Date(),organizationId?:string){
 const at=now.toISOString(),r=organizationId
  ? await db.prepare("UPDATE support_organization_ticket_tags SET status='archived',version=version+1,updated_by_principal_id=?,updated_at=? WHERE organization_id=? AND tag_id=? AND status='active'").bind(actor,at,organizationId,id).run()
  : await db.prepare("UPDATE support_ticket_tags SET status='archived',version=version+1,updated_by_principal_id=?,updated_at=? WHERE tag_id=? AND status='active'").bind(actor,at,id).run();
 if(!r.success)throw new HttpError(503,"ticket_tag_archive_failed","The tag could not be archived.");
 if(r.meta.changes!==1){const x=organizationId
  ? await db.prepare("SELECT tag_id FROM support_organization_ticket_tags WHERE organization_id=? AND tag_id=?").bind(organizationId,id).first()
  : await db.prepare("SELECT tag_id FROM support_ticket_tags WHERE tag_id=?").bind(id).first();if(!x)throw new HttpError(404,"ticket_tag_not_found","The tag was not found.");}
 return {tagId:id,archived:true,unchanged:r.meta.changes!==1};
}
export async function getSupportTicketTags(db:D1Database,ticketId:string,organizationId?:string){
 const r=organizationId
  ? await db.prepare("SELECT g.tag_id AS tagId,g.slug,g.name,g.color,g.status FROM support_organization_ticket_tag_links l JOIN support_organization_ticket_tags g ON g.organization_id=l.organization_id AND g.tag_id=l.tag_id WHERE l.organization_id=? AND l.ticket_id=? ORDER BY g.name COLLATE NOCASE").bind(organizationId,ticketId).all<{tagId:string;slug:string;name:string;color:string;status:"active"|"archived"}>()
  : await db.prepare("SELECT g.tag_id AS tagId,g.slug,g.name,g.color,g.status FROM support_ticket_tag_links l JOIN support_ticket_tags g ON g.tag_id=l.tag_id WHERE l.ticket_id=? ORDER BY g.name COLLATE NOCASE").bind(ticketId).all<{tagId:string;slug:string;name:string;color:string;status:"active"|"archived"}>();
 if(!r.success)throw new HttpError(503,"ticket_tags_unavailable","Ticket tags could not be loaded.");return r.results;
}
export async function setSupportTicketTags(db:D1Database,input:{ticketId:string;tagIds:unknown;actorPrincipalId:string;canManageAny:boolean;organizationId?:string},now=new Date()){
 if(!Array.isArray(input.tagIds)||input.tagIds.length>10||input.tagIds.some(x=>typeof x!=="string"||!/^[A-Za-z0-9._:-]{1,128}$/.test(x)))throw new HttpError(400,"ticket_tag_selection_invalid","Choose up to 10 valid ticket tags.");
 const ids=[...new Set(input.tagIds as string[])];if(ids.length!==input.tagIds.length)throw new HttpError(400,"ticket_tag_selection_duplicate","A tag can only be selected once.");
 const ticket=input.organizationId
  ? await db.prepare("SELECT assigned_agent_principal_id AS assignedAgentPrincipalId,status FROM support_tickets WHERE ticket_id=? AND organization_id=?").bind(input.ticketId,input.organizationId).first<{assignedAgentPrincipalId:string|null;status:string}>()
  : await db.prepare("SELECT assigned_agent_principal_id AS assignedAgentPrincipalId,status FROM support_tickets WHERE ticket_id=? AND organization_id IS NULL").bind(input.ticketId).first<{assignedAgentPrincipalId:string|null;status:string}>();
 if(!ticket)throw new HttpError(404,"ticket_not_found","The ticket was not found.");
 if(["closed","archived","converted"].includes(ticket.status))throw new HttpError(409,"ticket_tags_locked","Tags cannot be changed on a closed or converted ticket.");
 if(!input.canManageAny&&ticket.assignedAgentPrincipalId!==input.actorPrincipalId)throw new HttpError(403,"ticket_assignment_required","Only the assigned agent or an elevated support user can change ticket tags.");
 if(ids.length){const q=ids.map(()=>"?").join(",");const found=input.organizationId
  ? await db.prepare("SELECT COUNT(*) AS total FROM support_organization_ticket_tags WHERE organization_id=? AND status='active' AND tag_id IN ("+q+")").bind(input.organizationId,...ids).first<{total:number}>()
  : await db.prepare("SELECT COUNT(*) AS total FROM support_ticket_tags WHERE status='active' AND tag_id IN ("+q+")").bind(...ids).first<{total:number}>();
  if(Number(found?.total??0)!==ids.length)throw new HttpError(400,"ticket_tag_invalid","One or more selected tags are unavailable.");}
 const at=now.toISOString(),audit=crypto.randomUUID(),event=crypto.randomUUID(),key="ticket.tags_changed:"+input.ticketId+":"+event,payload=JSON.stringify({ticket_id:input.ticketId,tag_ids:ids,changed_by_principal_id:input.actorPrincipalId});
 const tenant=input.organizationId!==undefined;
 const gate=tenant
  ? "EXISTS (SELECT 1 FROM support_tickets t WHERE t.ticket_id=? AND t.organization_id=? AND t.status NOT IN ('closed','archived','converted') AND (?=1 OR t.assigned_agent_principal_id=?))"
  : "EXISTS (SELECT 1 FROM support_tickets t WHERE t.ticket_id=? AND t.organization_id IS NULL AND t.status NOT IN ('closed','archived','converted') AND (?=1 OR t.assigned_agent_principal_id=?))";
 const auth=tenant?[input.ticketId,input.organizationId,input.canManageAny?1:0,input.actorPrincipalId]:[input.ticketId,input.canManageAny?1:0,input.actorPrincipalId];
 const linkTable=tenant?"support_organization_ticket_tag_links":"support_ticket_tag_links";
 const tagTable=tenant?"support_organization_ticket_tags":"support_ticket_tags";
 const statements:D1PreparedStatement[]=[
  db.prepare("UPDATE support_tickets SET updated_at=updated_at WHERE "+gate).bind(...auth),
  db.prepare("DELETE FROM "+linkTable+" WHERE ticket_id=? "+(tenant?"AND organization_id=? ":"")+"AND "+gate).bind(...(tenant?[input.ticketId,input.organizationId,...auth]:[input.ticketId,...auth])),
  ...ids.map(id=>db.prepare(tenant
   ? "INSERT INTO support_organization_ticket_tag_links (organization_id,ticket_id,tag_id,assigned_by_principal_id,created_at) SELECT ?,?,?,?,? WHERE "+gate
   : "INSERT INTO support_ticket_tag_links (ticket_id,tag_id,assigned_by_principal_id,created_at) SELECT ?,?,?,? WHERE "+gate)
   .bind(...(tenant?[input.organizationId,input.ticketId,id,input.actorPrincipalId,at,...auth]:[input.ticketId,id,input.actorPrincipalId,at,...auth]))),
  db.prepare("INSERT INTO support_audit_events (audit_event_id,actor_principal_id,target_type,target_id,action,details_json,created_at) SELECT ?,?,'ticket',?,'ticket.tags_changed',?,? WHERE "+gate).bind(audit,input.actorPrincipalId,input.ticketId,payload,at,...auth),
  db.prepare("INSERT INTO support_outbox (event_id,aggregate_type,aggregate_id,event_type,event_key,payload_json,status,attempts,available_at,created_at) SELECT ?,'ticket',?,'ticket.tags_changed',?,?,'pending',0,?,? WHERE "+gate).bind(event,input.ticketId,key,payload,at,at,...auth)
 ];
 const results=await db.batch(statements);if(results.some(x=>!x.success))throw new HttpError(503,"ticket_tags_update_failed","Ticket tags could not be updated.");
 if((results[0].meta.changes??0)!==1)throw new HttpError(409,"ticket_tags_conflict","The ticket changed before tags could be saved. Refresh and try again.");
 return {ticketId:input.ticketId,tags:await getSupportTicketTags(db,input.ticketId,input.organizationId),updatedAt:at};
}
