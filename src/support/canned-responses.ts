import { HttpError } from "../http/errors";
function validate(input:{title:unknown;category:unknown;body:unknown}){
 if(typeof input.title!=="string"||input.title.trim().length<3||input.title.trim().length>100)throw new HttpError(400,"canned_response_title_invalid","Title must contain 3 to 100 characters.");
 const category=input.category===undefined?"General":input.category;
 if(typeof category!=="string"||!category.trim()||category.trim().length>60)throw new HttpError(400,"canned_response_category_invalid","Category must contain 1 to 60 characters.");
 if(typeof input.body!=="string"||!input.body.trim()||input.body.length>4000)throw new HttpError(400,"canned_response_body_invalid","Response text must contain 1 to 4,000 characters.");
 return {title:input.title.trim(),category:category.trim(),body:input.body.trim()};
}
export async function listSupportCannedResponses(db:D1Database,includeArchived=false){
 const r=await db.prepare("SELECT response_id AS responseId,title,category,body,status,version,created_at AS createdAt,updated_at AS updatedAt FROM support_canned_responses WHERE (?=1 OR status='active') ORDER BY category COLLATE NOCASE,title COLLATE NOCASE").bind(includeArchived?1:0).all();
 if(!r.success)throw new HttpError(503,"canned_responses_unavailable","Saved replies could not be loaded.");return r.results;
}
export async function createSupportCannedResponse(db:D1Database,input:{title:unknown;category?:unknown;body:unknown;actorPrincipalId:string},now=new Date()){
 const v=validate({title:input.title,category:input.category,body:input.body}),at=now.toISOString(),id=crypto.randomUUID();
 const r=await db.batch([
  db.prepare("INSERT INTO support_canned_responses(response_id,title,category,body,status,version,created_by_principal_id,updated_by_principal_id,created_at,updated_at) VALUES (?,?,?,?,'active',1,?,?,?,?)").bind(id,v.title,v.category,v.body,input.actorPrincipalId,input.actorPrincipalId,at,at),
  db.prepare("INSERT INTO support_audit_events(audit_event_id,actor_principal_id,target_type,target_id,action,details_json,created_at) VALUES (?,?, 'canned_response', ?, 'canned_response.created', ?, ?)").bind(crypto.randomUUID(),input.actorPrincipalId,id,JSON.stringify({title:v.title,category:v.category}),at)
 ]);
 if(r.some(x=>!x.success))throw new HttpError(503,"canned_response_create_failed","Saved reply could not be created.");return {responseId:id,...v,status:"active",version:1,createdAt:at,updatedAt:at};
}
export async function updateSupportCannedResponse(db:D1Database,input:{responseId:string;title:unknown;category:unknown;body:unknown;expectedVersion:unknown;actorPrincipalId:string},now=new Date()){
 const v=validate({title:input.title,category:input.category,body:input.body});
 if(typeof input.expectedVersion!=="number"||!Number.isInteger(input.expectedVersion)||input.expectedVersion<1)throw new HttpError(400,"canned_response_version_required","A valid response version is required.");
 const at=now.toISOString(),r=await db.batch([
  db.prepare("UPDATE support_canned_responses SET title=?,category=?,body=?,version=version+1,updated_by_principal_id=?,updated_at=? WHERE response_id=? AND version=? AND status='active'").bind(v.title,v.category,v.body,input.actorPrincipalId,at,input.responseId,input.expectedVersion),
  db.prepare("INSERT INTO support_audit_events(audit_event_id,actor_principal_id,target_type,target_id,action,details_json,created_at) SELECT ?,?,'canned_response',?,'canned_response.updated',?,? WHERE changes()=1").bind(crypto.randomUUID(),input.actorPrincipalId,input.responseId,JSON.stringify({title:v.title,category:v.category}),at)
 ]);
 if(r.some(x=>!x.success))throw new HttpError(503,"canned_response_update_failed","Saved reply could not be updated.");
 if((r[0].meta.changes??0)!==1){const exists=await db.prepare("SELECT response_id FROM support_canned_responses WHERE response_id=?").bind(input.responseId).first();if(!exists)throw new HttpError(404,"canned_response_not_found","Saved reply not found.");throw new HttpError(409,"canned_response_version_conflict","Saved reply changed. Refresh before editing.");}
 return {responseId:input.responseId,...v,version:input.expectedVersion+1,updatedAt:at};
}
export async function archiveSupportCannedResponse(db:D1Database,id:string,actor:string,now=new Date()){
 const at=now.toISOString(),r=await db.batch([
  db.prepare("UPDATE support_canned_responses SET status='archived',version=version+1,updated_by_principal_id=?,updated_at=? WHERE response_id=? AND status='active'").bind(actor,at,id),
  db.prepare("INSERT INTO support_audit_events(audit_event_id,actor_principal_id,target_type,target_id,action,details_json,created_at) SELECT ?,?,'canned_response',?,'canned_response.archived','{}',? WHERE changes()=1").bind(crypto.randomUUID(),actor,id,at)
 ]);
 if(r.some(x=>!x.success))throw new HttpError(503,"canned_response_archive_failed","Saved reply could not be archived.");
 if((r[0].meta.changes??0)!==1)throw new HttpError(404,"canned_response_not_found","Active saved reply not found.");return {responseId:id,status:"archived",updatedAt:at};
}
