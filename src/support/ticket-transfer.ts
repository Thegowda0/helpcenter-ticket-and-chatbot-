import { HttpError } from "../http/errors";
import { readAgentPresence } from "./agent-presence";
import { readAgentTicketCapacity } from "./ticket-capacity";

const ID = /^[A-Za-z0-9._:-]{1,128}$/;

export interface TicketTransferResult {
  ticketId: string;
  previousAgentPrincipalId: string | null;
  assignedAgentPrincipalId: string | null;
  assignedAt: string;
}

/**
 * Transfers an active ticket to an available agent, or returns it to the
 * unassigned queue when an elevated actor explicitly requests that action.
 * The ticket update is the concurrency gate; history, membership, audit and
 * outbox changes are conditional on that exact update succeeding.
 */
export async function transferSupportTicket(
  database: D1Database,
  input: {
    ticketId: string;
    organizationId?: string;
    targetAgentPrincipalId: string | null;
    actorPrincipalId: string;
    canTransferAny: boolean;
  },
  now = new Date(),
): Promise<TicketTransferResult> {
  if (!ID.test(input.ticketId) || !ID.test(input.actorPrincipalId) ||
      (input.targetAgentPrincipalId !== null && !ID.test(input.targetAgentPrincipalId))) {
    throw new HttpError(400, "invalid_transfer_reference", "Ticket, target agent and actor references must be valid.");
  }

  const ticket = await database.prepare(
    `SELECT assigned_agent_principal_id AS assignedAgentPrincipalId,
            human_conversation_id AS humanConversationId, status
       FROM support_tickets WHERE ticket_id=? AND organization_id IS ? LIMIT 1`,
  ).bind(input.ticketId, input.organizationId ?? null).first<{
    assignedAgentPrincipalId: string | null;
    humanConversationId: string | null;
    status: string;
  }>();
  if (!ticket) throw new HttpError(404, "ticket_not_found", "The ticket was not found.");
  if (["closed", "archived", "converted"].includes(ticket.status)) {
    throw new HttpError(409, "ticket_not_transferable", "Closed or converted tickets cannot be transferred.");
  }
  if (!input.canTransferAny && ticket.assignedAgentPrincipalId !== input.actorPrincipalId) {
    throw new HttpError(403, "ticket_transfer_forbidden", "Only the assigned agent or a supervisor can transfer this ticket.");
  }
  if (input.targetAgentPrincipalId === null && !input.canTransferAny) {
    throw new HttpError(403, "ticket_unassignment_forbidden", "Only a supervisor or administrator can return a ticket to the unassigned queue.");
  }
  if (input.targetAgentPrincipalId === ticket.assignedAgentPrincipalId) {
    throw new HttpError(409, "ticket_already_assigned", "This ticket is already assigned to the selected agent.");
  }

  let targetPresence: Awaited<ReturnType<typeof readAgentPresence>> | null = null;
  if (input.targetAgentPrincipalId) {
    const target = await database.prepare(
      `SELECT p.principal_id FROM support_principals p
         WHERE p.principal_id=? AND p.principal_type IN ('agent','admin') AND p.status='active'
           AND EXISTS (SELECT 1 FROM principal_roles r WHERE r.principal_id=p.principal_id
             AND r.revoked_at IS NULL AND r.role IN ('agent','supervisor','admin'))
           AND (? IS NULL OR EXISTS (
             SELECT 1 FROM support_organization_memberships m
             JOIN support_organizations o ON o.organization_id=m.organization_id
             WHERE m.organization_id=? AND m.principal_id=p.principal_id
               AND m.role IN ('owner','admin','agent') AND m.status='active' AND o.status='active'
           ))
         LIMIT 1`,
    ).bind(input.targetAgentPrincipalId, input.organizationId ?? null, input.organizationId ?? null).first<{ principal_id: string }>();
    if (!target) throw new HttpError(400, "transfer_target_not_agent", "Choose an active support agent.");
    targetPresence = await readAgentPresence(database, input.targetAgentPrincipalId, now);
    if (!targetPresence.effectiveAvailable) {
      throw new HttpError(409, "transfer_target_unavailable", "The selected agent is not currently available.");
    }
    const capacity = await readAgentTicketCapacity(database, input.targetAgentPrincipalId);
    if (capacity.openTickets >= capacity.maxActiveTickets) {
      throw new HttpError(409, "transfer_target_at_capacity",
        `The selected agent has reached the configured active-ticket limit (${capacity.maxActiveTickets}). Choose another agent or return the ticket to the queue.`);
    }
  }

  const assignedAt = now.toISOString();
  const eventId = crypto.randomUUID();
  const auditId = crypto.randomUUID();
  const assignmentId = crypto.randomUUID();
  const payload = JSON.stringify({
    ticket_id: input.ticketId,
    previous_agent_principal_id: ticket.assignedAgentPrincipalId,
    assigned_agent_principal_id: input.targetAgentPrincipalId,
    transferred_by_principal_id: input.actorPrincipalId,
  });
  const eventKey = `ticket.transferred:${input.ticketId}:${eventId}`;

  const statements: D1PreparedStatement[] = [
    database.prepare(
      `UPDATE support_tickets
          SET assigned_agent_principal_id=?,
              assigned_agent_name_snapshot=(SELECT display_name FROM support_principals WHERE principal_id=?),
              status=CASE
                WHEN ? IS NULL AND status<>'pending_email' THEN 'queued'
                WHEN ? IS NOT NULL AND status='queued' THEN 'active'
                ELSE status END,
              updated_at=?
        WHERE ticket_id=? AND assigned_agent_principal_id IS ?
          AND status NOT IN ('closed','archived','converted')
          AND organization_id IS ?
          AND (? IS NULL OR (SELECT COUNT(*) FROM support_tickets workload
            WHERE workload.assigned_agent_principal_id = ?
              AND workload.status NOT IN ('closed','archived','converted'))
            < COALESCE((SELECT max_active_tickets FROM support_agent_ticket_settings WHERE principal_id = ?), 1))
          AND (? IS NULL OR (
            EXISTS (SELECT 1 FROM support_principals p
                     WHERE p.principal_id=? AND p.status='active'
                       AND p.principal_type IN ('agent','admin')
                       AND EXISTS (SELECT 1 FROM principal_roles r
                                    WHERE r.principal_id=p.principal_id AND r.revoked_at IS NULL
                                      AND r.role IN ('agent','supervisor','admin')))
            AND EXISTS (SELECT 1 FROM support_agent_presence presence
                         WHERE presence.principal_id=? AND presence.is_available=1
                           AND presence.force_logged_out=0
                           AND (presence.cooldown_until IS NULL OR julianday(presence.cooldown_until) <= julianday(?))
                           AND julianday(presence.last_seen_at) BETWEEN julianday(?) - (120.0 / 86400.0)
                                                                    AND julianday(?) + (30.0 / 86400.0)
                           AND presence.daily_available_from IS ?
                           AND presence.daily_available_until IS ?
                           AND presence.timezone=?)
          ))
          AND (? IS NULL OR EXISTS (
            SELECT 1 FROM support_organization_memberships m
            JOIN support_organizations o ON o.organization_id=m.organization_id
            WHERE m.organization_id=? AND m.principal_id=?
              AND m.role IN ('owner','admin','agent') AND m.status='active' AND o.status='active'
          ))`,
    ).bind(input.targetAgentPrincipalId, input.targetAgentPrincipalId,
      input.targetAgentPrincipalId, input.targetAgentPrincipalId, assignedAt,
      input.ticketId, ticket.assignedAgentPrincipalId,
      input.organizationId ?? null,
      input.targetAgentPrincipalId, input.targetAgentPrincipalId, input.targetAgentPrincipalId,
      input.targetAgentPrincipalId, input.targetAgentPrincipalId, input.targetAgentPrincipalId,
      assignedAt, assignedAt, assignedAt,
      targetPresence?.dailyAvailableFrom ?? null,
      targetPresence?.dailyAvailableUntil ?? null,
      targetPresence?.timezone ?? "UTC",
      input.targetAgentPrincipalId === null ? null : input.organizationId ?? null,
      input.organizationId ?? null, input.targetAgentPrincipalId),
    // This event row is the operation marker for all following statements.
    // changes() refers to the conditional ticket update immediately above.
    database.prepare(
      `INSERT INTO support_outbox
        (event_id,aggregate_type,aggregate_id,event_type,event_key,payload_json,status,attempts,available_at,created_at)
       SELECT ?,'ticket',?,'ticket.transferred',?,?,'pending',0,?,?
        WHERE changes()=1`,
    ).bind(eventId, input.ticketId, eventKey, payload, assignedAt, assignedAt),
    database.prepare(
      `UPDATE support_conversation_participants SET left_at=?
        WHERE conversation_id=? AND principal_id=? AND left_at IS NULL
          AND EXISTS (SELECT 1 FROM support_outbox WHERE event_key=?)`,
    ).bind(assignedAt, ticket.humanConversationId, ticket.assignedAgentPrincipalId, eventKey),
    database.prepare(
      `UPDATE support_ticket_assignments SET ended_at=?
        WHERE ticket_id=? AND agent_principal_id IS ? AND ended_at IS NULL
          AND EXISTS (SELECT 1 FROM support_outbox WHERE event_key=?)`,
    ).bind(assignedAt, input.ticketId, ticket.assignedAgentPrincipalId, eventKey),
  ];

  if (input.targetAgentPrincipalId) {
    statements.push(database.prepare(
      `INSERT INTO support_ticket_assignments
        (assignment_id,ticket_id,agent_principal_id,assigned_by_principal_id,assignment_type,assigned_at,ended_at)
       SELECT ?,?,?,?,'transfer',?,NULL
        WHERE EXISTS (SELECT 1 FROM support_outbox WHERE event_key=?)`,
    ).bind(assignmentId, input.ticketId, input.targetAgentPrincipalId, input.actorPrincipalId, assignedAt, eventKey));

    if (ticket.humanConversationId) {
      statements.push(database.prepare(
        `INSERT INTO support_conversation_participants
          (conversation_id,principal_id,participant_role,joined_at,left_at)
         SELECT ?,?,CASE WHEN EXISTS (
           SELECT 1 FROM principal_roles WHERE principal_id=? AND revoked_at IS NULL
             AND role IN ('supervisor','admin')
         ) THEN 'supervisor' ELSE 'agent' END,?,NULL
         WHERE EXISTS (SELECT 1 FROM support_outbox WHERE event_key=?)
         ON CONFLICT(conversation_id,principal_id) DO UPDATE SET
           participant_role=excluded.participant_role,joined_at=excluded.joined_at,left_at=NULL`,
      ).bind(ticket.humanConversationId, input.targetAgentPrincipalId,
        input.targetAgentPrincipalId, assignedAt, eventKey));
    }
  }

  statements.push(database.prepare(
    `INSERT INTO support_audit_events
      (audit_event_id,actor_principal_id,target_type,target_id,action,details_json,created_at)
     SELECT ?,?,'ticket',?,'ticket.transferred',?,?
      WHERE EXISTS (SELECT 1 FROM support_outbox WHERE event_key=?)`,
  ).bind(auditId, input.actorPrincipalId, input.ticketId, payload, assignedAt, eventKey));

  try {
    const results = await database.batch(statements);
    if (results.some(result => !result.success)) {
      throw new Error("Ticket transfer batch failed");
    }
    if ((results[1].meta.changes ?? 0) !== 1) {
      if (input.targetAgentPrincipalId) {
        const latestPresence = await readAgentPresence(database, input.targetAgentPrincipalId, now);
        if (!latestPresence.effectiveAvailable) {
          throw new HttpError(409, "transfer_target_unavailable", "The selected agent is no longer available.");
        }
        const latestCapacity = await readAgentTicketCapacity(database, input.targetAgentPrincipalId);
        if (latestCapacity.openTickets >= latestCapacity.maxActiveTickets) {
          throw new HttpError(409, "transfer_target_at_capacity",
            `The selected agent has reached the configured active-ticket limit (${latestCapacity.maxActiveTickets}). Choose another agent or return the ticket to the queue.`);
        }
      }
      throw new HttpError(409, "ticket_transfer_race", "The ticket changed before the transfer could be saved. Refresh and try again.");
    }
  } catch (error) {
    if (error instanceof HttpError) throw error;
    throw new HttpError(503, "ticket_transfer_failed", "The ticket transfer could not be saved completely.");
  }

  return {
    ticketId: input.ticketId,
    previousAgentPrincipalId: ticket.assignedAgentPrincipalId,
    assignedAgentPrincipalId: input.targetAgentPrincipalId,
    assignedAt,
  };
}
