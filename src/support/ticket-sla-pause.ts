import { HttpError } from "../http/errors";

export interface TicketSlaPauseState { ticketId:string; status:string; pausedAt:string|null; pausedTotalSeconds:number; resolutionDueAt:string|null }

export async function setSupportTicketSlaPause(database:D1Database,input:{ticketId:string;actorPrincipalId:string;paused:boolean;now?:Date}):Promise<TicketSlaPauseState>{
 const now=(input.now??new Date()).toISOString();
 const ticket=await database.prepare("SELECT ticket_id AS ticketId,status,sla_paused_at AS pausedAt,sla_paused_total_seconds AS pausedTotalSeconds,resolution_due_at AS resolutionDueAt,first_response_at AS firstResponseAt FROM support_tickets WHERE ticket_id=? LIMIT 1").bind(input.ticketId).first<TicketSlaPauseState&{firstResponseAt:string|null}>();
 if(!ticket)throw new HttpError(404,"ticket_not_found","The support ticket was not found.");
 if(input.paused){
  if(ticket.status==="waiting_customer"&&ticket.pausedAt)return ticket;
  if(ticket.status!=="active"||!ticket.firstResponseAt)throw new HttpError(409,"ticket_not_ready_for_customer_wait","Only an active ticket with a recorded first agent response can be moved to waiting for the customer.");
  const results=await database.batch([
   database.prepare("UPDATE support_tickets SET status='waiting_customer',sla_paused_at=?,updated_at=? WHERE ticket_id=? AND status='active' AND first_response_at IS NOT NULL AND sla_paused_at IS NULL").bind(now,now,input.ticketId),
   database.prepare("INSERT INTO support_audit_events (audit_event_id,actor_principal_id,target_type,target_id,action,details_json,created_at) SELECT ?,?,'ticket',?,'ticket.sla_paused',?,? WHERE EXISTS(SELECT 1 FROM support_tickets WHERE ticket_id=? AND status='waiting_customer' AND sla_paused_at=?)").bind(crypto.randomUUID(),input.actorPrincipalId,input.ticketId,JSON.stringify({pausedAt:now,reason:"waiting_customer"}),now,input.ticketId,now)
  ]);
  if(results.some(r=>!r.success))throw new HttpError(503,"ticket_sla_pause_failed","The ticket SLA could not be paused.");
  if((results[0].meta.changes??0)!==1)throw new HttpError(409,"ticket_sla_state_changed","The ticket SLA state changed; refresh and try again.");
 }else{
  if(ticket.status==="active"&&!ticket.pausedAt)return ticket;
  if(ticket.status!=="waiting_customer"||!ticket.pausedAt)throw new HttpError(409,"ticket_not_waiting_customer","The ticket is not currently waiting for the customer.");
  const elapsed=Math.max(0,Math.floor((Date.parse(now)-Date.parse(ticket.pausedAt))/1000));
  if(!Number.isFinite(elapsed))throw new HttpError(409,"invalid_sla_pause_timestamp","The stored SLA pause timestamp is invalid.");
  const results=await database.batch([
   database.prepare("UPDATE support_tickets SET status='active',sla_paused_total_seconds=sla_paused_total_seconds+?,resolution_due_at=CASE WHEN resolution_due_at IS NULL THEN NULL ELSE strftime('%Y-%m-%dT%H:%M:%fZ',julianday(resolution_due_at)+(?/86400.0)) END,sla_paused_at=NULL,updated_at=? WHERE ticket_id=? AND status='waiting_customer' AND sla_paused_at=?").bind(elapsed,elapsed,now,input.ticketId,ticket.pausedAt),
   database.prepare("INSERT INTO support_audit_events (audit_event_id,actor_principal_id,target_type,target_id,action,details_json,created_at) SELECT ?,?,'ticket',?,'ticket.sla_resumed',?,? WHERE EXISTS(SELECT 1 FROM support_tickets WHERE ticket_id=? AND status='active' AND sla_paused_at IS NULL AND updated_at=?)").bind(crypto.randomUUID(),input.actorPrincipalId,input.ticketId,JSON.stringify({resumedAt:now,pausedAt:ticket.pausedAt,pausedSeconds:elapsed}),now,input.ticketId,now)
  ]);
  if(results.some(r=>!r.success))throw new HttpError(503,"ticket_sla_resume_failed","The ticket SLA could not be resumed.");
  if((results[0].meta.changes??0)!==1)throw new HttpError(409,"ticket_sla_state_changed","The ticket SLA state changed; refresh and try again.");
 }
 const updated=await database.prepare("SELECT ticket_id AS ticketId,status,sla_paused_at AS pausedAt,sla_paused_total_seconds AS pausedTotalSeconds,resolution_due_at AS resolutionDueAt FROM support_tickets WHERE ticket_id=?").bind(input.ticketId).first<TicketSlaPauseState>();
 if(!updated)throw new HttpError(503,"ticket_sla_state_unavailable","The updated SLA state could not be loaded.");
 return updated;
}