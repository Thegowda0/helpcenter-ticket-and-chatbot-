import { HttpError } from "../http/errors";

export interface ReopenedSupportTicket {
  ticketId: string;
  status: "active";
  reopenedAt: string;
}

/** Reopen a closed ticket and restore its linked human conversation atomically. */
export async function reopenSupportTicket(
  database: D1Database,
  input: { ticketId: string; actorPrincipalId: string; canReopenAny: boolean; organizationId?: string },
  now = new Date(),
): Promise<ReopenedSupportTicket> {
  const reopenedAt = now.toISOString();
  const results = await database.batch([
    database.prepare(
      `UPDATE support_tickets
          SET status='active', resolved_at=NULL, closed_at=NULL, closed_by_principal_id=NULL,
              last_activity_at=?, updated_at=?
        WHERE ticket_id=? AND status='closed'
          AND (assigned_agent_principal_id=? OR closed_by_principal_id=? OR ?=1)
          AND organization_id IS ?`,
    ).bind(reopenedAt, reopenedAt, input.ticketId, input.actorPrincipalId,
      input.actorPrincipalId, input.canReopenAny ? 1 : 0, input.organizationId ?? null),
    database.prepare(
      `UPDATE support_conversations SET status='active',updated_at=?
        WHERE conversation_id=(SELECT human_conversation_id FROM support_tickets
          WHERE ticket_id=? AND status='active' AND updated_at=?)
          AND status='closed'`,
    ).bind(reopenedAt, input.ticketId, reopenedAt),
    // Reopen access only for the ticket customer and its current assignee.
    // Historical agents/supervisors detached at closure must not regain access.
    database.prepare(
      `INSERT INTO support_conversation_participants
        (conversation_id,principal_id,participant_role,joined_at,left_at)
       SELECT human_conversation_id,customer_principal_id,'customer',?,NULL
         FROM support_tickets
        WHERE ticket_id=? AND status='active' AND updated_at=?
          AND human_conversation_id IS NOT NULL AND customer_principal_id IS NOT NULL
       ON CONFLICT(conversation_id,principal_id) DO UPDATE SET
         participant_role='customer',joined_at=excluded.joined_at,left_at=NULL`,
    ).bind(reopenedAt, input.ticketId, reopenedAt),
    database.prepare(
      `INSERT INTO support_conversation_participants
        (conversation_id,principal_id,participant_role,joined_at,left_at)
       SELECT t.human_conversation_id,t.assigned_agent_principal_id,
              CASE WHEN EXISTS (
                SELECT 1 FROM principal_roles r
                 WHERE r.principal_id=t.assigned_agent_principal_id
                   AND r.revoked_at IS NULL AND r.role IN ('supervisor','admin')
              ) THEN 'supervisor' ELSE 'agent' END,?,NULL
         FROM support_tickets t
        WHERE t.ticket_id=? AND t.status='active' AND t.updated_at=?
          AND t.human_conversation_id IS NOT NULL AND t.assigned_agent_principal_id IS NOT NULL
       ON CONFLICT(conversation_id,principal_id) DO UPDATE SET
         participant_role=excluded.participant_role,joined_at=excluded.joined_at,left_at=NULL`,
    ).bind(reopenedAt, input.ticketId, reopenedAt),
    database.prepare(
      `INSERT INTO support_audit_events
        (audit_event_id,actor_principal_id,target_type,target_id,action,details_json,created_at)
        SELECT ?,?,'ticket',?,'ticket.reopened',?,?
        WHERE EXISTS (SELECT 1 FROM support_tickets WHERE ticket_id=? AND status='active' AND updated_at=?)`,
    ).bind(crypto.randomUUID(), input.actorPrincipalId, input.ticketId,
      JSON.stringify({ ticket_id: input.ticketId }), reopenedAt, input.ticketId, reopenedAt),
    database.prepare(
      `INSERT INTO support_outbox
        (event_id,aggregate_type,aggregate_id,event_type,event_key,payload_json,status,attempts,available_at,created_at)
        SELECT ?,'ticket',ticket_id,'ticket.reopened',?,json_object(
          'ticket_id',ticket_id,'conversation_id',human_conversation_id,
          'assigned_agent_principal_id',assigned_agent_principal_id,
          'reopened_by_principal_id',?
        ),'pending',0,?,?
        FROM support_tickets WHERE ticket_id=? AND status='active' AND updated_at=?
        ON CONFLICT(event_key) DO NOTHING`,
    ).bind(crypto.randomUUID(), "ticket.reopened:" + input.ticketId + ":" + reopenedAt,
      input.actorPrincipalId, reopenedAt, reopenedAt, input.ticketId, reopenedAt),
  ]);
  if (results.some((result) => !result.success)) {
    throw new HttpError(503, "ticket_reopen_failed", "The ticket could not be reopened completely.");
  }
  if ((results[0].meta.changes ?? 0) !== 1) {
    throw new HttpError(409, "ticket_not_reopenable", "The ticket is not closed or you are not allowed to reopen it.");
  }
  return { ticketId: input.ticketId, status: "active", reopenedAt };
}
