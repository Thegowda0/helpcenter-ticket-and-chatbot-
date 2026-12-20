import type { Env } from "../env";
import { publishAblyEvent, type RealtimeEnvelope } from "../realtime/ably";
import { enqueueWebPushDeliveries } from "./web-push-delivery";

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
interface DeliveryRow { principal_id: string; attempts: number; }
interface DeliverySummary { status: string; count: number; next_at: string | null; }

const MAX_ATTEMPTS = 12;
const LEASE_SECONDS = 45;
const BATCH_SIZE = 40;

class OutboxLeaseLostError extends Error {
  constructor() {
    super("Outbox event lease was lost");
    this.name = "OutboxLeaseLostError";
  }
}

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

export async function resolveTeamMessageRecipients(
  database: D1Database, conversationId: string, senderPrincipalId: string, nowIso = new Date().toISOString(), messageId = "",
): Promise<RecipientRow[]> {
  const teamMembers = await database.prepare(
    `SELECT p.principal_id,p.principal_type
       FROM support_team_members m
       JOIN support_principals p ON p.principal_id=m.principal_id
      WHERE m.conversation_id=? AND m.left_at IS NULL AND p.status='active'
        AND p.principal_type IN ('agent','admin')
        AND EXISTS (
          SELECT 1 FROM principal_roles r
           WHERE r.principal_id=p.principal_id AND r.revoked_at IS NULL
             AND r.role IN ('agent','supervisor','admin')
        )
        AND p.principal_id<>?
        AND NOT EXISTS (
          SELECT 1 FROM support_team_notification_preferences pref
           WHERE pref.conversation_id=m.conversation_id AND pref.principal_id=p.principal_id
             AND (pref.muted_until_at IS NULL OR pref.muted_until_at>?)
        )
        AND COALESCE((SELECT settings.notify_mode FROM support_team_notification_settings settings
          WHERE settings.principal_id=p.principal_id),'all')<>'off'
        AND (
          COALESCE((SELECT settings.notify_mode FROM support_team_notification_settings settings
            WHERE settings.principal_id=p.principal_id),'all')<>'mentions'
          OR EXISTS (SELECT 1 FROM support_team_mentions mention
            WHERE mention.message_id=? AND mention.conversation_id=m.conversation_id
              AND mention.principal_id=p.principal_id)
        )`,
  ).bind(conversationId,senderPrincipalId,nowIso,messageId).all<RecipientRow>();
  if (!teamMembers.success) throw new Error("Could not resolve internal Team message recipients");
  return teamMembers.results;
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
  if (!conversationId) {
    if (row.event_type === "team.message.created") {
      const teamConversationId = typeof payload.team_conversation_id === "string"
        ? payload.team_conversation_id
        : row.aggregate_id;
      const teamMembers = await resolveTeamMessageRecipients(
        database,teamConversationId,String(payload.sender_principal_id ?? ""),new Date().toISOString(),
        typeof payload.message_id === "string" ? payload.message_id : "",
      );
      return { conversationId: teamConversationId, recipients: teamMembers, visibility: "internal" };
    }
    if (row.event_type === "ticket.sla_escalated" || row.event_type === "ticket.sla_escalation_level") {
      const roles = row.event_type === "ticket.sla_escalated" ? ["supervisor","admin"] :
        (Array.isArray(payload.recipient_roles) ? payload.recipient_roles.filter((role): role is string => ["agent","supervisor","admin"].includes(String(role))) : []);
      if (!roles.length) return { conversationId: null, recipients: [], visibility: "public" };
      const placeholders = roles.map(() => "?").join(",");
      const staff = await database.prepare(`SELECT DISTINCT p.principal_id,p.principal_type FROM support_principals p JOIN principal_roles pr ON pr.principal_id=p.principal_id WHERE p.status='active' AND pr.revoked_at IS NULL AND pr.role IN (${placeholders})`).bind(...roles).all<RecipientRow>();
      if (!staff.success) throw new Error("Could not resolve SLA escalation recipients");
      return { conversationId: null, recipients: staff.results, visibility: "internal" };
    }
    return { conversationId: null, recipients: [], visibility: "public" };
  }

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

  if (row.event_type === "ticket.sla_escalation_level") {
    const roles = Array.isArray(payload.recipient_roles) ? payload.recipient_roles.filter((role): role is string => ["agent","supervisor","admin"].includes(String(role))) : [];
    if (roles.length) {
      const placeholders = roles.map(() => "?").join(",");
      const staff = await database.prepare(
        `SELECT DISTINCT p.principal_id,p.principal_type FROM support_principals p
          JOIN principal_roles pr ON pr.principal_id=p.principal_id
         WHERE p.status='active' AND pr.revoked_at IS NULL AND pr.role IN (${placeholders})`,
      ).bind(...roles).all<RecipientRow>();
      if (!staff.success) throw new Error("Could not resolve SLA escalation level recipients");
      for (const recipient of staff.results) if (!list.some((item) => item.principal_id===recipient.principal_id)) list.push(recipient);
    }
  }
  const notifyStaffForUnassignedChatEnd = row.event_type === "live_chat.ended" && payload.assigned_agent_principal_id === null;
  if (row.event_type === "live_chat.requested" || row.event_type === "live_chat.declined" || row.event_type === "live_chat.expired" || row.event_type === "ticket.created" || row.event_type === "ticket.sla_escalated" || notifyStaffForUnassignedChatEnd) {
    const staff = await database.prepare(
      `SELECT DISTINCT p.principal_id, p.principal_type
         FROM support_principals p
         JOIN principal_roles pr ON pr.principal_id = p.principal_id
        WHERE p.status = 'active'
          AND p.principal_type IN ('agent', 'admin')
          AND (? = 0 OR pr.role IN ('supervisor', 'admin'))
          AND pr.revoked_at IS NULL
          AND pr.role IN ('agent', 'supervisor', 'admin')`,
    ).bind(row.event_type === 'ticket.sla_escalated' ? 1 : 0).all<RecipientRow>();
    if (!staff.success) throw new Error("Could not resolve live-chat inbox recipients");
    for (const recipient of staff.results) {
      if (!list.some((item) => item.principal_id === recipient.principal_id)) list.push(recipient);
    }
  }

  // A transfer changes the active participant set before this outbox event is
  // published. Explicitly retain both sides of the handover (and its actor),
  // otherwise the former agent and a non-participant supervisor miss the event.
  const transferPrincipals = row.event_type === "ticket.archived"
    ? [payload.assigned_agent_principal_id, payload.archived_by_principal_id].filter((value): value is string => typeof value === "string" && value.length > 0)
    : row.event_type === "ticket.reopened"
    ? [payload.assigned_agent_principal_id, payload.reopened_by_principal_id].filter((value): value is string => typeof value === "string" && value.length > 0)
    : row.event_type === "ticket.closed"
    ? [payload.assigned_agent_principal_id, payload.closed_by_principal_id].filter((value): value is string => typeof value === "string" && value.length > 0)
    : row.event_type === "live_chat.transferred"
    ? [payload.previous_agent_principal_id, payload.agent_principal_id, payload.transferred_by_principal_id]
        .filter((value): value is string => typeof value === "string" && value.length > 0)
    : row.event_type === "ticket.assigned"
      ? [payload.previous_agent_principal_id, payload.agent_principal_id]
          .filter((value): value is string => typeof value === "string" && value.length > 0)
       : row.event_type === "live_chat.ended"
        ? [payload.assigned_agent_principal_id, payload.ended_by_principal_id].filter((value): value is string => typeof value === "string" && value.length > 0)
        : [payload.agent_principal_id].filter((value): value is string => typeof value === "string" && value.length > 0);
  const uniqueTransferPrincipals = [...new Set(transferPrincipals)];
  if (uniqueTransferPrincipals.length) {
    const placeholders = uniqueTransferPrincipals.map(() => "?").join(", ");
    const explicit = await database.prepare(
      `SELECT principal_id, principal_type FROM support_principals
        WHERE status = 'active' AND principal_id IN (${placeholders})`,
    ).bind(...uniqueTransferPrincipals).all<RecipientRow>();
    if (!explicit.success) throw new Error("Could not resolve explicit live-chat event recipients");
    for (const recipient of explicit.results) {
      if ((visibility === "public" || recipient.principal_type !== "customer") &&
          !list.some((item) => item.principal_id === recipient.principal_id)) list.push(recipient);
    }
  }
  return { conversationId, recipients: list, visibility };
}

async function updateEventAfterFanout(
  database: D1Database,
  row: OutboxRow,
  leaseOwner: string,
  nowIso: string,
): Promise<"delivered" | "retried" | "dead"> {
  const result = await database.prepare(
    `SELECT status, COUNT(*) AS count,
            MIN(CASE WHEN status = 'pending' THEN available_at END) AS next_at
       FROM support_outbox_deliveries
      WHERE event_id = ?
      GROUP BY status`,
  ).bind(row.event_id).all<DeliverySummary>();
  if (!result.success) throw new Error("Could not inspect recipient delivery state");
  const pending = result.results.find((item) => item.status === "pending");
  const dead = result.results.find((item) => item.status === "dead");
  const pendingCount = pending?.count ?? 0;
  const deadCount = dead?.count ?? 0;
  const leaseCheckIso = new Date().toISOString();
  if (pendingCount > 0) {
    const updated = await database.prepare(
      `UPDATE support_outbox
          SET status = 'pending', available_at = ?, lease_owner = NULL,
              lease_expires_at = NULL, last_error = 'One or more recipient deliveries are pending'
        WHERE event_id = ? AND status = 'processing' AND lease_owner = ? AND lease_expires_at > ?`,
    ).bind(pending?.next_at ?? nowIso, row.event_id, leaseOwner, leaseCheckIso).run();
    if (!updated.success) throw new Error("Could not release outbox event for recipient retry");
    if (updated.meta.changes !== 1) throw new OutboxLeaseLostError();
    return "retried";
  }
  const finalStatus = deadCount > 0 ? "dead" : "delivered";
  const updated = await database.prepare(
    `UPDATE support_outbox
        SET status = ?, delivered_at = CASE WHEN ? = 'delivered' THEN ? ELSE delivered_at END,
            lease_owner = NULL, lease_expires_at = NULL,
            last_error = CASE WHEN ? = 'dead' THEN 'One or more recipient deliveries exhausted retries' ELSE NULL END
      WHERE event_id = ? AND status = 'processing' AND lease_owner = ? AND lease_expires_at > ?`,
  ).bind(finalStatus, finalStatus, leaseCheckIso, finalStatus, row.event_id, leaseOwner, leaseCheckIso).run();
  if (!updated.success) throw new Error("Could not finalize outbox event");
  if (updated.meta.changes !== 1) throw new OutboxLeaseLostError();
  return finalStatus;
}

/**
 * Claims an event once, then tracks each authorized principal independently.
 * Successful recipient deliveries are acknowledged immediately, so a later
 * recipient failure does not cause already-acknowledged recipients to be sent
 * again. A crash after Ably accepts a publish but before D1 acknowledgement
 * remains at-least-once; clients deduplicate using the stable eventId.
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
      const inserts = resolved.recipients.map((recipient) => database.prepare(
        `INSERT OR IGNORE INTO support_outbox_deliveries
          (event_id, principal_id, status, attempts, available_at)
         VALUES (?, ?, 'pending', 0, ?)`,
      ).bind(row.event_id, recipient.principal_id, nowIso));
      if (inserts.length) {
        const inserted = await database.batch(inserts);
        if (inserted.some((result) => !result.success)) throw new Error("Could not register recipient deliveries");
      }
      if (env.WEB_PUSH_VAPID_PUBLIC_KEY && env.WEB_PUSH_VAPID_PRIVATE_KEY && env.WEB_PUSH_SUBJECT) {
        await enqueueWebPushDeliveries(database, row.event_id, resolved.recipients, nowIso);
      }

      const data: Record<string, unknown> = {
        eventId: row.event_id,
        eventType: row.event_type,
        aggregateId: row.aggregate_id,
        conversationId: resolved.conversationId,
        occurredAt: row.created_at,
      };
      if (typeof payload.message_id === "string") data.messageId = payload.message_id;
      if (typeof payload.team_conversation_id === "string") data.teamConversationId = payload.team_conversation_id;
      const actorPrincipalId = row.event_type === "team.message.created" ? payload.sender_principal_id
        : row.event_type === "live_chat.accepted" ? payload.agent_principal_id
        : row.event_type === "live_chat.declined" ? payload.declined_by_principal_id
        : row.event_type === "live_chat.transferred" ? payload.transferred_by_principal_id
        : row.event_type === "live_chat.ended" ? payload.ended_by_principal_id
        : row.event_type === "ticket.assigned" ? payload.actor_principal_id
        : row.event_type === "ticket.closed" ? payload.closed_by_principal_id
        : row.event_type === "ticket.reopened" ? payload.reopened_by_principal_id
        : row.event_type === "ticket.archived" ? payload.archived_by_principal_id
        : null;
      if (typeof actorPrincipalId === "string" && actorPrincipalId.length) data.actorPrincipalId = actorPrincipalId;
      if (row.event_type === "live_chat.accepted" && typeof payload.agent_principal_id === "string") {
        data.agentPrincipalId = payload.agent_principal_id;
      }
      if (typeof payload.message_id === "string") {
        const message = await database.prepare("SELECT sender_principal_id AS senderPrincipalId,sender_type AS senderType,visibility,content FROM support_messages WHERE message_id=? LIMIT 1").bind(payload.message_id).first<{senderPrincipalId:string|null;senderType:string;visibility:string;content:string}>();
        if (message) { data.senderPrincipalId = message.senderPrincipalId; data.senderType = message.senderType; data.visibility = message.visibility; data.messagePreview = message.content.slice(0,180); }
      }
      if (typeof payload.conversation_sequence === "number") data.conversationSequence = payload.conversation_sequence;
      if (typeof payload.ticket_id === "string") data.ticketId = payload.ticket_id;
      if (typeof payload.live_chat_id === "string") data.liveChatId = payload.live_chat_id;
      if (row.event_type === "ticket.created" || row.event_type === "ticket.assigned") {
        data.ticketId = row.aggregate_id;
      }
      if (row.event_type === "ticket.sla_escalation_level") {
        data.ticketId = row.aggregate_id;
        if (typeof payload.metric === "string") data.metric = payload.metric;
        if (typeof payload.stage === "string") data.stage = payload.stage;
        if (typeof payload.level === "number") data.level = payload.level;
        if (Array.isArray(payload.recipient_roles)) data.recipientRoles = payload.recipient_roles;
        if (typeof payload.due_at === "string") data.dueAt = payload.due_at;
      }
      if (row.event_type === "ticket.sla_escalated") {
        data.ticketId = row.aggregate_id;
        if (typeof payload.metric === "string") data.metric = payload.metric;
        if (typeof payload.stage === "string") data.stage = payload.stage;
        if (typeof payload.due_at === "string") data.dueAt = payload.due_at;
      }
      if (row.event_type === "ticket.assigned" && typeof payload.agent_principal_id === "string") {
        data.assignedAgentPrincipalId = payload.agent_principal_id;
      }
      if (row.event_type === "ticket.archived") {
        data.ticketId = row.aggregate_id;
        if (typeof payload.assigned_agent_principal_id === "string") data.assignedAgentPrincipalId = payload.assigned_agent_principal_id;
        if (typeof payload.archived_by_principal_id === "string") data.archivedByPrincipalId = payload.archived_by_principal_id;
      }
      if (row.event_type === "ticket.reopened") {
        data.ticketId = row.aggregate_id;
        if (typeof payload.assigned_agent_principal_id === "string") data.assignedAgentPrincipalId = payload.assigned_agent_principal_id;
        if (typeof payload.reopened_by_principal_id === "string") data.reopenedByPrincipalId = payload.reopened_by_principal_id;
      }
      if (row.event_type === "ticket.closed") {
        data.ticketId = row.aggregate_id;
        if (typeof payload.assigned_agent_principal_id === "string") data.assignedAgentPrincipalId = payload.assigned_agent_principal_id;
        if (typeof payload.closed_by_principal_id === "string") data.closedByPrincipalId = payload.closed_by_principal_id;
      }
      if (row.event_type === "ticket.assigned" && typeof payload.previous_agent_principal_id === "string") {
        data.previousAgentPrincipalId = payload.previous_agent_principal_id;
      }
      if (row.event_type === "live_chat.transferred") {
        if (typeof payload.previous_agent_principal_id === "string") data.previousAgentPrincipalId = payload.previous_agent_principal_id;
        if (typeof payload.agent_principal_id === "string") data.assignedAgentPrincipalId = payload.agent_principal_id;
        if (typeof payload.transferred_by_principal_id === "string") data.transferredByPrincipalId = payload.transferred_by_principal_id;
      }
      if (row.event_type === "live_chat.ended") {
        if (typeof payload.assigned_agent_principal_id === "string") data.assignedAgentPrincipalId = payload.assigned_agent_principal_id;
        if (typeof payload.ended_by_principal_id === "string") data.endedByPrincipalId = payload.ended_by_principal_id;
      }
      const envelope: RealtimeEnvelope = {
        eventId: row.event_id,
        eventType: row.event_type,
        aggregateId: row.aggregate_id,
        occurredAt: row.created_at,
        data,
      };

      const due = await database.prepare(
        `SELECT principal_id, attempts FROM support_outbox_deliveries
          WHERE event_id = ? AND status = 'pending' AND available_at <= ?
          ORDER BY principal_id ASC`,
      ).bind(row.event_id, nowIso).all<DeliveryRow>();
      if (!due.success) throw new Error("Could not load pending recipient deliveries");

      for (const recipient of due.results) {
        try {
          const leaseCheckAt = new Date();
          const leaseCheckIso = leaseCheckAt.toISOString();
          const renewedLease = await database.prepare(
            `UPDATE support_outbox SET lease_expires_at = ?
              WHERE event_id = ? AND status = 'processing' AND lease_owner = ?
                AND lease_expires_at > ?`,
          ).bind(new Date(leaseCheckAt.getTime() + LEASE_SECONDS * 1000).toISOString(),
            row.event_id, leaseOwner, leaseCheckIso).run();
          if (!renewedLease.success) throw new Error("Could not renew outbox event lease");
          if (renewedLease.meta.changes !== 1) throw new OutboxLeaseLostError();
          await publishAblyEvent(env, recipient.principal_id, envelope, options.fetcher);
          const acknowledgedAt = new Date().toISOString();
          const acknowledged = await database.prepare(
            `UPDATE support_outbox_deliveries
                SET status = 'delivered', delivered_at = ?, last_error = NULL
              WHERE event_id = ? AND principal_id = ? AND status = 'pending'
                AND EXISTS (
                  SELECT 1 FROM support_outbox
                   WHERE event_id = ? AND status = 'processing'
                     AND lease_owner = ? AND lease_expires_at > ?
                )`,
          ).bind(acknowledgedAt, row.event_id, recipient.principal_id,
            row.event_id, leaseOwner, acknowledgedAt).run();
          if (!acknowledged.success) throw new Error("Could not acknowledge recipient delivery");
          if (acknowledged.meta.changes !== 1) throw new OutboxLeaseLostError();
        } catch (error) {
          if (error instanceof OutboxLeaseLostError) throw error;
          const message = (error instanceof Error ? error.message : "Unknown Ably delivery error").slice(0, 500);
          const attempts = recipient.attempts + 1;
          const terminal = attempts >= MAX_ATTEMPTS;
          const availableAt = new Date(now.getTime() + outboxRetryDelaySeconds(attempts) * 1000).toISOString();
          const failureRecordedAt = new Date().toISOString();
          const recorded = await database.prepare(
            `UPDATE support_outbox_deliveries
                SET attempts = ?, status = ?, available_at = ?, last_error = ?
              WHERE event_id = ? AND principal_id = ? AND status = 'pending'
                AND EXISTS (
                  SELECT 1 FROM support_outbox
                   WHERE event_id = ? AND status = 'processing'
                     AND lease_owner = ? AND lease_expires_at > ?
                )`,
          ).bind(attempts, terminal ? "dead" : "pending", availableAt, message,
            row.event_id, recipient.principal_id, row.event_id, leaseOwner, failureRecordedAt).run();
          if (!recorded.success) throw new Error("Could not record recipient delivery failure");
          if (recorded.meta.changes !== 1) throw new OutboxLeaseLostError();
        }
      }

      const finalState = await updateEventAfterFanout(database, row, leaseOwner, nowIso);
      if (finalState === "delivered") stats.delivered++;
      else if (finalState === "dead") stats.dead++;
      else stats.retried++;
    } catch (error) {
      if (error instanceof OutboxLeaseLostError) {
        stats.retried++;
        continue;
      }
      const message = (error instanceof Error ? error.message : "Unknown realtime publishing error").slice(0, 500);
      const dead = row.attempts >= MAX_ATTEMPTS;
      const delay = outboxRetryDelaySeconds(row.attempts);
      await database.prepare(
        `UPDATE support_outbox
            SET status = ?, available_at = ?, lease_owner = NULL, lease_expires_at = NULL, last_error = ?
          WHERE event_id = ? AND status = 'processing' AND lease_owner = ?
            AND lease_expires_at > ?`,
      ).bind(dead ? "dead" : "pending", new Date(now.getTime() + delay * 1000).toISOString(),
        message, row.event_id, leaseOwner, new Date().toISOString()).run();
      if (dead) stats.dead++;
      else stats.retried++;
    }
  }
  return stats;
}
