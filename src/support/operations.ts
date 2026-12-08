import { HttpError } from "../http/errors";
import { assertAgentTicketCapacity, readAgentTicketCapacity } from "./ticket-capacity";
import { readAgentPresence } from "./agent-presence";

const ID = /^[A-Za-z0-9._:-]{1,128}$/;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/;

export interface TicketAssignmentInput {
  ticketId: string;
  organizationId?: string;
  agentPrincipalId: string;
  actorPrincipalId: string | null;
  onlyIfUnassigned?: boolean;
  requireEffectiveAvailability?: boolean;
  assignmentType: "manual" | "automatic" | "claim" | "transfer" | "restore";
  assignedAt?: string;
}

export interface TicketAssignment {
  assignmentId: string;
  ticketId: string;
  agentPrincipalId: string;
  assignedAt: string;
}

/**
 * Reassigns a ticket in one D1 batch. The ticket row is the serialization
 * point; assignment history, conversation membership, audit and outbox
 * records commit or roll back together.
 */
export async function assignSupportTicket(
  database: D1Database,
  input: TicketAssignmentInput,
): Promise<TicketAssignment> {
  if (![input.ticketId, input.agentPrincipalId].every((value) => ID.test(value)) ||
      (input.actorPrincipalId !== null && !ID.test(input.actorPrincipalId))) {
    throw new HttpError(400, "invalid_assignment_reference", "Ticket, agent and actor references must be valid.");
  }
  if (!["manual", "automatic", "claim", "transfer", "restore"].includes(input.assignmentType)) {
    throw new HttpError(400, "invalid_assignment_type", "The assignment type is invalid.");
  }
  const assignedAt = input.assignedAt ?? new Date().toISOString();
  if (!ISO_DATE.test(assignedAt) || Number.isNaN(Date.parse(assignedAt))) {
    throw new HttpError(400, "invalid_assignment_timestamp", "The assignment timestamp must be a UTC ISO timestamp.");
  }

  const ticket = await database.prepare(
    "SELECT assigned_agent_principal_id AS assignedAgentPrincipalId, status FROM support_tickets WHERE ticket_id=? AND organization_id IS ? LIMIT 1",
  ).bind(input.ticketId, input.organizationId ?? null).first<{assignedAgentPrincipalId:string|null;status:string}>();
  if (!ticket) throw new HttpError(404, "ticket_not_found", "The ticket was not found.");
  if (["closed", "archived", "converted"].includes(ticket.status)) {
    throw new HttpError(409, "ticket_not_assignable", "Closed or converted tickets cannot be reassigned.");
  }
  if (ticket.assignedAgentPrincipalId === input.agentPrincipalId) {
    throw new HttpError(409, "ticket_already_assigned", "This ticket is already assigned to the selected agent.");
  }
  if (input.onlyIfUnassigned && ticket.assignedAgentPrincipalId !== null) {
    throw new HttpError(409, "ticket_already_claimed", "Another support agent has already claimed this ticket.");
  }

  const agent = await database.prepare(
    `SELECT p.principal_id
       FROM support_principals p
       JOIN principal_roles r ON r.principal_id = p.principal_id
      WHERE p.principal_id = ? AND p.principal_type IN ('agent', 'admin')
        AND p.status = 'active' AND r.role IN ('agent', 'supervisor', 'admin')
        AND r.revoked_at IS NULL
        AND (? IS NULL OR EXISTS (
          SELECT 1 FROM support_organization_memberships m
          JOIN support_organizations o ON o.organization_id=m.organization_id
          WHERE m.organization_id=? AND m.principal_id=p.principal_id
            AND m.role IN ('owner','admin','agent') AND m.status='active' AND o.status='active'
        )) LIMIT 1`,
  ).bind(input.agentPrincipalId, input.organizationId ?? null, input.organizationId ?? null).first<{ principal_id: string }>();
  if (!agent) throw new HttpError(400, "assignment_target_not_agent", "The selected account is not an active support agent.");

  const availability = input.requireEffectiveAvailability
    ? await readAgentPresence(database, input.agentPrincipalId, new Date(assignedAt))
    : null;
  if (input.requireEffectiveAvailability && !availability?.effectiveAvailable) {
    throw new HttpError(409, "agent_not_available", "The selected agent is not currently available for automatic assignment.");
  }

  // Preflight returns a clear capacity error; the UPDATE below repeats the
  // check inside the atomic D1 batch to prevent concurrent over-allocation.
  const capacity = await readAgentTicketCapacity(database, input.agentPrincipalId);
  assertAgentTicketCapacity(capacity);

  const assignmentId = crypto.randomUUID();
  const eventId = crypto.randomUUID();
  const auditId = crypto.randomUUID();
  const eventKey = `ticket.assigned:${input.ticketId}:${assignmentId}`;
  const payload = JSON.stringify({
    ticket_id: input.ticketId,
    agent_principal_id: input.agentPrincipalId,
    previous_agent_principal_id: ticket.assignedAgentPrincipalId,
    actor_principal_id: input.actorPrincipalId,
    assignment_id: assignmentId,
    assignment_type: input.assignmentType,
  });

  try {
    const results = await database.batch([
      database.prepare(
        `UPDATE support_tickets
            SET assigned_agent_principal_id = ?,
                assigned_agent_name_snapshot = (
                  SELECT display_name FROM support_principals WHERE principal_id = ?
                ),
                status = CASE WHEN status = 'queued' THEN 'active' ELSE status END,
                updated_at = ?
          WHERE ticket_id = ?
            AND assigned_agent_principal_id IS ?
            AND status NOT IN ('closed', 'archived', 'converted')
            AND (? = 0 OR assigned_agent_principal_id IS NULL)
            AND (? IS NULL OR EXISTS (
              SELECT 1 FROM support_organization_memberships m
              JOIN support_organizations o ON o.organization_id=m.organization_id
              WHERE m.organization_id=? AND m.principal_id=?
                AND m.role IN ('owner','admin','agent') AND m.status='active' AND o.status='active'
            ))
            AND EXISTS (
              SELECT 1 FROM support_principals p
              JOIN principal_roles r ON r.principal_id = p.principal_id
              WHERE p.principal_id = ? AND p.status = 'active'
                AND p.principal_type IN ('agent', 'admin')
                AND r.role IN ('agent', 'supervisor', 'admin') AND r.revoked_at IS NULL
            )
            AND (SELECT COUNT(*) FROM support_tickets workload
              WHERE workload.assigned_agent_principal_id = ?
                AND workload.status NOT IN ('closed','archived','converted'))
              < COALESCE((SELECT max_active_tickets FROM support_agent_ticket_settings WHERE principal_id = ?), 1)
            AND (? = 0 OR EXISTS (
              SELECT 1 FROM support_agent_presence presence
               WHERE presence.principal_id = ? AND presence.is_available = 1
                 AND presence.force_logged_out = 0
                 AND (presence.cooldown_until IS NULL OR julianday(presence.cooldown_until) <= julianday(?))
                 AND julianday(presence.last_seen_at) BETWEEN julianday(?) - (120.0 / 86400.0)
                                                          AND julianday(?) + (30.0 / 86400.0)
                 AND presence.daily_available_from IS ?
                 AND presence.daily_available_until IS ?
                 AND presence.timezone = ?
            ))
            AND organization_id IS ?`,
      ).bind(input.agentPrincipalId, input.agentPrincipalId, assignedAt, input.ticketId,
        ticket.assignedAgentPrincipalId, input.onlyIfUnassigned ? 1 : 0,
        input.organizationId ?? null, input.organizationId ?? null, input.agentPrincipalId,
        input.agentPrincipalId, input.agentPrincipalId, input.agentPrincipalId,
        input.requireEffectiveAvailability ? 1 : 0, input.agentPrincipalId,
        assignedAt, assignedAt, assignedAt,
        availability?.dailyAvailableFrom ?? null,
        availability?.dailyAvailableUntil ?? null,
        availability?.timezone ?? "UTC", input.organizationId ?? null),
      database.prepare(
        `UPDATE support_ticket_assignments
            SET ended_at = ?
          WHERE ticket_id = ? AND ended_at IS NULL
            AND EXISTS (
              SELECT 1 FROM support_tickets
              WHERE ticket_id = ? AND assigned_agent_principal_id = ?
                AND status NOT IN ('closed', 'archived', 'converted')
                AND organization_id IS ?
            )`,
      ).bind(assignedAt, input.ticketId, input.ticketId, input.agentPrincipalId, input.organizationId ?? null),
      database.prepare(
        `INSERT INTO support_ticket_assignments
          (assignment_id, ticket_id, agent_principal_id, assigned_by_principal_id,
           assignment_type, assigned_at, ended_at)
         SELECT ?, ticket_id, ?, ?, ?, ?, NULL
           FROM support_tickets
          WHERE ticket_id = ? AND assigned_agent_principal_id = ?
            AND status NOT IN ('closed', 'archived', 'converted')
            AND organization_id IS ?`,
      ).bind(assignmentId, input.agentPrincipalId, input.actorPrincipalId, input.assignmentType,
        assignedAt, input.ticketId, input.agentPrincipalId, input.organizationId ?? null),
      // Only detach the previous assignee after the new assignment row exists.
      // This prevents a failed capacity/claim race from removing the current
      // agent's conversation access while leaving the ticket unchanged.
      database.prepare(
        `UPDATE support_conversation_participants
            SET left_at = ?
          WHERE conversation_id = (
            SELECT human_conversation_id FROM support_tickets WHERE ticket_id = ?
          )
            AND principal_id = ?
            AND principal_id <> ?
            AND left_at IS NULL
            AND EXISTS (
              SELECT 1 FROM support_ticket_assignments
               WHERE assignment_id = ? AND ticket_id = ? AND agent_principal_id = ?
            )`,
      ).bind(assignedAt, input.ticketId, ticket.assignedAgentPrincipalId,
        input.agentPrincipalId, assignmentId, input.ticketId, input.agentPrincipalId),
      // Assignment grants conversation membership so the agent can load
      // messages and write a read cursor without a separate, racy operation.
      database.prepare(
        `INSERT INTO support_conversation_participants
          (conversation_id, principal_id, participant_role, joined_at, left_at)
         SELECT t.human_conversation_id, p.principal_id,
                CASE WHEN EXISTS (
                  SELECT 1 FROM principal_roles r
                   WHERE r.principal_id = p.principal_id
                     AND r.role IN ('supervisor', 'admin') AND r.revoked_at IS NULL
                ) THEN 'supervisor' ELSE 'agent' END,
                ?, NULL
           FROM support_tickets t
           JOIN support_principals p ON p.principal_id = ?
          WHERE t.ticket_id = ? AND t.human_conversation_id IS NOT NULL
            AND t.assigned_agent_principal_id = ?
            AND t.status NOT IN ('closed', 'archived', 'converted')
            AND t.organization_id IS ?
         ON CONFLICT(conversation_id, principal_id) DO UPDATE SET
           participant_role = excluded.participant_role,
           joined_at = excluded.joined_at,
           left_at = NULL`,
      ).bind(assignedAt, input.agentPrincipalId, input.ticketId, input.agentPrincipalId, input.organizationId ?? null),
      database.prepare(
        `INSERT INTO support_audit_events
          (audit_event_id, actor_principal_id, target_type, target_id, action, details_json, request_id, created_at)
         SELECT ?, ?, 'ticket', ?, 'ticket.assigned', ?, NULL, ?
          WHERE EXISTS (SELECT 1 FROM support_ticket_assignments WHERE assignment_id = ?)`,
      ).bind(auditId, input.actorPrincipalId, input.ticketId, payload, assignedAt, assignmentId),
      database.prepare(
        `INSERT INTO support_outbox
          (event_id, aggregate_type, aggregate_id, event_type, event_key, payload_json,
           status, attempts, available_at, created_at)
         SELECT ?, 'ticket', ?, 'ticket.assigned', ?, ?, 'pending', 0, ?, ?
          WHERE EXISTS (SELECT 1 FROM support_ticket_assignments WHERE assignment_id = ?)`,
      ).bind(eventId, input.ticketId, eventKey, payload, assignedAt, assignedAt, assignmentId),
    ]);
    if (results.some((result) => !result.success)) throw new Error("Assignment batch failed");
  } catch (error) {
    if (error instanceof HttpError) throw error;
    throw new HttpError(503, "ticket_assignment_failed", "The ticket assignment could not be saved.");
  }

  const saved = await database.prepare(
    `SELECT assignment_id AS assignmentId, ticket_id AS ticketId,
            agent_principal_id AS agentPrincipalId, assigned_at AS assignedAt
       FROM support_ticket_assignments
      WHERE assignment_id = ? AND ended_at IS NULL LIMIT 1`,
  ).bind(assignmentId).first<TicketAssignment>();
  if (!saved) {
    if (input.requireEffectiveAvailability) {
      const latestPresence = await readAgentPresence(database, input.agentPrincipalId, new Date(assignedAt));
      if (!latestPresence.effectiveAvailable) {
        throw new HttpError(409, "agent_not_available", "The selected agent is no longer available for ticket assignment.");
      }
    }
    const latestCapacity = await readAgentTicketCapacity(database, input.agentPrincipalId);
    assertAgentTicketCapacity(latestCapacity);
    throw new HttpError(409, "ticket_not_assignable", "The ticket is closed, unavailable, or changed during assignment.");
  }
  return saved;
}

export interface TicketMessagePageInput {
  conversationId: string;
  afterSequence?: number;
  limit?: number;
  includeInternal?: boolean;
}

export interface TicketMessageRecord {
  messageId: string;
  conversationId: string;
  ticketId: string | null;
  conversationSequence: number;
  ticketSequence: number | null;
  senderPrincipalId: string | null;
  senderType: string;
  messageKind: string;
  visibility: "public" | "internal";
  content: string;
  metadataJson: string | null;
  createdAt: string;
  attachments: Array<{attachmentId:string;fileName:string;contentType:string;byteSize:number}>;
  attachmentsJson?: string | null;
}

export interface TicketMessagePage {
  messages: TicketMessageRecord[];
  nextAfterSequence: number | null;
  hasMore: boolean;
}

/** Reads strictly by server-committed sequence; timestamps are display metadata only. */
export async function listSupportMessages(
  database: D1Database,
  input: TicketMessagePageInput,
): Promise<TicketMessagePage> {
  if (!ID.test(input.conversationId)) {
    throw new HttpError(400, "invalid_conversation_reference", "A valid conversation reference is required.");
  }
  const after = input.afterSequence ?? 0;
  const limit = input.limit ?? 50;
  if (!Number.isSafeInteger(after) || after < 0 || !Number.isInteger(limit) || limit < 1 || limit > 100) {
    throw new HttpError(400, "invalid_message_cursor", "The message cursor or page size is invalid.");
  }

  const result = await database.prepare(
    `SELECT message_id AS messageId, conversation_id AS conversationId, ticket_id AS ticketId,
            conversation_sequence AS conversationSequence, ticket_sequence AS ticketSequence,
            sender_principal_id AS senderPrincipalId, sender_type AS senderType,
            message_kind AS messageKind, visibility, content, metadata_json AS metadataJson,
            created_at AS createdAt,
            (SELECT json_group_array(json_object('attachmentId',a.attachment_id,'fileName',a.original_filename,'contentType',a.content_type,'byteSize',a.byte_size,'scanStatus',a.scan_status)) FROM support_attachments a WHERE a.message_id=support_messages.message_id AND a.status='attached') AS attachmentsJson
       FROM support_messages
      WHERE conversation_id = ? AND conversation_sequence > ?
        AND deleted_at IS NULL AND (? = 1 OR visibility = 'public')
      ORDER BY conversation_sequence ASC LIMIT ?`,
  ).bind(input.conversationId, after, input.includeInternal ? 1 : 0, limit + 1)
    .all<TicketMessageRecord>();
  if (!result.success) throw new HttpError(503, "message_history_unavailable", "Conversation history could not be loaded.");
  const hasMore = result.results.length > limit;
  const messages = result.results.slice(0, limit).map((row) => {
    const { attachmentsJson, ...message } = row;
    return { ...message, attachments: attachmentsJson ? JSON.parse(attachmentsJson) : [] };
  });
  return {
    messages,
    nextAfterSequence: messages.length ? messages[messages.length - 1].conversationSequence : null,
    hasMore,
  };
}

/** Read cursors are monotonic and bounded by the conversation's committed sequence. */
export async function markSupportConversationRead(
  database: D1Database,
  conversationId: string,
  principalId: string,
  throughSequence: number,
  updatedAt = new Date().toISOString(),
): Promise<{ lastReadSequence: number }> {
  if (!ID.test(conversationId) || !ID.test(principalId) ||
      !Number.isSafeInteger(throughSequence) || throughSequence < 0 ||
      !ISO_DATE.test(updatedAt) || Number.isNaN(Date.parse(updatedAt))) {
    throw new HttpError(400, "invalid_read_cursor", "The read cursor details are invalid.");
  }
  const result = await database.prepare(
    `INSERT INTO support_read_cursors (conversation_id, principal_id, last_read_sequence, updated_at)
     SELECT c.conversation_id, ?, ?, ?
       FROM support_conversations c
      WHERE c.conversation_id = ? AND ? <= c.last_committed_sequence
        AND EXISTS (
          SELECT 1 FROM support_conversation_participants p
           WHERE p.conversation_id = c.conversation_id
             AND p.principal_id = ? AND p.left_at IS NULL
        )
     ON CONFLICT(conversation_id, principal_id) DO UPDATE SET
       last_read_sequence = MAX(support_read_cursors.last_read_sequence, excluded.last_read_sequence),
       updated_at = CASE
         WHEN excluded.last_read_sequence > support_read_cursors.last_read_sequence
         THEN excluded.updated_at ELSE support_read_cursors.updated_at END`,
  ).bind(principalId, throughSequence, updatedAt, conversationId, throughSequence, principalId).run();

  if (!result.success) throw new HttpError(503, "read_receipt_failed", "The read receipt could not be saved.");
  const cursor = await database.prepare(
    `SELECT last_read_sequence AS lastReadSequence
       FROM support_read_cursors WHERE conversation_id = ? AND principal_id = ? LIMIT 1`,
  ).bind(conversationId, principalId).first<{ lastReadSequence: number }>();
  if (!cursor) throw new HttpError(403, "conversation_access_denied", "You are not an active participant in this conversation.");
  return cursor;
}
