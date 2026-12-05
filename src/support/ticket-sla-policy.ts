import { HttpError } from "../http/errors";\nimport { addSupportBusinessMinutes } from "./ticket-sla-calendar";\nimport { getSupportBusinessHours } from "./ticket-sla-calendar-policy";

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
 const now=(input.now??new Date()).toISOString();
 const statements=normalized.map(target=>database.prepare("UPDATE support_ticket_sla_policy SET first_response_minutes=?,resolution_minutes=?,version=version+1,updated_by_principal_id=?,updated_at=? WHERE priority=?").bind(target.firstResponseMinutes,target.resolutionMinutes,input.actorPrincipalId,now,target.priority));
 statements.push(database.prepare("INSERT INTO support_audit_events (audit_event_id,actor_principal_id,target_type,target_id,action,details_json,created_at) VALUES (lower(hex(randomblob(16))),?,'sla_policy','priority_targets','sla_policy.updated',?,?)").bind(input.actorPrincipalId,JSON.stringify({targets:normalized}),now));
 const results=await database.batch(statements);
 if(results.some(result=>!result.success))throw new HttpError(503,"sla_policy_update_failed","SLA policy could not be saved.");
 return getSupportSlaPolicy(database);
}
export async function readTicketSlaDeadlineSnapshot(database:D1Database,priority:SupportSlaPriority,createdAt:string) {
 const policy=await database.prepare("SELECT first_response_minutes AS firstResponseMinutes,resolution_minutes AS resolutionMinutes,version FROM support_ticket_sla_policy WHERE priority=? LIMIT 1").bind(priority).first<{firstResponseMinutes:number;resolutionMinutes:number;version:number}>();
 if(!policy)throw new HttpError(503,"sla_policy_missing","The SLA target for this priority is not configured.");
 const start=Date.parse(createdAt);if(!Number.isFinite(start))throw new HttpError(400,"invalid_ticket_timestamp","The ticket creation timestamp is invalid.");
 const hours=await getSupportBusinessHours(database);\n return {firstResponseDueAt:addSupportBusinessMinutes(createdAt,policy.firstResponseMinutes,hours),resolutionDueAt:addSupportBusinessMinutes(createdAt,policy.resolutionMinutes,hours),slaPolicyVersion:policy.version};
}
