import { HttpError } from "../http/errors";
import { addSupportBusinessMinutes } from "./ticket-sla-calendar";
import { getSupportBusinessHours } from "./ticket-sla-calendar-policy";

export const SUPPORT_SLA_PRIORITIES = ["low","normal","high","urgent"] as const;
export type SupportSlaPriority = typeof SUPPORT_SLA_PRIORITIES[number];
export interface SupportSlaTarget { priority: SupportSlaPriority; firstResponseMinutes: number; resolutionMinutes: number; version: number; updatedAt: string; updatedByPrincipalId: string | null }
export const DEFAULT_SUPPORT_SLA_TARGETS: Array<{priority:SupportSlaPriority;firstResponseMinutes:number;resolutionMinutes:number}> = [
 {priority:"low",firstResponseMinutes:480,resolutionMinutes:4320},
 {priority:"normal",firstResponseMinutes:240,resolutionMinutes:1440},
 {priority:"high",firstResponseMinutes:60,resolutionMinutes:480},
 {priority:"urgent",firstResponseMinutes:15,resolutionMinutes:240},
];
function validateMinutes(value:unknown,min:number,max:number,label:string):number {
 if(typeof value!=="number"||!Number.isInteger(value)||value<min||value>max)throw new HttpError(400,"invalid_sla_target",label+" must be a whole number between "+min+" and "+max+" minutes.");
 return value;
}
export async function getSupportSlaPolicy(database:D1Database):Promise<SupportSlaTarget[]> {
 const result=await database.prepare("SELECT priority,first_response_minutes AS firstResponseMinutes,resolution_minutes AS resolutionMinutes,version,updated_at AS updatedAt,updated_by_principal_id AS updatedByPrincipalId FROM support_ticket_sla_policy ORDER BY CASE priority WHEN 'urgent' THEN 1 WHEN 'high' THEN 2 WHEN 'normal' THEN 3 ELSE 4 END").all<SupportSlaTarget>();
 if(!result.success)throw new HttpError(503,"sla_policy_unavailable","SLA policy could not be loaded.");
 return result.results;
}
export async function updateSupportSlaPolicy(database:D1Database,input:{targets:Array<{priority:string;firstResponseMinutes:number;resolutionMinutes:number}>;actorPrincipalId:string;now?:Date}):Promise<SupportSlaTarget[]> {
 if(!Array.isArray(input.targets)||input.targets.length!==4)throw new HttpError(400,"sla_targets_required","Provide one SLA target for each priority.");
 const seen=new Set<string>();const normalized=input.targets.map(target=>{
  if(!SUPPORT_SLA_PRIORITIES.includes(target.priority as SupportSlaPriority)||seen.has(target.priority))throw new HttpError(400,"invalid_sla_priority","Each priority must appear exactly once.");
  seen.add(target.priority);
  return {priority:target.priority,firstResponseMinutes:validateMinutes(target.firstResponseMinutes,1,10080,"First-response target"),resolutionMinutes:validateMinutes(target.resolutionMinutes,1,43200,"Resolution target")};
 });
 if(seen.size!==4)throw new HttpError(400,"sla_targets_required","Provide one SLA target for each priority.");
 const previousTargets=await getSupportSlaPolicy(database);
 const now=(input.now??new Date()).toISOString();
 const statements=normalized.map(target=>database.prepare("UPDATE support_ticket_sla_policy SET first_response_minutes=?,resolution_minutes=?,version=version+1,updated_by_principal_id=?,updated_at=? WHERE priority=?").bind(target.firstResponseMinutes,target.resolutionMinutes,input.actorPrincipalId,now,target.priority));
 statements.push(database.prepare("INSERT INTO support_audit_events (audit_event_id,actor_principal_id,target_type,target_id,action,details_json,created_at) VALUES (lower(hex(randomblob(16))),?,'sla_policy','priority_targets','sla_policy.updated',?,?)").bind(input.actorPrincipalId,JSON.stringify({previousTargets:previousTargets.map(({priority,firstResponseMinutes,resolutionMinutes,version})=>({priority,firstResponseMinutes,resolutionMinutes,version})),targets:normalized}),now));
 const results=await database.batch(statements);
 if(results.some(result=>!result.success))throw new HttpError(503,"sla_policy_update_failed","SLA policy could not be saved.");
 return getSupportSlaPolicy(database);
}
export async function readTicketSlaDeadlineSnapshot(database:D1Database,priority:SupportSlaPriority,createdAt:string) {
 const policy=await database.prepare("SELECT first_response_minutes AS firstResponseMinutes,resolution_minutes AS resolutionMinutes,version FROM support_ticket_sla_policy WHERE priority=? LIMIT 1").bind(priority).first<{firstResponseMinutes:number;resolutionMinutes:number;version:number}>();
 if(!policy)throw new HttpError(503,"sla_policy_missing","The SLA target for this priority is not configured.");
 const start=Date.parse(createdAt);if(!Number.isFinite(start))throw new HttpError(400,"invalid_ticket_timestamp","The ticket creation timestamp is invalid.");
 const hours=await getSupportBusinessHours(database);
 return {firstResponseDueAt:addSupportBusinessMinutes(createdAt,policy.firstResponseMinutes,hours),resolutionDueAt:addSupportBusinessMinutes(createdAt,policy.resolutionMinutes,hours),slaPolicyVersion:policy.version};
}


export async function getSupportSlaPolicyHistory(database:D1Database,limit=50){
 const bounded=Math.max(1,Math.min(100,Math.trunc(limit)||50));
 const [events,impact]=await Promise.all([
  database.prepare("SELECT e.audit_event_id AS eventId,e.actor_principal_id AS actorPrincipalId,COALESCE(p.display_name,e.actor_principal_id,'System') AS actorName,e.details_json AS detailsJson,e.created_at AS createdAt FROM support_audit_events e LEFT JOIN support_principals p ON p.principal_id=e.actor_principal_id WHERE e.target_type='sla_policy' AND e.action='sla_policy.updated' ORDER BY e.created_at DESC,e.audit_event_id DESC LIMIT ?").bind(bounded).all<{eventId:string;actorPrincipalId:string|null;actorName:string;detailsJson:string;createdAt:string}>(),
  database.prepare("SELECT t.priority,COUNT(*) AS affectedTickets,MIN(t.sla_policy_version) AS oldestAppliedVersion,MAX(p.version) AS currentVersion FROM support_tickets t JOIN support_ticket_sla_policy p ON p.priority=t.priority WHERE t.status NOT IN ('closed','archived','converted') AND t.sla_policy_version<p.version GROUP BY t.priority ORDER BY CASE t.priority WHEN 'urgent' THEN 1 WHEN 'high' THEN 2 WHEN 'normal' THEN 3 ELSE 4 END").all<{priority:string;affectedTickets:number;oldestAppliedVersion:number;currentVersion:number}>()
 ]);
 if(!events.success||!impact.success)throw new HttpError(503,"sla_policy_history_unavailable","SLA policy history could not be loaded.");
 const history=events.results.map(event=>{let details:{targets?:unknown;previousTargets?:unknown}={};try{details=JSON.parse(event.detailsJson)||{};}catch{}return {eventId:event.eventId,actorPrincipalId:event.actorPrincipalId,actorName:event.actorName,previousTargets:Array.isArray(details.previousTargets)?details.previousTargets:[],targets:Array.isArray(details.targets)?details.targets:[],createdAt:event.createdAt};});
 return {history,impact:{totalAffectedTickets:impact.results.reduce((sum,row)=>sum+Number(row.affectedTickets||0),0),byPriority:impact.results}};
}
