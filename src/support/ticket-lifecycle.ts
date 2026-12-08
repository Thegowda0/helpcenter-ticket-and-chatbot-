import { HttpError } from "../http/errors";

export interface ClosedSupportTicket {
  ticketId: string;
  status: "closed";
  closedAt: string;
}

export async function closeSupportTicket(
  database: D1Database,
  input: { ticketId: string; actorPrincipalId: string; canCloseAny: boolean; organizationId?: string },
  now = new Date(),
): Promise<ClosedSupportTicket> {
  const closedAt = now.toISOString();
  const results = await database.batch([
    database.prepare(
      `UPDATE support_tickets SET status='closed', closed_at=?,
          resolved_at=COALESCE(resolved_at,?), closed_by_principal_id=?, updated_at=?
        WHERE ticket_id=? AND status NOT IN ('closed','archived','converted')
          AND (assigned_agent_principal_id=? OR ?=1)
          AND organization_id IS ?`,
    ).bind(closedAt, closedAt, input.actorPrincipalId, closedAt, input.ticketId,
      input.actorPrincipalId, input.canCloseAny ? 1 : 0, input.organizationId ?? null),
    database.prepare(
      `UPDATE support_conversations SET status='closed',updated_at=?
        WHERE conversation_id=(SELECT human_conversation_id FROM support_tickets
          WHERE ticket_id=? AND status='closed' AND closed_at=?)
          AND status IN ('active','paused')`,
    ).bind(closedAt, input.ticketId, closedAt),
    database.prepare(
      `UPDATE support_conversation_participants SET left_at=?
        WHERE conversation_id=(SELECT human_conversation_id FROM support_tickets
          WHERE ticket_id=? AND status='closed' AND closed_at=?) AND left_at IS NULL`,
    ).bind(closedAt, input.ticketId, closedAt),
    database.prepare(
      `INSERT INTO support_audit_events
        (audit_event_id,actor_principal_id,target_type,target_id,action,details_json,created_at)
        SELECT ?,?,'ticket',?,'ticket.closed',?,?
        WHERE EXISTS (SELECT 1 FROM support_tickets WHERE ticket_id=? AND status='closed' AND closed_at=?)`,
    ).bind(crypto.randomUUID(), input.actorPrincipalId, input.ticketId,
      JSON.stringify({ ticket_id: input.ticketId }), closedAt, input.ticketId, closedAt),
    database.prepare(
      `INSERT INTO support_outbox
        (event_id,aggregate_type,aggregate_id,event_type,event_key,payload_json,status,attempts,available_at,created_at)
        SELECT ?,'ticket',ticket_id,'ticket.closed',?,json_object(
          'ticket_id',ticket_id,'conversation_id',human_conversation_id,
          'closed_by_principal_id',closed_by_principal_id,
          'assigned_agent_principal_id',assigned_agent_principal_id
        ),'pending',0,?,?
        FROM support_tickets WHERE ticket_id=? AND status='closed' AND closed_at=?
        ON CONFLICT(event_key) DO NOTHING`,
    ).bind(crypto.randomUUID(), "ticket.closed:" + input.ticketId + ":" + closedAt,
      closedAt, closedAt, input.ticketId, closedAt),
  ]);
  if (results.some((result) => !result.success)) {
    throw new HttpError(503, "ticket_close_failed", "The ticket could not be closed completely.");
  }
  if ((results[0].meta.changes ?? 0) !== 1) {
    throw new HttpError(409, "ticket_not_closable", "The ticket is already closed or is not assigned to you.");
  }
  return { ticketId: input.ticketId, status: "closed", closedAt };
}
