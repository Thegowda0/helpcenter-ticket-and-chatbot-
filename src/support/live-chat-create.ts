import { HttpError } from "../http/errors";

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

async function requestHash(subject: string): Promise<string> {
  const bytes = new TextEncoder().encode(JSON.stringify({ subject }));
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export async function createLiveChatRequest(
  database: D1Database,
  input: { customerPrincipalId: string; subject: string; idempotencyKey: string },
  now = new Date(),
): Promise<LiveChatRow & { created: boolean }> {
  if (!isValidIdempotencyKey(input.idempotencyKey)) {
    throw new HttpError(400, "idempotency_key_required", "A valid Idempotency-Key header is required to start a live chat.");
  }
  const hash = await requestHash(input.subject);
  const scope = "live_chat_create:" + input.customerPrincipalId;
  const createdAt = now.toISOString();
  const expiresAt = new Date(now.getTime() + 24 * 60 * 60 * 1000).toISOString();
  const conversationId = crypto.randomUUID();
  const liveChatId = crypto.randomUUID();
  const eventId = crypto.randomUUID();
  const payload = JSON.stringify({
    live_chat_id: liveChatId,
    conversation_id: conversationId,
    customer_principal_id: input.customerPrincipalId,
  });

  const results = await database.batch([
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
      (live_chat_id, conversation_id, customer_principal_id, status, requested_at, updated_at)
      SELECT ?, ?, ?, 'waiting', ?, ? WHERE changes() = 1
        AND EXISTS (SELECT 1 FROM support_conversation_participants WHERE conversation_id = ? AND principal_id = ?)`)
      .bind(liveChatId, conversationId, input.customerPrincipalId, createdAt, createdAt, conversationId, input.customerPrincipalId),
    database.prepare(`INSERT INTO support_outbox
      (event_id, aggregate_type, aggregate_id, event_type, event_key, payload_json, status, attempts, available_at, created_at)
      SELECT ?, 'conversation', ?, 'live_chat.requested', ?, ?, 'pending', 0, ?, ?
      WHERE changes() = 1 AND EXISTS (SELECT 1 FROM support_live_chat_requests WHERE live_chat_id = ?)`)
      .bind(eventId, conversationId, "live_chat.requested:" + liveChatId, payload, createdAt, createdAt, liveChatId),
  ]);
  if (results.some((result) => !result.success)) {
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
  return { ...chat, created: (results[0].meta.changes ?? 0) === 1 };
}
