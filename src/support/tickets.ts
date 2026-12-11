import { HttpError } from "../http/errors";
import { routeWaitingSupportTicket } from "./ticket-routing";
import { readTicketSlaDeadlineSnapshot } from "./ticket-sla-policy";

export interface CreateSupportTicketInput {
  customerPrincipalId?: string | null;
  guestKeyHash?: string | null;
  guestName?: string | null;
  guestEmail?: string | null;
  guestSessionHash?: string | null;
  originAiConversationId?: string | null;
  existingHumanConversationId?: string | null;
  subject: string;
  initialConcern?: string;
  priority?: "low" | "normal" | "high" | "urgent";
  createdAt?: string;
  year?: number;
  idempotencyKey: string;
}

export interface CreatedSupportTicket {
  ticketId: string;
  ticketNumber: string;
  humanConversationId: string;
  status: string;
  createdAt: string;
  assignedAgentPrincipalId: string | null;
  created: boolean;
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
  if (input.guestSessionHash != null && !/^[a-f0-9]{64}$/i.test(input.guestSessionHash)) {
    throw new HttpError(400, "invalid_guest_session", "Guest session ownership must be represented by a SHA-256 hash.");
  }
  if (input.existingHumanConversationId != null && !/^[A-Za-z0-9._:-]{1,128}$/.test(input.existingHumanConversationId)) {
    throw new HttpError(400, "invalid_human_conversation", "The existing support conversation reference is invalid.");
  }
  const guestName = (input.guestName ?? "").trim();
  const guestEmail = (input.guestEmail ?? "").trim().toLowerCase();
  if (guestName.length > 120 || guestEmail.length > 254 ||
      (guestEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(guestEmail))) {
    throw new HttpError(400, "invalid_guest_contact", "A valid guest name and email address are required.");
  }
  if (!input.customerPrincipalId && !input.guestKeyHash) {
    throw new HttpError(400, "ticket_customer_required", "A customer identity or guest access identity is required.");
  }
  if (!/^[A-Za-z0-9._:-]{16,128}$/.test(input.idempotencyKey)) throw new HttpError(400, "idempotency_key_required", "A valid Idempotency-Key header is required to create a ticket.");
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify({
    subject, initialConcern, priority, originAiConversationId: input.originAiConversationId ?? null,
    guestName: input.guestKeyHash ? guestName : null,
    guestEmail: input.guestKeyHash ? guestEmail : null,
    guestSessionHash: input.guestKeyHash ? input.guestSessionHash ?? null : null,
    existingHumanConversationId: input.existingHumanConversationId ?? null,
  })));
  const requestHash = Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, "0")).join("");
  const scope = "ticket_create:" + (input.customerPrincipalId ?? "guest:" + input.guestKeyHash);
  const ticketId = crypto.randomUUID();
  const humanConversationId = input.existingHumanConversationId ?? crypto.randomUUID();
  const auditEventId = crypto.randomUUID();
  const outboxEventId = crypto.randomUUID();
  const createdAt = input.createdAt ?? new Date().toISOString();
  const slaSnapshot = await readTicketSlaDeadlineSnapshot(database, priority, createdAt);

  // Resolve an unexpired idempotent retry before validating the source AI
  // conversation: the first successful handoff has already marked it converted.
  const priorKey = await database.prepare("SELECT request_hash AS requestHash, resource_id AS resourceId FROM support_idempotency_keys WHERE scope=? AND idempotency_key=? AND expires_at>? LIMIT 1")
    .bind(scope, input.idempotencyKey, createdAt).first<{requestHash:string;resourceId:string|null}>();
  if (priorKey) {
    if (priorKey.requestHash !== requestHash || !priorKey.resourceId) {
      throw new HttpError(409, "idempotency_key_conflict", "This Idempotency-Key was already used for a different ticket request.");
    }
    const prior = await database.prepare("SELECT ticket_id AS ticketId,ticket_number AS ticketNumber,human_conversation_id AS humanConversationId,created_at AS createdAt,status AS status,assigned_agent_principal_id AS assignedAgentPrincipalId FROM support_tickets WHERE ticket_id=? LIMIT 1")
      .bind(priorKey.resourceId).first<{ticketId:string;ticketNumber:string;humanConversationId:string;createdAt:string;status:string;assignedAgentPrincipalId:string|null}>();
    if (!prior?.ticketNumber || !prior.humanConversationId) throw new HttpError(503, "ticket_confirmation_failed", "The saved ticket could not be confirmed.");
    return {ticketId:prior.ticketId,ticketNumber:prior.ticketNumber,humanConversationId:prior.humanConversationId,status:prior.status,createdAt:prior.createdAt,assignedAgentPrincipalId:prior.assignedAgentPrincipalId,created:false};
  }

  if (input.originAiConversationId) {
    if (input.guestKeyHash && (!guestName || !guestEmail)) {
      throw new HttpError(400, "ai_handoff_guest_contact_required", "Guest AI handoff requires a name and contact email address.");
    }
    if (input.existingHumanConversationId) {
      if (!input.guestKeyHash || !input.guestSessionHash || !input.customerPrincipalId) {
        throw new HttpError(400, "guest_ticket_conversion_identity_required", "Converting a guest support queue requires its original browser identity.");
      }
      const handoff = await database.prepare(
        "SELECT 1 AS eligible FROM support_conversations ai " +
        "JOIN support_live_chat_requests live ON live.origin_ai_conversation_id=ai.conversation_id " +
        "JOIN support_conversations human ON human.conversation_id=live.conversation_id " +
        "WHERE ai.conversation_id=? AND ai.conversation_type='ai' AND ai.status='converted' " +
        "AND ai.principal_id IS NULL AND ai.visitor_key_hash=? AND ai.visitor_session_hash=? " +
        "AND live.conversation_id=? AND live.customer_principal_id=? AND live.status='waiting' " +
        "AND human.conversation_type='human' AND human.principal_id=? AND human.status='active' LIMIT 1",
      ).bind(
        input.originAiConversationId,
        input.guestKeyHash,
        input.guestSessionHash,
        input.existingHumanConversationId,
        input.customerPrincipalId,
        input.customerPrincipalId,
      ).first<{ eligible: number }>();
      if (!handoff) {
        throw new HttpError(409, "guest_ticket_conversion_unavailable", "This waiting guest-support conversation can no longer be converted to a ticket.");
      }
    } else {
      const source = await database.prepare(
        "SELECT principal_id AS principalId, visitor_key_hash AS visitorKeyHash, conversation_type AS conversationType, status " +
        "FROM support_conversations WHERE conversation_id = ? LIMIT 1",
      ).bind(input.originAiConversationId).first<{
        principalId: string | null; visitorKeyHash: string | null; conversationType: string; status: string;
      }>();
      const ownsSource = input.customerPrincipalId
        ? source?.principalId === input.customerPrincipalId
        : source?.principalId === null && source?.visitorKeyHash === input.guestKeyHash;
      if (!source || !ownsSource || source.conversationType !== "ai" || !["active", "paused"].includes(source.status)) {
        throw new HttpError(409, "ai_handoff_unavailable", "This AI conversation is not available for handoff.");
      }
    }
  }

  const payload = JSON.stringify({ ticket_id: ticketId, human_conversation_id: humanConversationId });

  try {
    const results = await database.batch([
      database.prepare(`INSERT INTO support_idempotency_keys
        (scope,idempotency_key,request_hash,resource_id,response_json,created_at,expires_at)
        VALUES (?,?,?,?,NULL,?,?)
        ON CONFLICT(scope,idempotency_key) DO UPDATE SET request_hash=excluded.request_hash,
          resource_id=excluded.resource_id,response_json=NULL,created_at=excluded.created_at,expires_at=excluded.expires_at
        WHERE support_idempotency_keys.expires_at IS NOT NULL AND support_idempotency_keys.expires_at <= excluded.created_at`)
        .bind(scope,input.idempotencyKey,requestHash,ticketId,createdAt,new Date(Date.parse(createdAt)+86400000).toISOString()),
      database.prepare(`INSERT INTO support_ticket_counters (ticket_year,last_sequence)
        SELECT ?,1 WHERE changes()=1
        ON CONFLICT(ticket_year) DO UPDATE SET last_sequence=last_sequence+1`).bind(year),
      database.prepare(
        `INSERT INTO support_tickets (
          ticket_id, ticket_number, customer_principal_id, guest_key_hash,
          guest_name, guest_email, origin_ai_conversation_id, subject, initial_concern, status, priority,
          first_response_due_at, resolution_due_at, sla_policy_version,
          last_activity_at, last_committed_sequence, unread_customer_count,
          unread_agent_count, created_at, updated_at
        ) SELECT ?, 'HC-' || CAST(? AS INTEGER) || '-' || printf('%06d', last_sequence),
               ?, ?, ?, ?, ?, ?, ?, 'queued', ?, ?, ?, ?, ?, 0, 0, 0, ?, ?
          FROM support_ticket_counters WHERE ticket_year = ? AND changes()=1 AND EXISTS (SELECT 1 FROM support_idempotency_keys WHERE scope=? AND idempotency_key=? AND resource_id=?)`,
      ).bind(
        ticketId, year, input.customerPrincipalId ?? null, input.guestKeyHash ?? null,
        input.guestKeyHash ? guestName : "", input.guestKeyHash ? guestEmail : "",
        input.originAiConversationId ?? null, subject, initialConcern, priority, slaSnapshot.firstResponseDueAt, slaSnapshot.resolutionDueAt, slaSnapshot.slaPolicyVersion, createdAt, createdAt, createdAt, year, scope, input.idempotencyKey, ticketId,
      ),
      ...(input.existingHumanConversationId ? [] : [
        database.prepare(
          "INSERT INTO support_conversations (conversation_id,principal_id,conversation_type,status,title,origin_ticket_id,last_committed_sequence,message_count,created_at,updated_at) " +
          "SELECT ?,?,'human','active',?,?,0,0,?,? WHERE EXISTS (SELECT 1 FROM support_tickets WHERE ticket_id=?)",
        ).bind(humanConversationId, input.customerPrincipalId ?? null, subject, ticketId, createdAt, createdAt, ticketId),
      ]),
      database.prepare(
        "UPDATE support_tickets SET human_conversation_id = ? WHERE ticket_id = ? AND changes()=1 AND EXISTS (SELECT 1 FROM support_conversations WHERE conversation_id=? AND conversation_type='human')",
      ).bind(humanConversationId, ticketId, humanConversationId),
      ...(input.existingHumanConversationId ? [
        database.prepare(
          "UPDATE support_conversations SET origin_ticket_id=?,updated_at=? WHERE conversation_id=? AND conversation_type='human' AND principal_id=? AND origin_ticket_id IS NULL AND EXISTS (SELECT 1 FROM support_tickets WHERE ticket_id=? AND human_conversation_id=?)",
        ).bind(ticketId, createdAt, humanConversationId, input.customerPrincipalId, ticketId, humanConversationId),
        database.prepare(
          "UPDATE support_live_chat_requests SET status='expired',ended_at=?,updated_at=? WHERE conversation_id=? AND status='waiting' AND EXISTS (SELECT 1 FROM support_tickets WHERE ticket_id=? AND human_conversation_id=?)",
        ).bind(createdAt, createdAt, humanConversationId, ticketId, humanConversationId),
        database.prepare(
          "UPDATE support_attachments SET ticket_id=? WHERE conversation_id=? AND ticket_id IS NULL " +
          "AND status IN ('staged','attached') AND EXISTS (SELECT 1 FROM support_tickets WHERE ticket_id=? AND human_conversation_id=?)",
        ).bind(ticketId,humanConversationId,ticketId,humanConversationId),
      ] : []),
      ...(input.originAiConversationId ? [
        database.prepare("UPDATE support_conversations SET status = 'converted', updated_at = ? WHERE conversation_id = ? AND principal_id IS ? AND visitor_key_hash IS ? AND conversation_type = 'ai' AND status IN ('active', 'paused') AND EXISTS (SELECT 1 FROM support_tickets WHERE origin_ai_conversation_id = ? AND ticket_id = (SELECT resource_id FROM support_idempotency_keys WHERE scope = ? AND idempotency_key = ? AND request_hash = ?))")
          .bind(createdAt, input.originAiConversationId, input.customerPrincipalId ?? null, input.guestKeyHash ?? null, input.originAiConversationId, scope, input.idempotencyKey, requestHash),
        database.prepare("UPDATE support_ai_response_jobs SET status = 'blocked', lease_token = NULL, lease_expires_at = NULL, last_error_code = 'conversation_handed_off', updated_at = ? WHERE conversation_id = ? AND status IN ('pending', 'processing') AND EXISTS (SELECT 1 FROM support_tickets WHERE origin_ai_conversation_id = ? AND ticket_id = (SELECT resource_id FROM support_idempotency_keys WHERE scope = ? AND idempotency_key = ? AND request_hash = ?))")
          .bind(createdAt, input.originAiConversationId, input.originAiConversationId, scope, input.idempotencyKey, requestHash),
      ] : []),
      ...(input.customerPrincipalId ? [database.prepare(
        `INSERT INTO support_conversation_participants
          (conversation_id, principal_id, participant_role, joined_at, left_at)
         SELECT ?, ?, 'customer', ?, NULL WHERE EXISTS (SELECT 1 FROM support_tickets WHERE ticket_id=? AND human_conversation_id=?)
         ON CONFLICT(conversation_id,principal_id) DO UPDATE SET participant_role='customer',left_at=NULL`,
      ).bind(humanConversationId, input.customerPrincipalId, createdAt, ticketId, humanConversationId)] : []),
      database.prepare(
        `INSERT INTO support_audit_events
          (audit_event_id, actor_principal_id, target_type, target_id, action, details_json, request_id, created_at)
         SELECT ?, ?, 'ticket', ?, 'ticket.created', ?, NULL, ? WHERE EXISTS (SELECT 1 FROM support_tickets WHERE ticket_id=?)`,
      ).bind(auditEventId, input.customerPrincipalId ?? null, ticketId, payload, createdAt, ticketId),
      database.prepare(
        `INSERT INTO support_outbox
          (event_id, aggregate_type, aggregate_id, event_type, event_key, payload_json,
           status, attempts, available_at, created_at)
         SELECT ?, 'ticket', ?, 'ticket.created', ?, ?, 'pending', 0, ?, ? WHERE EXISTS (SELECT 1 FROM support_tickets WHERE ticket_id=?) AND EXISTS (SELECT 1 FROM support_idempotency_keys WHERE scope=? AND idempotency_key=? AND resource_id=?)`,
      ).bind(outboxEventId, ticketId, `ticket.created:${ticketId}`, payload, createdAt, createdAt, ticketId, scope, input.idempotencyKey, ticketId),
    ]);
    if (results.some((result) => !result.success)) throw new Error("Ticket creation batch failed");
  } catch {
    // The unique source-conversation constraint arbitrates concurrent handoffs.
    // D1 batch rollback guarantees the losing request leaves no ticket,
    // conversation, audit/outbox event, counter increment, or idempotency key.
    if (input.originAiConversationId) {
      const existingHandoff = await database.prepare(
        "SELECT ticket_id FROM support_tickets WHERE origin_ai_conversation_id = ? LIMIT 1",
      ).bind(input.originAiConversationId).first<{ ticket_id: string }>();
      if (existingHandoff) {
        throw new HttpError(409, "ai_handoff_unavailable", "This AI conversation has already been handed off.");
      }
    }
    throw new HttpError(503, "ticket_create_failed", "The support ticket could not be created.");
  }

  const key = await database.prepare("SELECT request_hash AS requestHash,resource_id AS resourceId FROM support_idempotency_keys WHERE scope=? AND idempotency_key=? LIMIT 1").bind(scope,input.idempotencyKey).first<{requestHash:string;resourceId:string|null}>();
  if (!key || key.requestHash !== requestHash || !key.resourceId) throw new HttpError(409, "idempotency_key_conflict", "This Idempotency-Key was already used for a different ticket request.");
  const created = await database.prepare("SELECT ticket_id AS ticketId,ticket_number AS ticketNumber,human_conversation_id AS humanConversationId,created_at AS createdAt,status AS status,assigned_agent_principal_id AS assignedAgentPrincipalId FROM support_tickets WHERE ticket_id=? LIMIT 1").bind(key.resourceId).first<{ticketId:string;ticketNumber:string;humanConversationId:string;createdAt:string;status:string;assignedAgentPrincipalId:string|null}>();
  if (!created?.ticketNumber || !created.humanConversationId) throw new HttpError(503, "ticket_confirmation_failed", "The saved ticket could not be confirmed.");
  // Ticket persistence is authoritative. A transient routing failure must not
  // make the caller retry creation and accidentally open a duplicate ticket.
  const isNew = key.resourceId === ticketId;
  try {
    if (isNew) await routeWaitingSupportTicket(database, ticketId);
  } catch {
    // The ticket.created outbox event remains available for later queue recovery.
  }
  const finalState = await database.prepare("SELECT status,assigned_agent_principal_id AS assignedAgentPrincipalId FROM support_tickets WHERE ticket_id=? LIMIT 1")
    .bind(created.ticketId).first<{ status: string; assignedAgentPrincipalId: string | null }>();
  if (!finalState) throw new HttpError(503, "ticket_confirmation_failed", "The saved ticket could not be confirmed.");
  return { ticketId: created.ticketId, ticketNumber: created.ticketNumber, humanConversationId: created.humanConversationId, status: finalState.status, createdAt: created.createdAt,
    assignedAgentPrincipalId: finalState.assignedAgentPrincipalId, created: isNew };
}
