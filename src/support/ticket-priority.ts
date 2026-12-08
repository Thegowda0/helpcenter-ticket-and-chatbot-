import { HttpError } from "../http/errors";

export const SUPPORT_TICKET_PRIORITIES = ["low","normal","high","urgent"] as const;
export type SupportTicketPriority = typeof SUPPORT_TICKET_PRIORITIES[number];

export async function updateSupportTicketPriority(
  database: D1Database,
  input: {
    ticketId: string;
    organizationId?: string | null;
    priority: SupportTicketPriority;
    actorPrincipalId: string;
    canUpdateAny: boolean;
  },
  now = new Date(),
) {
  if (!SUPPORT_TICKET_PRIORITIES.includes(input.priority)) {
    throw new HttpError(400, "invalid_ticket_priority", "Choose low, normal, high or urgent priority.");
  }
  const ticket = await database.prepare(`
    SELECT ticket_id AS ticketId,assigned_agent_principal_id AS assignedAgentPrincipalId,
      priority,status FROM support_tickets WHERE ticket_id=? AND ((? IS NULL AND organization_id IS NULL) OR organization_id=?) LIMIT 1
  `).bind(input.ticketId,input.organizationId??null,input.organizationId??null).first<{ticketId:string;assignedAgentPrincipalId:string|null;priority:SupportTicketPriority;status:string}>();
  if (!ticket) throw new HttpError(404, "ticket_not_found", "The ticket was not found.");
  if (["closed","archived","converted"].includes(ticket.status)) {
    throw new HttpError(409, "ticket_priority_locked", "Priority cannot be changed on a closed or converted ticket.");
  }
  if (!input.canUpdateAny && ticket.assignedAgentPrincipalId !== input.actorPrincipalId) {
    throw new HttpError(403, "ticket_assignment_required", "Only the assigned agent or an elevated support user can change ticket priority.");
  }
  if (ticket.priority === input.priority) {
    return {ticketId:input.ticketId,previousPriority:ticket.priority,priority:ticket.priority,updatedAt:null,unchanged:true};
  }

  const updatedAt=now.toISOString();
  const eventId=crypto.randomUUID();
  const auditId=crypto.randomUUID();
  const eventKey="ticket.priority_changed:"+input.ticketId+":"+eventId;
  const payload=JSON.stringify({
    ticket_id:input.ticketId,organization_id:input.organizationId??null,
    previous_priority:ticket.priority,priority:input.priority,
    changed_by_principal_id:input.actorPrincipalId,
  });
  const results=await database.batch([
    database.prepare(`
      UPDATE support_tickets SET priority=?,updated_at=?
       WHERE ticket_id=? AND ((? IS NULL AND organization_id IS NULL) OR organization_id=?) AND priority=? AND assigned_agent_principal_id IS ?
         AND status NOT IN ('closed','archived','converted')
         AND (?=1 OR assigned_agent_principal_id=?)
    `).bind(input.priority,updatedAt,input.ticketId,input.organizationId??null,input.organizationId??null,ticket.priority,
      ticket.assignedAgentPrincipalId,input.canUpdateAny?1:0,input.actorPrincipalId),
    database.prepare(`
      INSERT INTO support_audit_events
        (audit_event_id,actor_principal_id,target_type,target_id,action,details_json,created_at)
      SELECT ?,?,'ticket',?,'ticket.priority_changed',?,?
       WHERE changes()=1
    `).bind(auditId,input.actorPrincipalId,input.ticketId,payload,updatedAt),
    database.prepare(`
      INSERT INTO support_outbox
        (event_id,aggregate_type,aggregate_id,event_type,event_key,payload_json,status,attempts,available_at,created_at)
      SELECT ?,'ticket',?,'ticket.priority_changed',?,?,'pending',0,?,?
       WHERE changes()=1
      ON CONFLICT(event_key) DO NOTHING
    `).bind(eventId,input.ticketId,eventKey,payload,updatedAt,updatedAt),
  ]);
  if(results.some(result=>!result.success)){
    throw new HttpError(503,"ticket_priority_update_failed","Ticket priority could not be updated.");
  }
  if((results[0].meta.changes??0)!==1){
    throw new HttpError(409,"ticket_priority_conflict","The ticket changed before its priority could be updated. Refresh and try again.");
  }
  return {ticketId:input.ticketId,previousPriority:ticket.priority,priority:input.priority,updatedAt,unchanged:false};
}
