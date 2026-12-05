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
 * Expire only requests that are still waiting beyond the configured queue
 * limit. A request that was accepted or otherwise changed concurrently is
 * never expired. The status transition is committed before its close/audit/
 * outbox side effects, and each side-effect batch is idempotent.
 */
export async function expireStaleWaitingLiveChats(
  database: D1Database,
  timeoutSeconds = DEFAULT_QUEUE_TIMEOUT_SECONDS,
  now = new Date(),
): Promise<{ scanned: number; expired: number }> {
  const safeTimeout = Math.min(MAX_QUEUE_TIMEOUT_SECONDS, Math.max(MIN_QUEUE_TIMEOUT_SECONDS, Math.floor(timeoutSeconds)));
  const cutoff = new Date(now.getTime() - safeTimeout * 1000).toISOString();
  const rows = await database.prepare(
    "SELECT live_chat_id AS liveChatId, conversation_id AS conversationId, customer_principal_id AS customerPrincipalId FROM support_live_chat_requests WHERE status='waiting' AND requested_at<=? ORDER BY requested_at ASC LIMIT 100",
  ).bind(cutoff).all<{ liveChatId: string; conversationId: string; customerPrincipalId: string }>();
  if (!rows.success) throw new Error("Unable to inspect waiting live-chat requests");
  let expired = 0;
  for (const row of rows.results) {
    const transition = await database.prepare(
      "UPDATE support_live_chat_requests SET status='expired',ended_at=?,updated_at=? WHERE live_chat_id=? AND status='waiting' AND requested_at<=?",
    ).bind(now.toISOString(), now.toISOString(), row.liveChatId, cutoff).run();
    if (!transition.success) throw new Error("Unable to expire a stale live-chat request");
    if ((transition.meta.changes ?? 0) !== 1) continue;
    const details = JSON.stringify({ live_chat_id: row.liveChatId, reason: "queue_timeout", timeout_seconds: safeTimeout });
    const results = await database.batch([
      database.prepare("UPDATE support_conversations SET status='closed',updated_at=? WHERE conversation_id=? AND status IN ('active','paused')").bind(now.toISOString(), row.conversationId),
      database.prepare("UPDATE support_conversation_participants SET left_at=? WHERE conversation_id=? AND left_at IS NULL").bind(now.toISOString(), row.conversationId),
      database.prepare("INSERT INTO support_audit_events (audit_event_id,actor_principal_id,target_type,target_id,action,details_json,created_at) VALUES (?,NULL,'live_chat',?,'live_chat.queue_expired',?,?)").bind(crypto.randomUUID(), row.liveChatId, details, now.toISOString()),
      database.prepare("INSERT INTO support_outbox (event_id,aggregate_type,aggregate_id,event_type,event_key,payload_json,status,attempts,available_at,created_at) VALUES (?,'conversation',?,'live_chat.expired',?,?,'pending',0,?,?) ON CONFLICT(event_key) DO NOTHING").bind(crypto.randomUUID(), row.conversationId, "live_chat.expired:" + row.liveChatId, details, now.toISOString(), now.toISOString()),
    ]);
    if (results.some((result) => !result.success)) throw new Error("Unable to finalize an expired live-chat request");
    expired++;
  }
  return { scanned: rows.results.length, expired };
}

export function liveChatQueueTimeoutFromEnv(env: Env): number {
  return getLiveChatQueueTimeoutSeconds(env.LIVE_CHAT_QUEUE_TIMEOUT_SECONDS);
}
