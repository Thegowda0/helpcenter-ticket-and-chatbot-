import { HttpError } from "../http/errors";
import { appendSupportMessage } from "./messages";

type LiveChatRow = {
  liveChatId: string;
  conversationId: string;
  status: "waiting" | "accepted" | "ended" | "expired";
  assignedAgentPrincipalId: string | null;
  requestedAt: string;
};

function isValidIdempotencyKey(value: string): boolean {
  return value.length >= 16 && value.length <= 128 && /^[A-Za-z0-9._:-]+$/.test(value);
}

async function requestHash(subject: string, originAiConversationId?: string | null): Promise<string> {
  const payload = originAiConversationId ? { subject, originAiConversationId } : { subject };
  const bytes = new TextEncoder().encode(JSON.stringify(payload));
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function ensureAiHandoffSummary(database: D1Database, chat: LiveChatRow, originAiConversationId?: string | null, createdAt = new Date().toISOString()): Promise<void> {
  if (!originAiConversationId) return;
  const page = await database.prepare("SELECT sender_type AS senderType, content FROM support_messages WHERE conversation_id=? AND visibility='public' AND deleted_at IS NULL ORDER BY conversation_sequence ASC LIMIT 100")
    .bind(originAiConversationId).all<{senderType:string;content:string}>();
  const messages = page.results ?? [];
  const firstConcern = messages.find(message => message.senderType === "customer" || message.senderType === "visitor")?.content?.trim() || "No customer message was recorded before escalation.";
  const recent = messages.slice(-8).map(message => {
    const speaker = message.senderType === "customer" || message.senderType === "visitor" ? "Customer" : message.senderType === "assistant" ? "AI assistant" : "Support";
    return speaker + ": " + message.content.replace(/\s+/g," ").slice(0,700);
  });
  const summary = ["PRIVATE AI-TO-HUMAN HANDOFF SUMMARY","Original customer concern: " + firstConcern.slice(0,1800),"Recent conversation context:",...(recent.length ? recent : ["No additional AI conversation messages."]),"Source AI conversation: " + originAiConversationId].join("\n");
  await appendSupportMessage(database,{conversationId:chat.conversationId,senderType:"system",messageKind:"handoff_summary",visibility:"internal",content:summary.slice(0,19000),clientMessageId:"ai-handoff-summary-"+chat.liveChatId,createdAt});
}

export async function createLiveChatRequest(
  database: D1Database,
  input: { customerPrincipalId: string; subject: string; idempotencyKey: string; originAiConversationId?: string | null; guestOwner?: { visitorKeyHash: string; visitorSessionHash: string } },
  now = new Date(),
): Promise<LiveChatRow & { created: boolean }> {
  if (!isValidIdempotencyKey(input.idempotencyKey)) {
    throw new HttpError(400, "idempotency_key_required", "A valid Idempotency-Key header is required to start a live chat.");
  }
  const hash = await requestHash(input.subject,input.originAiConversationId);
  const scope = "live_chat_create:" + input.customerPrincipalId;
  const createdAt = now.toISOString();
  const expiresAt = new Date(now.getTime() + 24 * 60 * 60 * 1000).toISOString();
  const prior = await database.prepare("SELECT request_hash AS requestHash, resource_id AS resourceId FROM support_idempotency_keys WHERE scope=? AND idempotency_key=? AND expires_at>? LIMIT 1")
    .bind(scope,input.idempotencyKey,createdAt).first<{requestHash:string;resourceId:string|null}>();
  if (prior) {
    if (prior.requestHash !== hash || !prior.resourceId) throw new HttpError(409,"idempotency_key_conflict","This Idempotency-Key was already used for a different live-chat request.");
    const existing = await database.prepare("SELECT live_chat_id AS liveChatId,conversation_id AS conversationId,status,assigned_agent_principal_id AS assignedAgentPrincipalId,requested_at AS requestedAt FROM support_live_chat_requests WHERE live_chat_id=? AND customer_principal_id=? LIMIT 1")
      .bind(prior.resourceId,input.customerPrincipalId).first<LiveChatRow>();
    if (!existing) throw new HttpError(503,"live_chat_create_incomplete","The saved live-chat request could not be loaded.");
    await ensureAiHandoffSummary(database,existing,input.originAiConversationId,createdAt);
    return {...existing,created:false};
  }
  if (input.originAiConversationId) {
    const source = await database.prepare(
      "SELECT principal_id AS principalId,visitor_key_hash AS visitorKeyHash,visitor_session_hash AS visitorSessionHash,conversation_type AS conversationType,status " +
      "FROM support_conversations WHERE conversation_id=? LIMIT 1",
    ).bind(input.originAiConversationId).first<{
      principalId:string|null;visitorKeyHash:string|null;visitorSessionHash:string|null;conversationType:string;status:string;
    }>();
    const ownsSource = input.guestOwner
      ? source?.principalId === null &&
        source?.visitorKeyHash === input.guestOwner.visitorKeyHash &&
        source?.visitorSessionHash === input.guestOwner.visitorSessionHash
      : source?.principalId === input.customerPrincipalId;
    if (!source || !ownsSource || source.conversationType !== "ai" || !["active","paused"].includes(source.status)) {
      throw new HttpError(409,"ai_escalation_unavailable","This AI conversation is not available for live-agent escalation.");
    }
  }
  const conversationId = crypto.randomUUID();
  const liveChatId = crypto.randomUUID();
  const eventId = crypto.randomUUID();
  const payload = JSON.stringify({
    live_chat_id: liveChatId,
    conversation_id: conversationId,
    customer_principal_id: input.customerPrincipalId,
  });

  let results: Awaited<ReturnType<D1Database["batch"]>>;
  try {
    results = await database.batch([
    database.prepare(`INSERT INTO support_idempotency_keys
      (scope, idempotency_key, request_hash, resource_id, response_json, created_at, expires_at)
      VALUES (?, ?, ?, ?, NULL, ?, ?)
      ON CONFLICT(scope, idempotency_key) DO UPDATE SET
        request_hash = excluded.request_hash,
        resource_id = excluded.resource_id,
        response_json = NULL,
        created_at = excluded.created_at,
        expires_at = excluded.expires_at
      WHERE support_idempotency_keys.expires_at IS NOT NULL
        AND support_idempotency_keys.expires_at <= excluded.created_at`)
      .bind(scope, input.idempotencyKey, hash, liveChatId, createdAt, expiresAt),
    database.prepare(`INSERT INTO support_conversations
      (conversation_id, principal_id, conversation_type, status, title, last_committed_sequence, message_count, created_at, updated_at)
      SELECT ?, ?, 'human', 'active', ?, 0, 0, ?, ?
      WHERE changes() = 1 AND EXISTS (
        SELECT 1 FROM support_idempotency_keys
        WHERE scope = ? AND idempotency_key = ? AND request_hash = ? AND resource_id = ?
      )`).bind(conversationId, input.customerPrincipalId, input.subject || "Live chat", createdAt, createdAt, scope, input.idempotencyKey, hash, liveChatId),
    database.prepare(`INSERT INTO support_conversation_participants
      (conversation_id, principal_id, participant_role, joined_at, left_at)
      SELECT ?, ?, 'customer', ?, NULL WHERE changes() = 1
        AND EXISTS (SELECT 1 FROM support_conversations WHERE conversation_id = ?)`)
      .bind(conversationId, input.customerPrincipalId, createdAt, conversationId),
    database.prepare(`INSERT INTO support_live_chat_requests
      (live_chat_id, conversation_id, customer_principal_id, origin_ai_conversation_id, status, requested_at, updated_at)
      SELECT ?, ?, ?, ?, 'waiting', ?, ? WHERE changes() = 1
        AND EXISTS (SELECT 1 FROM support_conversation_participants WHERE conversation_id = ? AND principal_id = ?)
        AND (? IS NULL OR EXISTS (SELECT 1 FROM support_conversations WHERE conversation_id=? AND (principal_id=? OR (principal_id IS NULL AND visitor_key_hash=? AND visitor_session_hash=?)) AND conversation_type='ai' AND status IN ('active','paused')))`)
      .bind(liveChatId, conversationId, input.customerPrincipalId, input.originAiConversationId ?? null, createdAt, createdAt, conversationId, input.customerPrincipalId, input.originAiConversationId ?? null, input.originAiConversationId ?? null, input.customerPrincipalId, input.guestOwner?.visitorKeyHash ?? null, input.guestOwner?.visitorSessionHash ?? null),
    database.prepare(`INSERT INTO support_outbox
      (event_id, aggregate_type, aggregate_id, event_type, event_key, payload_json, status, attempts, available_at, created_at)
      SELECT ?, 'conversation', ?, 'live_chat.requested', ?, ?, 'pending', 0, ?, ?
      WHERE changes() = 1 AND EXISTS (SELECT 1 FROM support_live_chat_requests WHERE live_chat_id = ?)`)
      .bind(eventId, conversationId, "live_chat.requested:" + liveChatId, payload, createdAt, createdAt, liveChatId),
    ...(input.originAiConversationId ? [
      database.prepare("UPDATE support_conversations SET status='converted',updated_at=? WHERE conversation_id=? AND principal_id IS ? AND visitor_key_hash IS ? AND visitor_session_hash IS ? AND conversation_type='ai' AND status IN ('active','paused') AND EXISTS (SELECT 1 FROM support_live_chat_requests WHERE origin_ai_conversation_id=? AND live_chat_id=?)")
        .bind(createdAt,input.originAiConversationId,input.guestOwner ? null : input.customerPrincipalId,input.guestOwner?.visitorKeyHash ?? null,input.guestOwner?.visitorSessionHash ?? null,input.originAiConversationId,liveChatId),
      database.prepare("UPDATE support_ai_response_jobs SET status='blocked',lease_token=NULL,lease_expires_at=NULL,last_error_code='conversation_escalated',updated_at=? WHERE conversation_id=? AND status IN ('pending','processing') AND EXISTS (SELECT 1 FROM support_live_chat_requests WHERE origin_ai_conversation_id=? AND live_chat_id=?)")
        .bind(createdAt,input.originAiConversationId,input.originAiConversationId,liveChatId),
    ] : []),
    ]);
  } catch {
    if (input.originAiConversationId) {
      const existingHandoff = await database.prepare("SELECT live_chat_id FROM support_live_chat_requests WHERE origin_ai_conversation_id=? LIMIT 1")
        .bind(input.originAiConversationId).first<{live_chat_id:string}>();
      if (existingHandoff) throw new HttpError(409,"ai_escalation_unavailable","This AI conversation has already been escalated to live support.");
    }
    throw new HttpError(503,"live_chat_create_failed","Your live-chat request could not be saved.");
  }
  if (results.some((result) => !result.success)) {
    if (input.originAiConversationId) {
      const existingHandoff = await database.prepare("SELECT live_chat_id FROM support_live_chat_requests WHERE origin_ai_conversation_id=? LIMIT 1")
        .bind(input.originAiConversationId).first<{live_chat_id:string}>();
      if (existingHandoff) throw new HttpError(409,"ai_escalation_unavailable","This AI conversation has already been escalated to live support.");
    }
    throw new HttpError(503, "live_chat_create_failed", "Your live-chat request could not be saved.");
  }

  const key = await database.prepare(`SELECT request_hash AS requestHash, resource_id AS resourceId
    FROM support_idempotency_keys WHERE scope = ? AND idempotency_key = ? LIMIT 1`)
    .bind(scope, input.idempotencyKey)
    .first<{ requestHash: string; resourceId: string | null }>();
  if (!key || key.requestHash !== hash || !key.resourceId) {
    throw new HttpError(409, "idempotency_key_conflict", "This Idempotency-Key was already used for a different live-chat request.");
  }
  const chat = await database.prepare(`SELECT live_chat_id AS liveChatId, conversation_id AS conversationId,
      status, assigned_agent_principal_id AS assignedAgentPrincipalId, requested_at AS requestedAt
    FROM support_live_chat_requests WHERE live_chat_id = ? AND customer_principal_id = ? LIMIT 1`)
    .bind(key.resourceId, input.customerPrincipalId)
    .first<LiveChatRow>();
  if (!chat) throw new HttpError(503, "live_chat_create_incomplete", "The saved live-chat request could not be loaded.");
  await ensureAiHandoffSummary(database,chat,input.originAiConversationId,createdAt);
  return { ...chat, created: (results[0].meta.changes ?? 0) === 1 };
}
