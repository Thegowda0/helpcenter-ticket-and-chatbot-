import type { Env } from "../env";
import { authenticateSupportSession } from "../auth/sessions";
import { loadAuthorizationContext, requireAnyRole } from "../auth/authorization";
import { HttpError } from "../http/errors";
import { jsonResponse } from "../http/json";
import { readJson } from "../http/body";
import { appendSupportMessage } from "../support/messages";
import { assignSupportTicket, listSupportMessages, markSupportConversationRead } from "../support/operations";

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
  return { database: env.DB, session, context };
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
                       AND t.assigned_agent_principal_id = ?) AS is_assigned_agent
       FROM support_conversations c WHERE c.conversation_id = ? LIMIT 1`,
  ).bind(principalId, principalId, conversationId)
    .first<{ conversation_id: string; is_participant: number; is_assigned_agent: number }>();
  if (!conversation) throw new HttpError(404, "conversation_not_found", "The conversation was not found.");
  const elevated = roles.some((role) => ["supervisor", "admin"].includes(role));
  if (!conversation.is_participant && !conversation.is_assigned_agent && !elevated) {
    throw new HttpError(403, "conversation_access_denied", "You cannot access this conversation.");
  }
  return {
    participant: conversation.is_participant === 1,
    internal: elevated || (conversation.is_assigned_agent === 1 && roles.includes("agent")),
  };
}

export async function supportApiRoute(request: Request, env: Env): Promise<Response | null> {
  const url = new URL(request.url);
  const messageMatch = /^\/v1\/conversations\/([A-Za-z0-9._:-]{1,128})\/messages$/.exec(url.pathname);
  const readMatch = /^\/v1\/conversations\/([A-Za-z0-9._:-]{1,128})\/read$/.exec(url.pathname);
  const assignmentMatch = /^\/v1\/tickets\/([A-Za-z0-9._:-]{1,128})\/assignment$/.exec(url.pathname);
  if (!messageMatch && !readMatch && !assignmentMatch) return null;

  const { database, context } = await auth(request, env);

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
      requireAnyRole(context, ["customer"]);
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
      requireAnyRole(context, ["agent", "supervisor", "admin"]);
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
    requireAnyRole(context, ["supervisor", "admin"]);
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
