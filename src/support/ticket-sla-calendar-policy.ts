import { HttpError } from "../http/errors";
import { DEFAULT_SUPPORT_BUSINESS_HOURS, validateSupportBusinessHours, type SupportBusinessHours } from "./ticket-sla-calendar";

export async function getSupportBusinessHours(database:D1Database):Promise<SupportBusinessHours>{
 let row;\n try { row=await database.prepare("SELECT enabled,timezone,weekdays_json AS weekdaysJson,start_time AS startTime,end_time AS endTime,holidays_json AS holidaysJson FROM support_sla_business_hours WHERE singleton_id=1").first<{enabled:number;timezone:string;weekdaysJson:string;startTime:string;endTime:string;holidaysJson:string}>(); }\n catch(error) { if(error instanceof Error && error.message.includes("no such table")) return {...DEFAULT_SUPPORT_BUSINESS_HOURS}; throw error; }
 if(!row)return {...DEFAULT_SUPPORT_BUSINESS_HOURS};
 try{return validateSupportBusinessHours({enabled:row.enabled===1,timezone:row.timezone,weekdays:JSON.parse(row.weekdaysJson),startTime:row.startTime,endTime:row.endTime,holidays:JSON.parse(row.holidaysJson)});}
 catch(error){if(error instanceof HttpError)throw error;throw new HttpError(503,"business_hours_corrupt","Stored business hours configuration is invalid.");}
}
export async function updateSupportBusinessHours(database:D1Database,input:{hours:SupportBusinessHours;actorPrincipalId:string;now?:Date}):Promise<SupportBusinessHours>{
 const hours=validateSupportBusinessHours(input.hours);const now=(input.now??new Date()).toISOString();
 const result=await database.batch([
  database.prepare("UPDATE support_sla_business_hours SET enabled=?,timezone=?,weekdays_json=?,start_time=?,end_time=?,holidays_json=?,version=version+1,updated_by_principal_id=?,updated_at=? WHERE singleton_id=1")
   .bind(hours.enabled?1:0,hours.timezone,JSON.stringify(hours.weekdays),hours.startTime,hours.endTime,JSON.stringify(hours.holidays),input.actorPrincipalId,now),
  database.prepare("INSERT INTO support_audit_events (audit_event_id,actor_principal_id,target_type,target_id,action,details_json,created_at) VALUES (lower(hex(randomblob(16))),?,'sla_calendar','business_hours','sla_business_hours.updated',?,?)")
   .bind(input.actorPrincipalId,JSON.stringify(hours),now),
 ]);
 if(result.some(item=>!item.success))throw new HttpError(503,"business_hours_update_failed","Business hours could not be saved.");
 return getSupportBusinessHours(database);
}
export { DEFAULT_SUPPORT_BUSINESS_HOURS };
