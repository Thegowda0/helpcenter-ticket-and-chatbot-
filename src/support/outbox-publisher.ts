import type { Env } from "../env";
import { publishAblyEvent, type RealtimeEnvelope } from "../realtime/ably";

interface OutboxRow {
  event_id: string;
  aggregate_type: "ticket" | "conversation" | "principal";
  aggregate_id: string;
  event_type: string;
  payload_json: string;
  created_at: string;
  attempts: number;
}

interface RecipientRow { principal_id: string; principal_type: string; }

const MAX_ATTEMPTS = 12;
const LEASE_SECONDS = 45;
const BATCH_SIZE = 40;

export function outboxRetryDelaySeconds(attempt: number): number {
  const safeAttempt = Math.max(1, Math.min(10, Math.floor(attempt)));
  return Math.min(3600, 5 * (2 ** (safeAttempt - 1)));
}

function parsePayload(value: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(value);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? parsed as Record<string, unknown>
      : {};
  } catch {
    return {};
  }
}

async function resolveRecipients(
  database: D1Database,
  row: OutboxRow,
  payload: Record<string, unknown>,
): Promise<{ conversationId: string | null; recipients: RecipientRow[]; visibility: string }> {
  const conversation = await database.prepare(
    `SELECT COALESCE(
       (SELECT t.human_conversation_id FROM support_tickets t WHERE t.ticket_id = ?),
       (SELECT c.conversation_id FROM support_conversations c WHERE c.conversation_id = ?),
       (SELECT c.conversation_id FROM support_conversations c WHERE c.conversation_id = ?)
     ) AS conversationId`,
  ).bind(row.aggregate_type === "ticket" ? row.aggregate_id : "", row.aggregate_type === "conversation" ? row.aggregate_id : "", String(payload.conversation_id ?? "")).first<{ conversationId: string | null }>();
  const conversationId = conversation?.conversationId ?? null;
  if (!conversationId) return { conversationId: null, recipients: [], visibility: "public" };

  let visibility = "public";
  const messageId = typeof payload.message_id === "string" ? payload.message_id : null;
  if (messageId) {
    const message = await database.prepare(
      "SELECT visibility FROM support_messages WHERE message_id = ? LIMIT 1",
    ).bind(messageId).first<{ visibility: string }>();
    visibility = message?.visibility ?? "internal";
  }

  const recipients = await database.prepare(
    `SELECT p.principal_id, p.principal_type
       FROM support_conversation_participants cp
       JOIN support_principals p ON p.principal_id = cp.principal_id
      WHERE cp.conversation_id = ? AND cp.left_at IS NULL AND p.status = 'active'
      UNION
     SELECT p.principal_id, p.principal_type
       FROM support_conversations c
       JOIN support_principals p ON p.principal_id = c.principal_id
      WHERE c.conversation_id = ? AND p.status = 'active'
      UNION
     SELECT p.principal_id, p.principal_type
       FROM support_tickets t
       JOIN support_principals p ON p.principal_id = t.customer_principal_id
      WHERE t.human_conversation_id = ? AND p.status = 'active'`,
  ).bind(conversationId, conversationId, conversationId).all<RecipientRow>();
  if (!recipients.success) throw new Error("Could not resolve realtime recipients");
  let list = recipients.results;
  if (visibility !== "public") list = list.filter((recipient) => recipient.principal_type !== "customer");
  // Waiting live-chat requests must wake the staff inbox even before a
  // specific agent has been selected. This sends only an opaque refresh event.
  if (row.event_type === "live_chat.requested") {
    const staff = await database.prepare(
      `SELECT DISTINCT p.principal_id, p.principal_type
         FROM support_principals p
         JOIN principal_roles pr ON pr.principal_id = p.principal_id
        WHERE p.status = 'active'
          AND p.principal_type IN ('agent', 'admin')
          AND pr.revoked_at IS NULL
          AND pr.role IN ('agent', 'supervisor', 'admin')`,
    ).all<RecipientRow>();
    if (!staff.success) throw new Error("Could not resolve live-chat inbox recipients");
    for (const recipient of staff.results) {
      if (!list.some((item) => item.principal_id === recipient.principal_id)) list.push(recipient);
    }
  }

  const assignedAgent = typeof payload.agent_principal_id === "string" ? payload.agent_principal_id : null;
  if (assignedAgent && !list.some((recipient) => recipient.principal_id === assignedAgent)) {
    const active = await database.prepare(
      "SELECT principal_id, principal_type FROM support_principals WHERE principal_id = ? AND status = 'active' LIMIT 1",
    ).bind(assignedAgent).first<RecipientRow>();
    if (active && (visibility === "public" || active.principal_type !== "customer")) list.push(active);
  }
  return { conversationId, recipients: list, visibility };
}

/**
 * Claims due outbox rows with a short lease, publishes only opaque event metadata,
 * and acknowledges only after every authorized recipient has accepted the event.
 * Message bodies are deliberately never copied into realtime payloads.
 */
export async function flushSupportOutbox(
  env: Env,
  options: { now?: Date; fetcher?: typeof fetch; batchSize?: number } = {},
): Promise<{ claimed: number; delivered: number; retried: number; dead: number }> {
  if (!env.DB || !env.ABLY_API_KEY) return { claimed: 0, delivered: 0, retried: 0, dead: 0 };
  const database = env.DB;
  const now = options.now ?? new Date();
  const nowIso = now.toISOString();
  const leaseUntil = new Date(now.getTime() + LEASE_SECONDS * 1000).toISOString();
  const leaseOwner = crypto.randomUUID();
  const limit = Math.max(1, Math.min(BATCH_SIZE, options.batchSize ?? BATCH_SIZE));
  const claim = await database.prepare(
    `UPDATE support_outbox
        SET status = 'processing', lease_owner = ?, lease_expires_at = ?,
            attempts = attempts + 1
      WHERE event_id IN (
        SELECT event_id FROM support_outbox
         WHERE (status = 'pending' AND available_at <= ?)
            OR (status = 'processing' AND lease_expires_at <= ?)
         ORDER BY created_at ASC LIMIT ?
      )
      RETURNING event_id, aggregate_type, aggregate_id, event_type, payload_json, created_at, attempts`,
  ).bind(leaseOwner, leaseUntil, nowIso, nowIso, limit).all<OutboxRow>();
  if (!claim.success) throw new Error("Could not claim support outbox rows");

  const stats = { claimed: claim.results.length, delivered: 0, retried: 0, dead: 0 };
  for (const row of claim.results) {
    try {
      const payload = parsePayload(row.payload_json);
      const resolved = await resolveRecipients(database, row, payload);
      const data: Record<string, unknown> = {
        eventId: row.event_id,
        eventType: row.event_type,
        aggregateId: row.aggregate_id,
        conversationId: resolved.conversationId,
        occurredAt: row.created_at,
      };
      if (typeof payload.message_id === "string") data.messageId = payload.message_id;
      if (typeof payload.conversation_sequence === "number") data.conversationSequence = payload.conversation_sequence;
      if (typeof payload.ticket_id === "string") data.ticketId = payload.ticket_id;
      if (typeof payload.live_chat_id === "string") data.liveChatId = payload.live_chat_id;
      const envelope: RealtimeEnvelope = {
        eventId: row.event_id,
        eventType: row.event_type,
        aggregateId: row.aggregate_id,
        occurredAt: row.created_at,
        data,
      };
      const recipients = resolved.recipients;
      for (const recipient of recipients) {
        await publishAblyEvent(env, recipient.principal_id, envelope, options.fetcher);
      }
      await database.prepare(
        `UPDATE support_outbox SET status = 'delivered', delivered_at = ?, lease_owner = NULL,
                lease_expires_at = NULL, last_error = NULL
          WHERE event_id = ? AND status = 'processing' AND lease_owner = ?`,
      ).bind(nowIso, row.event_id, leaseOwner).run();
      stats.delivered++;
    } catch (error) {
      const message = (error instanceof Error ? error.message : "Unknown realtime publishing error").slice(0, 500);
      const dead = row.attempts >= MAX_ATTEMPTS;
      const delay = outboxRetryDelaySeconds(row.attempts);
      await database.prepare(
        `UPDATE support_outbox
            SET status = ?, available_at = ?, lease_owner = NULL, lease_expires_at = NULL, last_error = ?
          WHERE event_id = ? AND status = 'processing' AND lease_owner = ?`,
      ).bind(dead ? "dead" : "pending", new Date(now.getTime() + delay * 1000).toISOString(),
        message, row.event_id, leaseOwner).run();
      if (dead) stats.dead++;
      else stats.retried++;
    }
  }
  return stats;
}
