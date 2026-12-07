import { HttpError } from "../http/errors";
import { readAgentPresence } from "./agent-presence";

const ID = /^[A-Za-z0-9._:-]{1,128}$/;

export async function transferLiveChat(
  database: D1Database,
  input: { liveChatId: string; targetAgentPrincipalId: string; actorPrincipalId: string; canTransferAny: boolean },
  now = new Date(),
): Promise<{ liveChatId: string; previousAgentPrincipalId: string; assignedAgentPrincipalId: string; assignedAt: string }> {
  if (![input.liveChatId, input.targetAgentPrincipalId, input.actorPrincipalId].every(value => ID.test(value))) {
    throw new HttpError(400, "invalid_live_chat_transfer_reference", "Live chat, target agent and actor references must be valid.");
  }

  const current = await database.prepare(
    "SELECT status, assigned_agent_principal_id AS assignedAgentPrincipalId, conversation_id AS conversationId FROM support_live_chat_requests WHERE live_chat_id=? LIMIT 1",
  ).bind(input.liveChatId).first<{ status: string; assignedAgentPrincipalId: string | null; conversationId: string }>();
  if (!current || current.status !== "accepted" || !current.assignedAgentPrincipalId) {
    throw new HttpError(409, "live_chat_not_transferable", "Only an active, assigned live chat can be transferred.");
  }
  if (!input.canTransferAny && current.assignedAgentPrincipalId !== input.actorPrincipalId) {
    throw new HttpError(403, "live_chat_transfer_forbidden", "You can transfer only a live chat assigned to you.");
  }
  if (current.assignedAgentPrincipalId === input.targetAgentPrincipalId) {
    throw new HttpError(409, "live_chat_already_assigned", "This live chat is already assigned to the selected agent.");
  }

  const target = await database.prepare(
    `SELECT p.principal_id AS principalId
       FROM support_principals p
      WHERE p.principal_id=? AND p.status='active'
        AND p.principal_type IN ('agent','admin')
        AND EXISTS (SELECT 1 FROM principal_roles r WHERE r.principal_id=p.principal_id
                     AND r.revoked_at IS NULL AND r.role IN ('agent','supervisor','admin'))
        AND (SELECT COUNT(*) FROM support_live_chat_requests active
              WHERE active.assigned_agent_principal_id=p.principal_id
                AND active.status='accepted' AND active.live_chat_id<>?) < 3
      LIMIT 1`,
  ).bind(input.targetAgentPrincipalId, input.liveChatId).first<{ principalId: string }>();
  if (!target) {
    const staff = await database.prepare(
      "SELECT 1 AS found FROM support_principals p WHERE p.principal_id=? AND p.status='active' AND p.principal_type IN ('agent','admin') AND EXISTS (SELECT 1 FROM principal_roles r WHERE r.principal_id=p.principal_id AND r.revoked_at IS NULL AND r.role IN ('agent','supervisor','admin'))",
    ).bind(input.targetAgentPrincipalId).first<{ found: number }>();
    if (!staff) throw new HttpError(400, "transfer_target_not_agent", "The selected account is not an active support agent.");
    throw new HttpError(409, "agent_live_chat_capacity_reached", "The selected agent already has three active live chats.");
  }
  const presence = await readAgentPresence(database, input.targetAgentPrincipalId, now);
  if (!presence.effectiveAvailable) {
    throw new HttpError(409, "transfer_target_not_available", "The selected agent is not currently available.");
  }

  const assignedAt = now.toISOString();
  const assignmentId = crypto.randomUUID();
  const auditId = crypto.randomUUID();
  const eventId = crypto.randomUUID();
  const eventKey = "live_chat.transferred:" + input.liveChatId + ":" + assignmentId;
  const payload = JSON.stringify({
    live_chat_id: input.liveChatId,
    conversation_id: current.conversationId,
    previous_agent_principal_id: current.assignedAgentPrincipalId,
    agent_principal_id: input.targetAgentPrincipalId,
    transferred_by_principal_id: input.actorPrincipalId,
    assignment_id: assignmentId,
  });

  const results = await database.batch([
    database.prepare(
      `UPDATE support_live_chat_requests
          SET assigned_agent_principal_id=?, updated_at=?
        WHERE live_chat_id=? AND status='accepted'
          AND assigned_agent_principal_id=?
          AND (?=1 OR assigned_agent_principal_id=?)
          AND EXISTS (SELECT 1 FROM support_conversation_participants participant
                       WHERE participant.conversation_id=support_live_chat_requests.conversation_id
                         AND participant.principal_id=support_live_chat_requests.assigned_agent_principal_id
                         AND participant.participant_role='agent' AND participant.left_at IS NULL)
          AND EXISTS (SELECT 1 FROM support_live_chat_assignments history
                       WHERE history.live_chat_id=support_live_chat_requests.live_chat_id
                         AND history.agent_principal_id=support_live_chat_requests.assigned_agent_principal_id
                         AND history.ended_at IS NULL)
          AND EXISTS (
            SELECT 1 FROM support_principals p
             WHERE p.principal_id=? AND p.status='active'
               AND p.principal_type IN ('agent','admin')
               AND EXISTS (SELECT 1 FROM principal_roles r WHERE r.principal_id=p.principal_id
                            AND r.revoked_at IS NULL AND r.role IN ('agent','supervisor','admin'))
          )
          AND EXISTS (SELECT 1 FROM support_agent_presence presence
                       WHERE presence.principal_id=?
                         AND presence.is_available=1
                         AND presence.force_logged_out=0
                         AND (presence.cooldown_until IS NULL OR julianday(presence.cooldown_until) <= julianday(?))
                         AND julianday(presence.last_seen_at) BETWEEN julianday(?) - (120.0 / 86400.0)
                                                                  AND julianday(?) + (30.0 / 86400.0)
                         AND presence.daily_available_from IS ?
                         AND presence.daily_available_until IS ?
                         AND presence.timezone=?)
          AND (SELECT COUNT(*) FROM support_live_chat_requests active
                WHERE active.assigned_agent_principal_id=? AND active.status='accepted'
                  AND active.live_chat_id<>?) < 3`,
    ).bind(input.targetAgentPrincipalId, assignedAt, input.liveChatId, current.assignedAgentPrincipalId,
      input.canTransferAny ? 1 : 0, input.actorPrincipalId, input.targetAgentPrincipalId,
      input.targetAgentPrincipalId, assignedAt, assignedAt, assignedAt,
      presence.dailyAvailableFrom, presence.dailyAvailableUntil, presence.timezone,
      input.targetAgentPrincipalId, input.liveChatId),
    database.prepare(
      `UPDATE support_conversation_participants SET left_at=?
        WHERE conversation_id=? AND principal_id=? AND participant_role='agent'
          AND left_at IS NULL AND changes()=1
          AND EXISTS (SELECT 1 FROM support_live_chat_requests
                       WHERE live_chat_id=? AND status='accepted'
                         AND assigned_agent_principal_id=? AND updated_at=?)`,
    ).bind(assignedAt, current.conversationId, current.assignedAgentPrincipalId, input.liveChatId, input.targetAgentPrincipalId, assignedAt),
    database.prepare(
      `INSERT INTO support_conversation_participants
        (conversation_id,principal_id,participant_role,joined_at,left_at)
       SELECT conversation_id,?,'agent',?,NULL FROM support_live_chat_requests
        WHERE live_chat_id=? AND status='accepted' AND assigned_agent_principal_id=? AND updated_at=? AND changes()=1
       ON CONFLICT(conversation_id,principal_id) DO UPDATE SET
         participant_role='agent',joined_at=excluded.joined_at,left_at=NULL`,
    ).bind(input.targetAgentPrincipalId, assignedAt, input.liveChatId, input.targetAgentPrincipalId, assignedAt),
    database.prepare(
      `UPDATE support_live_chat_assignments SET ended_at=?
        WHERE live_chat_id=? AND ended_at IS NULL AND changes()=1
          AND EXISTS (SELECT 1 FROM support_live_chat_requests
                       WHERE live_chat_id=? AND assigned_agent_principal_id=? AND updated_at=?)`,
    ).bind(assignedAt, input.liveChatId, input.liveChatId, input.targetAgentPrincipalId, assignedAt),
    database.prepare(
      `INSERT INTO support_live_chat_assignments
        (assignment_id,live_chat_id,agent_principal_id,assigned_by_principal_id,assignment_type,assigned_at,ended_at)
       SELECT ?,?,?,?,'transfer',?,NULL FROM support_live_chat_requests
        WHERE live_chat_id=? AND status='accepted' AND assigned_agent_principal_id=? AND updated_at=? AND changes()=1`,
    ).bind(assignmentId, input.liveChatId, input.targetAgentPrincipalId, input.actorPrincipalId,
      assignedAt, input.liveChatId, input.targetAgentPrincipalId, assignedAt),
    database.prepare(
      `INSERT INTO support_audit_events
        (audit_event_id,actor_principal_id,target_type,target_id,action,details_json,created_at)
       SELECT ?,?,'live_chat',?,'live_chat.transferred',?,?
        WHERE changes()=1 AND EXISTS (SELECT 1 FROM support_live_chat_assignments WHERE assignment_id=?)`,
    ).bind(auditId, input.actorPrincipalId, input.liveChatId, payload, assignedAt, assignmentId),
    database.prepare(
      `INSERT INTO support_outbox
        (event_id,aggregate_type,aggregate_id,event_type,event_key,payload_json,status,attempts,available_at,created_at)
       SELECT ?,'conversation',conversation_id,'live_chat.transferred',?,?,'pending',0,?,?
         FROM support_live_chat_requests
        WHERE live_chat_id=? AND status='accepted' AND assigned_agent_principal_id=? AND updated_at=?
          AND changes()=1 AND EXISTS (SELECT 1 FROM support_live_chat_assignments WHERE assignment_id=?)`,
    ).bind(eventId, eventKey, payload, assignedAt, assignedAt, input.liveChatId,
      input.targetAgentPrincipalId, assignedAt, assignmentId),
  ]);
  if (results.some(result => !result.success)) {
    throw new HttpError(503, "live_chat_transfer_failed", "The live chat could not be transferred safely.");
  }
  if ((results[0].meta.changes ?? 0) !== 1 || (results[4].meta.changes ?? 0) !== 1) {
    throw new HttpError(409, "live_chat_transfer_conflict", "The live chat assignment changed before the transfer could be completed.");
  }
  return {
    liveChatId: input.liveChatId,
    previousAgentPrincipalId: current.assignedAgentPrincipalId,
    assignedAgentPrincipalId: input.targetAgentPrincipalId,
    assignedAt,
  };
}
