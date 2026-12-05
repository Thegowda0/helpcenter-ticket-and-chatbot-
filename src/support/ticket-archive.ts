import { HttpError } from "../http/errors";

export interface ArchivedSupportTicket {
  ticketId: string;
  status: "archived";
  archivedAt: string;
}

/** Archive only a closed ticket; its transcript and closure metadata remain intact. */
export async function archiveSupportTicket(
  database: D1Database,
  input: { ticketId: string; actorPrincipalId: string },
  now = new Date(),
): Promise<ArchivedSupportTicket> {
  const archivedAt = now.toISOString();
  const results = await database.batch([
    database.prepare(
      `UPDATE support_tickets
          SET status='archived', updated_at=?
        WHERE ticket_id=? AND status='closed'`,
    ).bind(archivedAt, input.ticketId),
    database.prepare(
      `INSERT INTO support_audit_events
        (audit_event_id,actor_principal_id,target_type,target_id,action,details_json,request_id,created_at)
       SELECT ?,?,'ticket',?,'ticket.archived',?,NULL,?
        WHERE EXISTS (SELECT 1 FROM support_tickets WHERE ticket_id=? AND status='archived' AND updated_at=?)`,
    ).bind(crypto.randomUUID(), input.actorPrincipalId, input.ticketId,
      JSON.stringify({ ticket_id: input.ticketId, archived_at: archivedAt }), archivedAt,
      input.ticketId, archivedAt),
    database.prepare(
      `INSERT INTO support_outbox
        (event_id,aggregate_type,aggregate_id,event_type,event_key,payload_json,status,attempts,available_at,created_at)
       SELECT ?,'ticket',ticket_id,'ticket.archived',?,json_object(
         'ticket_id',ticket_id,'conversation_id',human_conversation_id,
         'assigned_agent_principal_id',assigned_agent_principal_id,
         'archived_by_principal_id',?
       ),'pending',0,?,?
        FROM support_tickets WHERE ticket_id=? AND status='archived' AND updated_at=?
       ON CONFLICT(event_key) DO NOTHING`,
    ).bind(crypto.randomUUID(), "ticket.archived:" + input.ticketId + ":" + archivedAt,
      input.actorPrincipalId, archivedAt, archivedAt, input.ticketId, archivedAt),
  ]);
  if (results.some(result => !result.success)) {
    throw new HttpError(503, "ticket_archive_failed", "The ticket could not be archived completely.");
  }
  if ((results[0].meta.changes ?? 0) !== 1) {
    throw new HttpError(409, "ticket_not_archivable", "Only a closed ticket can be archived.");
  }
  return { ticketId: input.ticketId, status: "archived", archivedAt };
}
