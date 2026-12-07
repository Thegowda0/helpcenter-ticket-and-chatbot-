import { HttpError } from "../http/errors";
import { readAgentPresence } from "./agent-presence";

export type AcceptedLiveChat = {
  liveChatId: string;
  conversationId: string;
  status: "accepted";
  acceptedAt: string;
};

export async function acceptLiveChat(
  database: D1Database,
  input: { liveChatId: string; agentPrincipalId: string },
  now = new Date(),
): Promise<AcceptedLiveChat> {
  const presence = await readAgentPresence(database, input.agentPrincipalId, now);
  if (!presence.effectiveAvailable) {
    throw new HttpError(409, "agent_not_available", "Turn on availability and check your daily schedule before accepting a live chat.");
  }
  const acceptedAt = now.toISOString();
  const eventId = crypto.randomUUID();
  const auditId = crypto.randomUUID();
  const eventKey = "live_chat.accepted:" + input.liveChatId;
  const payload = JSON.stringify({ live_chat_id: input.liveChatId, agent_principal_id: input.agentPrincipalId });
  const results = await database.batch([
    database.prepare(`UPDATE support_live_chat_requests
      SET status='accepted', assigned_agent_principal_id=?, accepted_at=?, updated_at=?
      WHERE live_chat_id=? AND status='waiting' AND assigned_agent_principal_id IS NULL
        AND (SELECT COUNT(*) FROM support_live_chat_requests active
              WHERE active.assigned_agent_principal_id=? AND active.status='accepted') < 3
        AND EXISTS (SELECT 1 FROM support_principals p
                     WHERE p.principal_id=? AND p.status='active'
                       AND p.principal_type IN ('agent','admin')
                       AND EXISTS (SELECT 1 FROM principal_roles r
                                    WHERE r.principal_id=p.principal_id AND r.revoked_at IS NULL
                                      AND r.role IN ('agent','supervisor','admin')))
        AND EXISTS (SELECT 1 FROM support_agent_presence presence
                     WHERE presence.principal_id=? AND presence.is_available=1
                       AND presence.force_logged_out=0
                       AND (presence.cooldown_until IS NULL OR julianday(presence.cooldown_until) <= julianday(?))
                       AND julianday(presence.last_seen_at) BETWEEN julianday(?) - (120.0 / 86400.0)
                                                                AND julianday(?) + (30.0 / 86400.0)
                       AND presence.daily_available_from IS ?
                       AND presence.daily_available_until IS ?
                       AND presence.timezone=?)`)
      .bind(input.agentPrincipalId, acceptedAt, acceptedAt, input.liveChatId,
        input.agentPrincipalId, input.agentPrincipalId, input.agentPrincipalId,
        acceptedAt, acceptedAt, acceptedAt,
        presence.dailyAvailableFrom, presence.dailyAvailableUntil, presence.timezone),
    database.prepare("INSERT INTO support_conversation_participants (conversation_id, principal_id, participant_role, joined_at, left_at) SELECT conversation_id, ?, 'agent', ?, NULL FROM support_live_chat_requests WHERE live_chat_id=? AND status='accepted' AND assigned_agent_principal_id=? AND changes()=1 ON CONFLICT(conversation_id,principal_id) DO UPDATE SET participant_role='agent',joined_at=excluded.joined_at,left_at=NULL")
      .bind(input.agentPrincipalId, acceptedAt, input.liveChatId, input.agentPrincipalId),
    database.prepare("INSERT INTO support_live_chat_assignments (assignment_id,live_chat_id,agent_principal_id,assigned_by_principal_id,assignment_type,assigned_at,ended_at) SELECT ?,?,?,?,'manual',?,NULL FROM support_live_chat_requests WHERE live_chat_id=? AND status='accepted' AND assigned_agent_principal_id=? AND accepted_at=? AND changes()=1")
      .bind(crypto.randomUUID(), input.liveChatId, input.agentPrincipalId, input.agentPrincipalId, acceptedAt, input.liveChatId, input.agentPrincipalId, acceptedAt),
    database.prepare("INSERT INTO support_audit_events (audit_event_id,actor_principal_id,target_type,target_id,action,details_json,created_at) SELECT ?,?,'live_chat',?,'live_chat.accepted',?,? WHERE changes()=1 AND EXISTS (SELECT 1 FROM support_live_chat_requests WHERE live_chat_id=? AND assigned_agent_principal_id=? AND status='accepted')")
      .bind(auditId, input.agentPrincipalId, input.liveChatId, payload, acceptedAt, input.liveChatId, input.agentPrincipalId),
    database.prepare("INSERT INTO support_outbox (event_id,aggregate_type,aggregate_id,event_type,event_key,payload_json,status,attempts,available_at,created_at) SELECT ?,'conversation',conversation_id,'live_chat.accepted',?,?,'pending',0,?,? FROM support_live_chat_requests WHERE live_chat_id=? AND assigned_agent_principal_id=? AND status='accepted' AND changes()=1")
      .bind(eventId, eventKey, payload, acceptedAt, acceptedAt, input.liveChatId, input.agentPrincipalId),
  ]);
  if (results.some(result => !result.success)) throw new HttpError(503, "live_chat_accept_failed", "The live chat could not be accepted.");
  const accepted = await database.prepare("SELECT live_chat_id AS liveChatId, conversation_id AS conversationId, status, accepted_at AS acceptedAt FROM support_live_chat_requests WHERE live_chat_id=? AND assigned_agent_principal_id=? AND status='accepted' LIMIT 1")
    .bind(input.liveChatId, input.agentPrincipalId).first<AcceptedLiveChat>();
  if (accepted) return accepted;
  const latestPresence = await readAgentPresence(database, input.agentPrincipalId, now);
  if (!latestPresence.effectiveAvailable) {
    throw new HttpError(409, "agent_not_available", "The agent is no longer effectively available to accept this live chat.");
  }
  const activeStaff = await database.prepare(
    "SELECT 1 AS eligible FROM support_principals p WHERE p.principal_id=? AND p.status='active' AND p.principal_type IN ('agent','admin') AND EXISTS (SELECT 1 FROM principal_roles r WHERE r.principal_id=p.principal_id AND r.revoked_at IS NULL AND r.role IN ('agent','supervisor','admin')) LIMIT 1",
  ).bind(input.agentPrincipalId).first<{ eligible: number }>();
  if (!activeStaff) {
    throw new HttpError(403, "live_chat_accept_forbidden", "Only active support staff can accept a live chat.");
  }
  const capacity = await database.prepare("SELECT COUNT(*) AS activeChats FROM support_live_chat_requests WHERE assigned_agent_principal_id=? AND status='accepted'")
    .bind(input.agentPrincipalId).first<{ activeChats: number }>();
  if (Number(capacity?.activeChats ?? 0) >= 3) throw new HttpError(409, "agent_live_chat_capacity_reached", "You already have the maximum of three active live chats.");
  throw new HttpError(409, "live_chat_already_claimed", "Another agent has already accepted this live chat.");
}
