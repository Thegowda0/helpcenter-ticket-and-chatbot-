import { HttpError } from "../http/errors";
import { routeWaitingSupportTicket } from "./ticket-routing";

export interface CreateSupportTicketInput {
  customerPrincipalId?: string | null;
  guestKeyHash?: string | null;
  originAiConversationId?: string | null;
  subject: string;
  initialConcern?: string;
  priority?: "low" | "normal" | "high" | "urgent";
  createdAt?: string;
  year?: number;
}

export interface CreatedSupportTicket {
  ticketId: string;
  ticketNumber: string;
  humanConversationId: string;
  status: "queued";
  createdAt: string;
  assignedAgentPrincipalId: string | null;
}

/**
 * Creates the ticket, its distinct human conversation, audit record and
 * ticket.created outbox event in one D1 batch. Ticket numbering is allocated
 * from a per-year row, not from an auto-increment cursor.
 */
export async function createSupportTicket(
  database: D1Database,
  input: CreateSupportTicketInput,
): Promise<CreatedSupportTicket> {
  const subject = input.subject.trim();
  const initialConcern = (input.initialConcern ?? "").trim();
  const priority = input.priority ?? "normal";
  const year = input.year ?? new Date().getUTCFullYear();
  if (!subject || subject.length > 180 || initialConcern.length > 20000) {
    throw new HttpError(400, "invalid_ticket_content", "A ticket subject and valid initial concern are required.");
  }
  if (!["low", "normal", "high", "urgent"].includes(priority)) {
    throw new HttpError(400, "invalid_ticket_priority", "The ticket priority is invalid.");
  }
  if (!Number.isInteger(year) || year < 2020 || year > 2200) {
    throw new HttpError(400, "invalid_ticket_year", "The ticket year is invalid.");
  }
  if (input.customerPrincipalId != null && !/^[A-Za-z0-9._:-]{1,128}$/.test(input.customerPrincipalId)) {
    throw new HttpError(400, "invalid_customer", "The ticket customer is invalid.");
  }
  if (input.guestKeyHash != null && !/^[a-f0-9]{64}$/i.test(input.guestKeyHash)) {
    throw new HttpError(400, "invalid_guest_key", "Guest access must be represented by a SHA-256 hash.");
  }
  if (!input.customerPrincipalId && !input.guestKeyHash) {
    throw new HttpError(400, "ticket_customer_required", "A customer identity or guest access identity is required.");
  }

  const ticketId = crypto.randomUUID();
  const humanConversationId = crypto.randomUUID();
  const auditEventId = crypto.randomUUID();
  const outboxEventId = crypto.randomUUID();
  const createdAt = input.createdAt ?? new Date().toISOString();
  const payload = JSON.stringify({ ticket_id: ticketId, human_conversation_id: humanConversationId });

  try {
    const results = await database.batch([
      database.prepare(
        `INSERT INTO support_ticket_counters (ticket_year, last_sequence) VALUES (?, 1)
         ON CONFLICT(ticket_year) DO UPDATE SET last_sequence = last_sequence + 1`,
      ).bind(year),
      database.prepare(
        `INSERT INTO support_tickets (
          ticket_id, ticket_number, customer_principal_id, guest_key_hash,
          origin_ai_conversation_id, subject, initial_concern, status, priority,
          last_activity_at, last_committed_sequence, unread_customer_count,
          unread_agent_count, created_at, updated_at
        ) SELECT ?, 'HC-' || ? || '-' || printf('%06d', last_sequence),
               ?, ?, ?, ?, ?, 'queued', ?, ?, 0, 0, 0, ?, ?
          FROM support_ticket_counters WHERE ticket_year = ?`,
      ).bind(
        ticketId, year, input.customerPrincipalId ?? null, input.guestKeyHash ?? null,
        input.originAiConversationId ?? null, subject, initialConcern, priority, createdAt, createdAt, createdAt, year,
      ),
      database.prepare(
        `INSERT INTO support_conversations (
          conversation_id, principal_id, conversation_type, status, title,
          origin_ticket_id, last_committed_sequence, message_count, created_at, updated_at
        ) VALUES (?, ?, 'human', 'active', ?, ?, 0, 0, ?, ?)`,
      ).bind(humanConversationId, input.customerPrincipalId ?? null, subject, ticketId, createdAt, createdAt),
      database.prepare(
        "UPDATE support_tickets SET human_conversation_id = ? WHERE ticket_id = ?",
      ).bind(humanConversationId, ticketId),
      ...(input.customerPrincipalId ? [database.prepare(
        `INSERT INTO support_conversation_participants
          (conversation_id, principal_id, participant_role, joined_at, left_at)
         VALUES (?, ?, 'customer', ?, NULL)`,
      ).bind(humanConversationId, input.customerPrincipalId, createdAt)] : []),
      database.prepare(
        `INSERT INTO support_audit_events
          (audit_event_id, actor_principal_id, target_type, target_id, action, details_json, request_id, created_at)
         VALUES (?, ?, 'ticket', ?, 'ticket.created', ?, NULL, ?)`,
      ).bind(auditEventId, input.customerPrincipalId ?? null, ticketId, payload, createdAt),
      database.prepare(
        `INSERT INTO support_outbox
          (event_id, aggregate_type, aggregate_id, event_type, event_key, payload_json,
           status, attempts, available_at, created_at)
         VALUES (?, 'ticket', ?, 'ticket.created', ?, ?, 'pending', 0, ?, ?)`,
      ).bind(outboxEventId, ticketId, `ticket.created:${ticketId}`, payload, createdAt, createdAt),
    ]);
    if (results.some((result) => !result.success)) throw new Error("Ticket creation batch failed");
  } catch {
    throw new HttpError(503, "ticket_create_failed", "The support ticket could not be created.");
  }

  const created = await database.prepare(
    "SELECT ticket_number AS ticketNumber FROM support_tickets WHERE ticket_id = ? LIMIT 1",
  ).bind(ticketId).first<{ ticketNumber: string }>();
  if (!created?.ticketNumber) throw new HttpError(503, "ticket_confirmation_failed", "The ticket number could not be confirmed.");
  // Ticket persistence is authoritative. A transient routing failure must not
  // make the caller retry creation and accidentally open a duplicate ticket.
  let assignedAgentPrincipalId: string | null = null;
  try {
    const routing = await routeWaitingSupportTicket(database, ticketId);
    assignedAgentPrincipalId = routing.assignedAgentPrincipalId;
  } catch {
    // The ticket.created outbox event remains available for later queue recovery.
  }
  return { ticketId, ticketNumber: created.ticketNumber, humanConversationId, status: "queued", createdAt,
    assignedAgentPrincipalId };
}
