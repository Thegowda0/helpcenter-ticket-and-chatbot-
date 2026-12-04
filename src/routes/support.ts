import type { Env } from "../env";
import { authenticateSupportSession } from "../auth/sessions";
import { loadAuthorizationContext, requireAnyRole } from "../auth/authorization";
import { HttpError } from "../http/errors";
import { jsonResponse } from "../http/json";
import { readJson } from "../http/body";
import { appendSupportMessage } from "../support/messages";
import { assignSupportTicket, listSupportMessages, markSupportConversationRead } from "../support/operations";
import { readAgentPresence, updateAgentPresence } from "../support/agent-presence";

const TICKET_STATUSES = ["queued", "pending_email", "active", "waiting_agent", "waiting_customer", "closed", "archived", "converted"] as const;

function bearer(request: Request): string {
  const value = request.headers.get("authorization") ?? "";
  const match = /^Bearer ([A-Za-z0-9_-]{40,64})$/.exec(value);
  if (!match) throw new HttpError(401, "authentication_required", "A valid support session is required.");
  return match[1];
}

async function auth(request: Request, env: Env) {
  if (!env.DB) throw new HttpError(503, "database_not_configured", "The support database is not configured.");
  const session = await authenticateSupportSession(env.DB, bearer(request));
  const context = await loadAuthorizationContext(env.DB, session);
  return { database: env.DB, context };
}

async function canReadConversation(
  database: D1Database,
  conversationId: string,
  principalId: string,
  roles: string[],
): Promise<{ internal: boolean; participant: boolean }> {
  const conversation = await database.prepare(
    `SELECT c.conversation_id,
            EXISTS (SELECT 1 FROM support_conversation_participants p
                     WHERE p.conversation_id = c.conversation_id
                       AND p.principal_id = ? AND p.left_at IS NULL) AS is_participant,
            EXISTS (SELECT 1 FROM support_tickets t
                     WHERE t.human_conversation_id = c.conversation_id
                       AND t.assigned_agent_principal_id = ?) AS is_assigned_agent,
            EXISTS (SELECT 1 FROM support_tickets t
                     WHERE t.human_conversation_id = c.conversation_id) AS is_human_ticket
       FROM support_conversations c WHERE c.conversation_id = ? LIMIT 1`,
  ).bind(principalId, principalId, conversationId)
    .first<{ conversation_id: string; is_participant: number; is_assigned_agent: number; is_human_ticket: number }>();
  if (!conversation) throw new HttpError(404, "conversation_not_found", "The conversation was not found.");
  const elevated = roles.some((role) => ["supervisor", "admin"].includes(role));
  const agentCanViewHistory = roles.includes("agent") && conversation.is_human_ticket === 1;
  if (!conversation.is_participant && !conversation.is_assigned_agent && !elevated && !agentCanViewHistory) {
    throw new HttpError(403, "conversation_access_denied", "You cannot access this conversation.");
  }
  return {
    participant: conversation.is_participant === 1,
    internal: elevated || (conversation.is_assigned_agent === 1 && roles.includes("agent")),
  };
}

async function listTickets(
  database: D1Database,
  context: { principalId: string; principalType: string; roles: string[] },
  url: URL,
): Promise<Response> {
  const customer = context.principalType === "customer";
  if (customer) requireAnyRole(context as never, ["customer"]);
  else requireAnyRole(context as never, ["agent", "supervisor", "admin"]);

  const rawLimit = url.searchParams.get("limit");
  const limit = rawLimit === null ? 25 : Number(rawLimit);
  if (!Number.isInteger(limit) || limit < 1 || limit > 50) {
    throw new HttpError(400, "invalid_ticket_page_size", "Ticket page size must be between 1 and 50.");
  }
  const status = url.searchParams.get("status");
  if (status && !TICKET_STATUSES.includes(status as typeof TICKET_STATUSES[number])) {
    throw new HttpError(400, "invalid_ticket_status_filter", "The ticket status filter is invalid.");
  }
  const search = (url.searchParams.get("q") ?? "").trim();
  if (search.length > 100) throw new HttpError(400, "invalid_ticket_search", "Ticket search must be 100 characters or fewer.");
  const queue = url.searchParams.get("queue") ?? "all";
  if (!["all", "assigned", "unassigned", "closed_by_me"].includes(queue)) {
    throw new HttpError(400, "invalid_ticket_queue", "The ticket queue filter is invalid.");
  }
  if (customer && queue !== "all") {
    throw new HttpError(403, "staff_queue_only", "Ticket queue filters are available to support staff only.");
  }
  const before = url.searchParams.get("before");
  const beforeId = url.searchParams.get("beforeId");
  if ((before && !beforeId) || (!before && beforeId)) {
    throw new HttpError(400, "invalid_ticket_cursor", "Both before and beforeId are required for pagination.");
  }
  if (before && (Number.isNaN(Date.parse(before)) || !/^[A-Za-z0-9._:-]{1,128}$/.test(beforeId ?? ""))) {
    throw new HttpError(400, "invalid_ticket_cursor", "The ticket pagination cursor is invalid.");
  }

  const rows = await database.prepare(
    `SELECT t.ticket_id AS ticketId, t.ticket_number AS ticketNumber,
            t.subject, t.status, t.priority,
            t.assigned_agent_name_snapshot AS assignedAgentName,
            t.last_activity_at AS lastActivityAt, t.created_at AS createdAt,
            t.unread_customer_count AS unreadCustomerCount,
            t.unread_agent_count AS unreadAgentCount,
            (SELECT m.content FROM support_messages m
              WHERE m.ticket_id = t.ticket_id AND m.visibility = 'public' AND m.deleted_at IS NULL
              ORDER BY m.ticket_sequence DESC LIMIT 1) AS latestMessage
       FROM support_tickets t
      WHERE (? IS NULL OR t.customer_principal_id = ?)
        AND (? IS NULL OR t.status = ?)
        AND (? = '' OR t.ticket_number LIKE '%' || ? || '%' OR t.subject LIKE '%' || ? || '%')
        AND (
          ? = 'all'
          OR (? = 'assigned' AND t.assigned_agent_principal_id = ? AND t.status NOT IN ('closed', 'archived', 'converted'))
          OR (? = 'unassigned' AND t.assigned_agent_principal_id IS NULL AND t.status NOT IN ('closed', 'archived', 'converted'))
          OR (? = 'closed_by_me' AND t.closed_by_principal_id = ? AND t.status IN ('closed', 'archived'))
        )
        AND (? IS NULL OR t.last_activity_at < ? OR (t.last_activity_at = ? AND t.ticket_id < ?))
      ORDER BY t.last_activity_at DESC, t.ticket_id DESC
      LIMIT ?`,
  ).bind(
    customer ? context.principalId : null, customer ? context.principalId : null,
    status, status, search, search, search,
    customer ? 'all' : queue,
    customer ? '' : queue, context.principalId,
    customer ? '' : queue, customer ? '' : queue, context.principalId,
    before, before, before, beforeId, limit + 1,
  ).all<{
    ticketId: string; ticketNumber: string; subject: string; status: string; priority: string;
    assignedAgentName: string | null; lastActivityAt: string; createdAt: string;
    unreadCustomerCount: number; unreadAgentCount: number; latestMessage: string | null;
  }>();
  if (!rows.success) throw new HttpError(503, "ticket_list_unavailable", "Tickets could not be loaded.");
  const hasMore = rows.results.length > limit;
  const items = rows.results.slice(0, limit);
  const last = items.at(-1);
  return jsonResponse({
    data: {
      items,
      hasMore,
      nextCursor: hasMore && last ? { before: last.lastActivityAt, beforeId: last.ticketId } : null,
    },
  });
}

async function ticketDetail(
  database: D1Database,
  context: { principalId: string; principalType: string; roles: string[] },
  ticketId: string,
): Promise<Response> {
  if (context.principalType === "customer") requireAnyRole(context as never, ["customer"]);
  else requireAnyRole(context as never, ["agent", "supervisor", "admin"]);

  const ticket = await database.prepare(
    `SELECT t.ticket_id AS ticketId, t.ticket_number AS ticketNumber,
            t.customer_principal_id AS customerPrincipalId,
            t.subject, t.initial_concern AS initialConcern,
            t.status, t.priority,
            t.assigned_agent_principal_id AS assignedAgentPrincipalId,
            t.assigned_agent_name_snapshot AS assignedAgentName,
            t.human_conversation_id AS humanConversationId,
            t.origin_ai_conversation_id AS originAiConversationId,
            t.first_response_due_at AS firstResponseDueAt,
            t.resolution_due_at AS resolutionDueAt,
            t.first_response_at AS firstResponseAt,
            t.resolved_at AS resolvedAt, t.closed_at AS closedAt,
            t.last_activity_at AS lastActivityAt, t.created_at AS createdAt,
            t.unread_customer_count AS unreadCustomerCount,
            t.unread_agent_count AS unreadAgentCount
       FROM support_tickets t WHERE t.ticket_id = ? LIMIT 1`,
  ).bind(ticketId).first<{
    ticketId: string; ticketNumber: string; customerPrincipalId: string | null;
    subject: string; initialConcern: string; status: string; priority: string;
    assignedAgentPrincipalId: string | null; assignedAgentName: string | null;
    humanConversationId: string | null; originAiConversationId: string | null;
    firstResponseDueAt: string | null; resolutionDueAt: string | null;
    firstResponseAt: string | null; resolvedAt: string | null; closedAt: string | null;
    lastActivityAt: string; createdAt: string; unreadCustomerCount: number; unreadAgentCount: number;
  }>();
  if (!ticket) throw new HttpError(404, "ticket_not_found", "The ticket was not found.");
  if (context.principalType === "customer" && ticket.customerPrincipalId !== context.principalId) {
    throw new HttpError(404, "ticket_not_found", "The ticket was not found.");
  }
  if (ticket.humanConversationId) {
    await canReadConversation(database, ticket.humanConversationId, context.principalId, context.roles);
  }
  const { customerPrincipalId: _owner, ...safeTicket } = ticket;
  return jsonResponse({ data: safeTicket });
}

export async function supportApiRoute(request: Request, env: Env): Promise<Response | null> {
  const url = new URL(request.url);
  const messageMatch = /^\/v1\/conversations\/([A-Za-z0-9._:-]{1,128})\/messages$/.exec(url.pathname);
  const readMatch = /^\/v1\/conversations\/([A-Za-z0-9._:-]{1,128})\/read$/.exec(url.pathname);
  const assignmentMatch = /^\/v1\/tickets\/([A-Za-z0-9._:-]{1,128})\/assignment$/.exec(url.pathname);
  const ticketDetailMatch = /^\/v1\/tickets\/([A-Za-z0-9._:-]{1,128})$/.exec(url.pathname);
  const ticketListMatch = url.pathname === "/v1/tickets";
  const presenceMatch = url.pathname === "/v1/agent/presence";
  if (!messageMatch && !readMatch && !assignmentMatch && !ticketDetailMatch && !ticketListMatch && !presenceMatch) return null;

  const { database, context } = await auth(request, env);

  if (presenceMatch && (request.method === "GET" || request.method === "PUT")) {
    requireAnyRole(context as never, ["agent", "supervisor", "admin"]);
    if (request.method === "GET") return jsonResponse({ data: await readAgentPresence(database, context.principalId) });
    const body = await readJson<{ isAvailable?: boolean; dailyAvailableFrom?: string | null; dailyAvailableUntil?: string | null; timezone?: string }>(request, 4096);
    if (typeof body.isAvailable !== "boolean") throw new HttpError(400, "availability_required", "Choose whether you are available.");
    const data = await updateAgentPresence(database, context.principalId, { isAvailable: body.isAvailable, dailyAvailableFrom: body.dailyAvailableFrom, dailyAvailableUntil: body.dailyAvailableUntil, timezone: body.timezone });
    return jsonResponse({ data });
  }

  if (ticketListMatch && request.method === "GET") return listTickets(database, context, url);
  if (ticketDetailMatch && request.method === "GET") {
    return ticketDetail(database, context, ticketDetailMatch[1]);
  }

  if (messageMatch && request.method === "GET") {
    const conversationId = messageMatch[1];
    const access = await canReadConversation(database, conversationId, context.principalId, context.roles);
    const rawAfter = url.searchParams.get("after");
    const rawLimit = url.searchParams.get("limit");
    const afterSequence = rawAfter === null ? 0 : Number(rawAfter);
    const limit = rawLimit === null ? 50 : Number(rawLimit);
    const page = await listSupportMessages(database, {
      conversationId, afterSequence, limit, includeInternal: access.internal,
    });
    return jsonResponse({ data: page });
  }

  if (messageMatch && request.method === "POST") {
    const conversationId = messageMatch[1];
    await canReadConversation(database, conversationId, context.principalId, context.roles);
    const body = await readJson<{
      content?: string;
      clientMessageId?: string;
      messageKind?: "message" | "internal_note";
    }>(request, 24_000);
    const clientMessageId = body.clientMessageId ?? request.headers.get("idempotency-key") ?? undefined;
    if (typeof body.content !== "string" || !body.content.trim()) {
      throw new HttpError(400, "message_content_required", "A message cannot be empty.");
    }
    if (body.messageKind !== undefined && !["message", "internal_note"].includes(body.messageKind)) {
      throw new HttpError(400, "invalid_message_kind", "This message type is not supported.");
    }

    const target = await database.prepare(
      `SELECT c.conversation_type AS conversationType,
              c.principal_id AS ownerPrincipalId,
              c.status AS conversationStatus,
              t.ticket_id AS ticketId,
              t.status AS ticketStatus
         FROM support_conversations c
         LEFT JOIN support_tickets t ON t.human_conversation_id = c.conversation_id
        WHERE c.conversation_id = ? LIMIT 1`,
    ).bind(conversationId).first<{
      conversationType: "ai" | "human";
      ownerPrincipalId: string | null;
      conversationStatus: string;
      ticketId: string | null;
      ticketStatus: string | null;
    }>();
    if (!target) throw new HttpError(404, "conversation_not_found", "The conversation was not found.");
    if (!["active", "paused"].includes(target.conversationStatus) ||
        (target.ticketStatus !== null && ["closed", "archived", "converted"].includes(target.ticketStatus))) {
      throw new HttpError(409, "conversation_not_writable", "This conversation is no longer accepting messages.");
    }

    let senderType: "customer" | "agent";
    let visibility: "public" | "internal" = "public";
    let messageKind: "message" | "internal_note" = "message";
    if (context.principalType === "customer") {
      requireAnyRole(context as never, ["customer"]);
      if (target.ownerPrincipalId !== context.principalId) {
        throw new HttpError(403, "conversation_access_denied", "You cannot send messages to this conversation.");
      }
      if (target.conversationType === "human" && !target.ticketId) {
        throw new HttpError(409, "ticket_context_missing", "The support ticket for this conversation is unavailable.");
      }
      if (body.messageKind === "internal_note") {
        throw new HttpError(403, "internal_note_forbidden", "Customers cannot create internal notes.");
      }
      senderType = "customer";
    } else {
      requireAnyRole(context as never, ["agent", "supervisor", "admin"]);
      if (target.conversationType !== "human" || !target.ticketId) {
        throw new HttpError(403, "agent_conversation_write_denied", "Agents can only reply to human support tickets.");
      }
      const access = await canReadConversation(database, conversationId, context.principalId, context.roles);
      if (!access.internal) {
        throw new HttpError(403, "ticket_assignment_required", "Only the assigned agent or an elevated support user can reply.");
      }
      senderType = "agent";
      if (body.messageKind === "internal_note") {
        visibility = "internal";
        messageKind = "internal_note";
      }
    }

    const saved = await appendSupportMessage(database, {
      conversationId,
      ticketId: target.ticketId,
      senderPrincipalId: context.principalId,
      senderType,
      messageKind,
      visibility,
      content: body.content,
      clientMessageId,
    });
    return jsonResponse({ data: saved }, { status: saved.duplicate ? 200 : 201 });
  }

  if (readMatch && request.method === "POST") {
    const conversationId = readMatch[1];
    const access = await canReadConversation(database, conversationId, context.principalId, context.roles);
    if (!access.participant) {
      throw new HttpError(403, "read_receipt_participant_required", "Only active conversation participants can update a read receipt.");
    }
    const body = await readJson<{ throughSequence?: number }>(request, 4096);
    const result = await markSupportConversationRead(
      database, conversationId, context.principalId, body.throughSequence as number,
    );
    return jsonResponse({ data: result });
  }

  if (assignmentMatch && request.method === "POST") {
    requireAnyRole(context as never, ["supervisor", "admin"]);
    const body = await readJson<{
      agentPrincipalId?: string;
      assignmentType?: "manual" | "automatic" | "claim" | "transfer" | "restore";
    }>(request, 4096);
    if (!body.agentPrincipalId) throw new HttpError(400, "assignment_target_required", "An agent must be selected.");
    const result = await assignSupportTicket(database, {
      ticketId: assignmentMatch[1],
      agentPrincipalId: body.agentPrincipalId,
      actorPrincipalId: context.principalId,
      assignmentType: body.assignmentType ?? "manual",
    });
    return jsonResponse({ data: result }, { status: 201 });
  }

  throw new HttpError(405, "method_not_allowed", "This method is not supported for this endpoint.");
}
