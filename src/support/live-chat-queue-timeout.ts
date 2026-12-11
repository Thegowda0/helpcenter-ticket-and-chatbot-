import type { Env } from "../env";

const DEFAULT_QUEUE_TIMEOUT_SECONDS = 15 * 60;
const MIN_QUEUE_TIMEOUT_SECONDS = 60;
const MAX_QUEUE_TIMEOUT_SECONDS = 24 * 60 * 60;

export function getLiveChatQueueTimeoutSeconds(value?: string): number {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || !Number.isInteger(parsed)) return DEFAULT_QUEUE_TIMEOUT_SECONDS;
  return Math.min(MAX_QUEUE_TIMEOUT_SECONDS, Math.max(MIN_QUEUE_TIMEOUT_SECONDS, parsed));
}

/**
 * Expire stale waiting requests in one D1 transaction per request. The status
 * transition and its closure/audit/outbox effects commit together, so a worker
 * crash cannot strand an expired request without its durable side effects.
 * Stable audit/event IDs make retries safe.
 */
export async function expireStaleWaitingLiveChats(
  database: D1Database,
  timeoutSeconds = DEFAULT_QUEUE_TIMEOUT_SECONDS,
  now = new Date(),
): Promise<{ scanned: number; expired: number }> {
  const safeTimeout = Math.min(MAX_QUEUE_TIMEOUT_SECONDS, Math.max(MIN_QUEUE_TIMEOUT_SECONDS, Math.floor(timeoutSeconds)));
  const timestamp = now.toISOString();
  const cutoff = new Date(now.getTime() - safeTimeout * 1000).toISOString();
  const rows = await database.prepare(
    "SELECT live_chat_id AS liveChatId, conversation_id AS conversationId, customer_principal_id AS customerPrincipalId FROM support_live_chat_requests WHERE status='waiting' AND requested_at<=? AND NOT EXISTS (SELECT 1 FROM support_guest_identities guest WHERE guest.principal_id=support_live_chat_requests.customer_principal_id) ORDER BY requested_at ASC LIMIT 100",
  ).bind(cutoff).all<{ liveChatId: string; conversationId: string; customerPrincipalId: string }>();
  if (!rows.success) throw new Error("Unable to inspect waiting live-chat requests");

  let expired = 0;
  for (const row of rows.results) {
    const details = JSON.stringify({ live_chat_id: row.liveChatId, reason: "queue_timeout", timeout_seconds: safeTimeout });
    const auditId = "live-chat-queue-expired:" + row.liveChatId;
    const eventId = "live-chat-expired:" + row.liveChatId;
    const results = await database.batch([
      database.prepare(
        "UPDATE support_live_chat_requests SET status='expired',ended_at=?,updated_at=? WHERE live_chat_id=? AND status='waiting' AND requested_at<=? AND NOT EXISTS (SELECT 1 FROM support_guest_identities guest WHERE guest.principal_id=support_live_chat_requests.customer_principal_id)",
      ).bind(timestamp, timestamp, row.liveChatId, cutoff),
      database.prepare(
        "UPDATE support_conversations SET status='closed',updated_at=? WHERE conversation_id=? AND status IN ('active','paused') AND EXISTS (SELECT 1 FROM support_live_chat_requests WHERE live_chat_id=? AND status='expired' AND ended_at=?)",
      ).bind(timestamp, row.conversationId, row.liveChatId, timestamp),
      database.prepare(
        "UPDATE support_conversation_participants SET left_at=? WHERE conversation_id=? AND left_at IS NULL AND EXISTS (SELECT 1 FROM support_live_chat_requests WHERE live_chat_id=? AND status='expired' AND ended_at=?)",
      ).bind(timestamp, row.conversationId, row.liveChatId, timestamp),
      database.prepare(
        "INSERT OR IGNORE INTO support_audit_events (audit_event_id,actor_principal_id,target_type,target_id,action,details_json,created_at) SELECT ?,NULL,'live_chat',?,'live_chat.queue_expired',?,? WHERE EXISTS (SELECT 1 FROM support_live_chat_requests WHERE live_chat_id=? AND status='expired' AND ended_at=?)",
      ).bind(auditId, row.liveChatId, details, timestamp, row.liveChatId, timestamp),
      database.prepare(
        "INSERT INTO support_outbox (event_id,aggregate_type,aggregate_id,event_type,event_key,payload_json,status,attempts,available_at,created_at) SELECT ?,'conversation',?,'live_chat.expired',?,?,'pending',0,?,? WHERE EXISTS (SELECT 1 FROM support_live_chat_requests WHERE live_chat_id=? AND status='expired' AND ended_at=?) ON CONFLICT(event_key) DO NOTHING",
      ).bind(eventId, row.conversationId, "live_chat.expired:" + row.liveChatId, details, timestamp, timestamp, row.liveChatId, timestamp),
    ]);
    if (results.some((result) => !result.success)) throw new Error("Unable to finalize an expired live-chat request");
    if ((results[0].meta.changes ?? 0) === 1) expired++;
  }
  return { scanned: rows.results.length, expired };
}

export function liveChatQueueTimeoutFromEnv(env: Env): number {
  return getLiveChatQueueTimeoutSeconds(env.LIVE_CHAT_QUEUE_TIMEOUT_SECONDS);
}
