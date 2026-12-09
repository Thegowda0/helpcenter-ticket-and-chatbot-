import { HttpError } from "../http/errors";

export async function getOutboxOperationsSummary(database: D1Database) {
  const now = new Date().toISOString();
  const [events, recipients, oldest, pushDeliveries, pushOldest, pushReadyOldest, pushSubscriptions, failures, pushFailures] = await Promise.all([
    database.prepare(`SELECT
      SUM(CASE WHEN status = 'pending' THEN 1 ELSE 0 END) AS pending,
      SUM(CASE WHEN status = 'processing' THEN 1 ELSE 0 END) AS processing,
      SUM(CASE WHEN status = 'delivered' THEN 1 ELSE 0 END) AS delivered,
      SUM(CASE WHEN status = 'dead' THEN 1 ELSE 0 END) AS dead,
      COUNT(*) AS total
      FROM support_outbox`).first<Record<string, number>>(),
    database.prepare(`SELECT
      SUM(CASE WHEN status = 'pending' THEN 1 ELSE 0 END) AS pending,
      SUM(CASE WHEN status = 'delivered' THEN 1 ELSE 0 END) AS delivered,
      SUM(CASE WHEN status = 'dead' THEN 1 ELSE 0 END) AS dead,
      COALESCE(SUM(attempts), 0) AS attempts
      FROM support_outbox_deliveries`).first<Record<string, number>>(),
    database.prepare("SELECT MIN(created_at) AS oldestPendingAt FROM support_outbox WHERE status = 'pending'").first<{ oldestPendingAt: string | null }>(),
    database.prepare(`SELECT
      SUM(CASE WHEN status = 'pending' THEN 1 ELSE 0 END) AS pending,
      SUM(CASE WHEN status = 'delivered' THEN 1 ELSE 0 END) AS delivered,
      SUM(CASE WHEN status = 'dead' THEN 1 ELSE 0 END) AS dead,
      SUM(CASE WHEN status = 'pending' AND lease_owner IS NOT NULL AND lease_expires_at > ? THEN 1 ELSE 0 END) AS leased,
      SUM(CASE WHEN status = 'pending' AND (lease_owner IS NULL OR lease_expires_at <= ?) THEN 1 ELSE 0 END) AS ready,
      COALESCE(SUM(attempts), 0) AS attempts
      FROM support_web_push_deliveries`).bind(now, now).first<Record<string, number>>(),
    database.prepare("SELECT MIN(available_at) AS oldestPendingAt FROM support_web_push_deliveries WHERE status = 'pending'").first<{ oldestPendingAt: string | null }>(),
    database.prepare("SELECT MIN(available_at) AS oldestPendingAt FROM support_web_push_deliveries WHERE status = 'pending' AND available_at <= ? AND (lease_owner IS NULL OR lease_expires_at <= ?)").bind(now,now).first<{ oldestPendingAt: string | null }>(),
    database.prepare(`SELECT
      SUM(CASE WHEN revoked_at IS NULL AND (expiration_time IS NULL OR expiration_time > ?) THEN 1 ELSE 0 END) AS active,
      SUM(CASE WHEN revoked_at IS NOT NULL THEN 1 ELSE 0 END) AS revoked,
      SUM(CASE WHEN revoked_at IS NULL AND expiration_time IS NOT NULL AND expiration_time <= ? THEN 1 ELSE 0 END) AS expired,
      SUM(CASE WHEN revoked_at IS NULL AND failure_count >= 3 THEN 1 ELSE 0 END) AS repeatedFailures
      FROM support_push_subscriptions`).bind(String(Date.parse(now)),String(Date.parse(now))).first<Record<string, number>>(),
    database.prepare(`SELECT o.event_id AS eventId, o.event_type AS eventType,
      o.aggregate_type AS aggregateType, o.aggregate_id AS aggregateId,
      o.attempts, o.last_error AS lastError, o.created_at AS createdAt,
      SUM(CASE WHEN d.status = 'dead' THEN 1 ELSE 0 END) AS deadRecipients,
      SUM(CASE WHEN d.status = 'pending' THEN 1 ELSE 0 END) AS pendingRecipients
      FROM support_outbox o LEFT JOIN support_outbox_deliveries d ON d.event_id = o.event_id
      WHERE o.status = 'dead'
      GROUP BY o.event_id ORDER BY o.created_at DESC LIMIT 50`).all(),
    database.prepare(`SELECT
      d.event_id AS eventId,
      d.subscription_id AS subscriptionId,
      d.status AS deliveryStatus,
      d.attempts,
      d.available_at AS availableAt,
      d.last_error AS lastError,
      p.principal_type AS principalType,
      o.event_type AS eventType,
      o.aggregate_type AS aggregateType,
      o.aggregate_id AS aggregateId,
      o.created_at AS eventCreatedAt,
      t.ticket_number AS ticketNumber,
      lc.live_chat_id AS liveChatId
      FROM support_web_push_deliveries d
      JOIN support_push_subscriptions s ON s.subscription_id=d.subscription_id AND s.principal_id=d.principal_id
      JOIN support_principals p ON p.principal_id=d.principal_id
      JOIN support_outbox o ON o.event_id=d.event_id
      LEFT JOIN support_tickets t ON (t.ticket_id=o.aggregate_id OR t.human_conversation_id=o.aggregate_id OR t.ticket_id=json_extract(o.payload_json,'$.ticket_id'))
      LEFT JOIN support_live_chat_requests lc ON lc.conversation_id=COALESCE(t.human_conversation_id,json_extract(o.payload_json,'$.conversation_id'),CASE WHEN o.aggregate_type='conversation' THEN o.aggregate_id END)
      WHERE d.status='dead' OR (d.status='pending' AND d.attempts>0)
      ORDER BY CASE WHEN d.status='dead' THEN 0 ELSE 1 END,d.available_at DESC
      LIMIT 40`).all(),
  ]);
  if (!events || !recipients || !oldest || !pushDeliveries || !pushOldest || !pushReadyOldest || !pushSubscriptions || !failures.success || !pushFailures.success) {
    throw new HttpError(503, "outbox_metrics_unavailable", "Outbox operational metrics could not be loaded.");
  }
  return {
    events: events,
    recipients: recipients,
    oldestPendingAt: oldest?.oldestPendingAt ?? null,
    deadLetters: failures.results,
    webPush: {
      deliveries: pushDeliveries,
      oldestPendingAt: pushOldest.oldestPendingAt ?? null,
      oldestReadyAt: pushReadyOldest.oldestPendingAt ?? null,
      subscriptions: pushSubscriptions,
      recentFailures: pushFailures.results,
    },
  };
}

export async function replayDeadOutboxEvent(
  database: D1Database,
  input: { eventId: string; actorPrincipalId: string; now?: Date },
) {
  const now = (input.now ?? new Date()).toISOString();
  const auditId = crypto.randomUUID();
  const results = await database.batch([
    database.prepare(`UPDATE support_outbox_deliveries
      SET status = 'pending', attempts = 0, available_at = ?, delivered_at = NULL, last_error = NULL
      WHERE event_id = ? AND status = 'dead'`).bind(now, input.eventId),
    database.prepare(`UPDATE support_outbox
      SET status = 'pending', attempts = 0, available_at = ?, lease_owner = NULL,
          lease_expires_at = NULL, delivered_at = NULL, last_error = NULL
      WHERE event_id = ? AND status = 'dead'`).bind(now, input.eventId),
    database.prepare(`INSERT INTO support_audit_events
      (audit_event_id, actor_principal_id, target_type, target_id, action, details_json, created_at)
      SELECT ?, ?, 'outbox_event', ?, 'outbox.dead_letter_replayed', ?, ?
      WHERE EXISTS (SELECT 1 FROM support_outbox WHERE event_id = ? AND status = 'pending')`)
      .bind(auditId, input.actorPrincipalId, input.eventId, JSON.stringify({ replayedAt: now }), now, input.eventId),
  ]);
  if (results.some((result) => !result.success)) {
    throw new HttpError(503, "outbox_replay_failed", "The dead-letter event could not be replayed.");
  }
  if (results[1].meta.changes !== 1) {
    const exists = await database.prepare("SELECT status FROM support_outbox WHERE event_id = ? LIMIT 1")
      .bind(input.eventId).first<{ status: string }>();
    if (!exists) throw new HttpError(404, "outbox_event_not_found", "The outbox event was not found.");
    throw new HttpError(409, "outbox_event_not_dead", "Only dead-letter events can be replayed.");
  }
  return { eventId: input.eventId, status: "pending", replayedAt: now };
}


export async function retryDeadWebPushDelivery(
  database: D1Database,
  input: { eventId: string; subscriptionId: string; actorPrincipalId: string; now?: Date },
) {
  const now = (input.now ?? new Date()).toISOString();
  const auditId = crypto.randomUUID();
  const results = await database.batch([
    database.prepare(`UPDATE support_web_push_deliveries
      SET status='pending',attempts=0,available_at=?,delivered_at=NULL,last_error=NULL,lease_owner=NULL,lease_expires_at=NULL
      WHERE event_id=? AND subscription_id=? AND status='dead'
        AND EXISTS (
          SELECT 1 FROM support_push_subscriptions s
          JOIN support_principals p ON p.principal_id=s.principal_id AND p.status='active'
          WHERE s.subscription_id=support_web_push_deliveries.subscription_id
            AND s.principal_id=support_web_push_deliveries.principal_id
            AND s.revoked_at IS NULL AND (s.expiration_time IS NULL OR s.expiration_time>?)
        )`).bind(now,input.eventId,input.subscriptionId,String(Date.parse(now))),
    database.prepare(`INSERT INTO support_audit_events
      (audit_event_id,actor_principal_id,target_type,target_id,action,details_json,created_at)
      SELECT ?,?,'web_push_delivery',?,'web_push.delivery_retried',?,?
      WHERE EXISTS (SELECT 1 FROM support_web_push_deliveries
        WHERE event_id=? AND subscription_id=? AND status='pending' AND available_at=?)`)
      .bind(auditId,input.actorPrincipalId,input.eventId+":"+input.subscriptionId,
        JSON.stringify({eventId:input.eventId,subscriptionId:input.subscriptionId,retriedAt:now}),now,
        input.eventId,input.subscriptionId,now),
  ]);
  if (results.some((item) => !item.success)) throw new HttpError(503,"web_push_retry_failed","The Web Push delivery could not be queued for retry.");
  if (results[0].meta.changes !== 1) {
    const row = await database.prepare(`SELECT d.status,s.revoked_at,s.expiration_time,s.principal_id AS subscriptionPrincipalId,p.status AS principalStatus
      FROM support_web_push_deliveries d LEFT JOIN support_push_subscriptions s ON s.subscription_id=d.subscription_id
      LEFT JOIN support_principals p ON p.principal_id=s.principal_id
      WHERE d.event_id=? AND d.subscription_id=? LIMIT 1`)
      .bind(input.eventId,input.subscriptionId).first<{status:string;revoked_at:string|null;expiration_time:number|null;subscriptionPrincipalId:string|null;principalStatus:string|null}>();
    if (!row) throw new HttpError(404,"web_push_delivery_not_found","The Web Push delivery was not found.");
    if (row.status !== "dead") throw new HttpError(409,"web_push_delivery_not_dead","Only permanently failed deliveries can be retried.");
    throw new HttpError(409,"web_push_subscription_inactive","The push subscription is revoked or expired; ask the user to enable notifications again.");
  }
  return {eventId:input.eventId,subscriptionId:input.subscriptionId,status:"pending",replayedAt:now};
}
