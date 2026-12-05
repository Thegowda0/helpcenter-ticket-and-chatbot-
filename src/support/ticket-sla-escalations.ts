import { HttpError } from "../http/errors";
export interface SupportSlaEscalationPolicy {enabled:boolean;warningMinutes:number;notifyOnBreach:boolean;version:number;updatedAt:string;}
export async function getSupportSlaEscalationPolicy(db:D1Database):Promise<SupportSlaEscalationPolicy>{
 const r=await db.prepare("SELECT enabled,warning_minutes AS warningMinutes,notify_on_breach AS notifyOnBreach,version,updated_at AS updatedAt FROM support_ticket_sla_escalation_policy WHERE singleton_id=1").first<{enabled:number;warningMinutes:number;notifyOnBreach:number;version:number;updatedAt:string}>();
 if(!r)throw new HttpError(503,"sla_escalation_policy_unavailable","SLA escalation policy is not configured.");
 return {enabled:r.enabled===1,warningMinutes:r.warningMinutes,notifyOnBreach:r.notifyOnBreach===1,version:r.version,updatedAt:r.updatedAt};
}
export async function updateSupportSlaEscalationPolicy(db:D1Database,i:{enabled:boolean;warningMinutes:number;notifyOnBreach:boolean;actorPrincipalId:string;now?:Date}){
 if(typeof i.enabled!=="boolean"||typeof i.notifyOnBreach!=="boolean"||!Number.isInteger(i.warningMinutes)||i.warningMinutes<1||i.warningMinutes>10080)throw new HttpError(400,"invalid_sla_escalation_policy","Warning lead time must be 1–10080 minutes and all settings are required.");
 const at=(i.now??new Date()).toISOString(),r=await db.prepare("UPDATE support_ticket_sla_escalation_policy SET enabled=?,warning_minutes=?,notify_on_breach=?,version=version+1,updated_by_principal_id=?,updated_at=? WHERE singleton_id=1").bind(i.enabled?1:0,i.warningMinutes,i.notifyOnBreach?1:0,i.actorPrincipalId,at).run();
 if(!r.success||r.meta.changes!==1)throw new HttpError(503,"sla_escalation_policy_update_failed","SLA escalation policy could not be saved.");
 await db.prepare("INSERT INTO support_audit_events (audit_event_id,actor_principal_id,target_type,target_id,action,details_json,created_at) VALUES (lower(hex(randomblob(16))),?,'sla_escalation_policy','1','sla_escalation_policy.updated',?,?)").bind(i.actorPrincipalId,JSON.stringify({enabled:i.enabled,warning_minutes:i.warningMinutes,notify_on_breach:i.notifyOnBreach}),at).run();
 return getSupportSlaEscalationPolicy(db);
}
export async function processSupportTicketSlaEscalations(db:D1Database,now=new Date(),limit=500){
 const policy=await getSupportSlaEscalationPolicy(db);if(!policy.enabled)return {scanned:0,escalationsCreated:0,disabled:true};
 const at=now.toISOString(),edge=new Date(now.getTime()+policy.warningMinutes*60000).toISOString();
 const rows=await db.prepare("SELECT ticket_id AS ticketId,first_response_due_at AS firstResponseDueAt,resolution_due_at AS resolutionDueAt,assigned_agent_principal_id AS assignedAgentPrincipalId,first_response_at AS firstResponseAt,resolved_at AS resolvedAt FROM support_tickets WHERE status NOT IN ('closed','archived','converted') AND sla_paused_at IS NULL AND ((first_response_due_at IS NOT NULL AND first_response_at IS NULL AND first_response_due_at<=?) OR (resolution_due_at IS NOT NULL AND resolved_at IS NULL AND resolution_due_at<=?)) ORDER BY last_activity_at ASC LIMIT ?").bind(edge,edge,Math.max(1,Math.min(1000,Math.trunc(limit)))).all<{ticketId:string;firstResponseDueAt:string|null;resolutionDueAt:string|null;assignedAgentPrincipalId:string|null;firstResponseAt:string|null;resolvedAt:string|null}>();
 if(!rows.success)throw new HttpError(503,"sla_escalation_scan_failed","SLA escalation scan failed.");let created=0;
 for(const t of rows.results)for(const x of [{metric:"first_response" as const,dueAt:t.firstResponseDueAt,done:!!t.firstResponseAt},{metric:"resolution" as const,dueAt:t.resolutionDueAt,done:!!t.resolvedAt}]){
  if(!x.dueAt||x.done||x.dueAt>edge)continue;const stage=x.dueAt>at?"due_soon":"breached";if(stage==="breached"&&!policy.notifyOnBreach)continue;
  const eventId=crypto.randomUUID(),key=`sla-escalation:${t.ticketId}:${x.metric}:${stage}`,payload=JSON.stringify({ticket_id:t.ticketId,metric:x.metric,stage,due_at:x.dueAt,assigned_agent_principal_id:t.assignedAgentPrincipalId});
  const result=await db.batch([
   db.prepare("INSERT OR IGNORE INTO support_outbox (event_id,aggregate_type,aggregate_id,event_type,event_key,payload_json,status,attempts,available_at,created_at) VALUES (?,'ticket',?,'ticket.sla_escalated',?,?,'pending',0,?,?)").bind(eventId,t.ticketId,key,payload,at,at),
   db.prepare("INSERT OR IGNORE INTO support_ticket_sla_escalations (escalation_id,ticket_id,metric,stage,due_at,triggered_at,assigned_agent_principal_id,outbox_event_id,created_at) VALUES (lower(hex(randomblob(16))),?,?,?,?,?,?,?,?)").bind(t.ticketId,x.metric,stage,x.dueAt,at,t.assignedAgentPrincipalId,eventId,at)
  ]);if(result.every(v=>v.success)&&result[1]?.meta?.changes===1)created++;
 }
 return {scanned:rows.results.length,escalationsCreated:created,disabled:false};
}
export async function listSupportTicketSlaEscalations(db:D1Database,i:{search?:string;limit?:number}={}){
 const q=(i.search??"").trim().slice(0,100),n=Math.max(1,Math.min(100,Math.trunc(i.limit??50)));
 const r=await db.prepare("SELECT e.escalation_id AS escalationId,e.ticket_id AS ticketId,t.ticket_number AS ticketNumber,t.subject,e.metric,e.stage,e.due_at AS dueAt,e.triggered_at AS triggeredAt,e.assigned_agent_principal_id AS assignedAgentPrincipalId,p.display_name AS assignedAgentName,o.status AS notificationStatus FROM support_ticket_sla_escalations e JOIN support_tickets t ON t.ticket_id=e.ticket_id LEFT JOIN support_principals p ON p.principal_id=e.assigned_agent_principal_id LEFT JOIN support_outbox o ON o.event_id=e.outbox_event_id WHERE (?='' OR t.ticket_number LIKE '%'||?||'%' OR t.subject LIKE '%'||?||'%' OR p.display_name LIKE '%'||?||'%') ORDER BY e.triggered_at DESC,e.escalation_id DESC LIMIT ?").bind(q,q,q,q,n).all();
 if(!r.success)throw new HttpError(503,"sla_escalation_history_unavailable","SLA escalation history could not be loaded.");return {items:r.results};
}