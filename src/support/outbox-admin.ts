import { HttpError } from "../http/errors";

export async function getOutboxOperationsSummary(database: D1Database) {
  const now = new Date().toISOString();
  const [events, recipients, oldest, failures, pushDeliveries, pushOldest, pushSubscriptions] = await Promise.all([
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
    database.prepare(`SELECT
      SUM(CASE WHEN revoked_at IS NULL THEN 1 ELSE 0 END) AS active,
      SUM(CASE WHEN revoked_at IS NOT NULL THEN 1 ELSE 0 END) AS revoked,
      SUM(CASE WHEN revoked_at IS NULL AND failure_count >= 3 THEN 1 ELSE 0 END) AS repeatedFailures
      FROM support_push_subscriptions`).first<Record<string, number>>(),
    database.prepare(`SELECT o.event_id AS eventId, o.event_type AS eventType,
      o.aggregate_type AS aggregateType, o.aggregate_id AS aggregateId,
      o.attempts, o.last_error AS lastError, o.created_at AS createdAt,
      SUM(CASE WHEN d.status = 'dead' THEN 1 ELSE 0 END) AS deadRecipients,
      SUM(CASE WHEN d.status = 'pending' THEN 1 ELSE 0 END) AS pendingRecipients
      FROM support_outbox o LEFT JOIN support_outbox_deliveries d ON d.event_id = o.event_id
      WHERE o.status = 'dead'
      GROUP BY o.event_id ORDER BY o.created_at DESC LIMIT 50`).all(),
  ]);
  if (!events || !recipients || !oldest || !failures.success || !pushDeliveries || !pushOldest || !pushSubscriptions) {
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
      subscriptions: pushSubscriptions,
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
