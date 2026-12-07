import { readAgentPresence } from "./agent-presence";

export async function routeWaitingLiveChat(database: D1Database, liveChatId: string, now = new Date()) {
  // Use EXISTS for roles rather than joining principal_roles: staff with multiple
  // roles must still count each accepted chat exactly once.
  const candidates = await database.prepare(`
    SELECT p.principal_id AS principalId,
           COUNT(r.live_chat_id) AS activeChats
      FROM support_principals p
      LEFT JOIN support_live_chat_requests r
        ON r.assigned_agent_principal_id = p.principal_id
       AND r.status = 'accepted'
     WHERE NOT EXISTS (
             SELECT 1 FROM support_live_chat_declines d
              WHERE d.live_chat_id = ? AND d.agent_principal_id = p.principal_id
           )
       AND p.status = 'active'
       AND p.principal_type IN ('agent', 'admin')
       AND EXISTS (
             SELECT 1 FROM principal_roles pr
              WHERE pr.principal_id = p.principal_id
                AND pr.revoked_at IS NULL
                AND pr.role IN ('agent', 'supervisor', 'admin')
           )
     GROUP BY p.principal_id
    HAVING COUNT(r.live_chat_id) < 3
     ORDER BY COUNT(r.live_chat_id) ASC,
              COALESCE((
                SELECT MAX(history.assigned_at)
                  FROM support_live_chat_assignments history
                 WHERE history.agent_principal_id = p.principal_id
              ), '') ASC,
              p.principal_id ASC
     LIMIT 30
  `).bind(liveChatId).all();
  if (!candidates.success) return { status: "waiting", assignedAgentPrincipalId: null };
  for (const candidate of candidates.results as Array<{principalId:string}>) {
    const presence = await readAgentPresence(database, candidate.principalId, now);
    if (!presence.effectiveAvailable) continue;
    const at = now.toISOString();
    const payload = JSON.stringify({live_chat_id:liveChatId,agent_principal_id:candidate.principalId,assignment_type:"automatic"});
    const id = crypto.randomUUID();
    const audit = crypto.randomUUID();
    const assignmentId = crypto.randomUUID();
    const result = await database.batch([
      database.prepare(`UPDATE support_live_chat_requests
        SET status='accepted',assigned_agent_principal_id=?,accepted_at=?,updated_at=?
        WHERE live_chat_id=? AND status='waiting' AND assigned_agent_principal_id IS NULL
          AND (SELECT COUNT(*) FROM support_live_chat_requests active
                WHERE active.assigned_agent_principal_id=? AND active.status='accepted') < 3
          AND EXISTS (SELECT 1 FROM support_principals p
                       WHERE p.principal_id=? AND p.status='active'
                         AND p.principal_type IN ('agent','admin')
                         AND EXISTS (SELECT 1 FROM principal_roles pr
                                      WHERE pr.principal_id=p.principal_id
                                        AND pr.revoked_at IS NULL
                                        AND pr.role IN ('agent','supervisor','admin')))
          AND EXISTS (SELECT 1 FROM support_agent_presence presence
                       WHERE presence.principal_id=? AND presence.is_available=1
                         AND presence.force_logged_out=0
                         AND (presence.cooldown_until IS NULL OR julianday(presence.cooldown_until) <= julianday(?))
                         AND julianday(presence.last_seen_at) BETWEEN julianday(?) - (120.0 / 86400.0)
                                                                  AND julianday(?) + (30.0 / 86400.0)
                         AND presence.daily_available_from IS ?
                         AND presence.daily_available_until IS ?
                         AND presence.timezone=?)`).bind(candidate.principalId,at,at,liveChatId,
                           candidate.principalId,candidate.principalId,candidate.principalId,at,at,at,
                           presence.dailyAvailableFrom,presence.dailyAvailableUntil,presence.timezone),
      database.prepare("INSERT INTO support_conversation_participants (conversation_id,principal_id,participant_role,joined_at,left_at) SELECT conversation_id,?,'agent',?,NULL FROM support_live_chat_requests WHERE live_chat_id=? AND status='accepted' AND assigned_agent_principal_id=? AND changes()=1 ON CONFLICT(conversation_id,principal_id) DO UPDATE SET participant_role='agent',joined_at=excluded.joined_at,left_at=NULL").bind(candidate.principalId,at,liveChatId,candidate.principalId),
      database.prepare("INSERT INTO support_live_chat_assignments (assignment_id,live_chat_id,agent_principal_id,assigned_by_principal_id,assignment_type,assigned_at,ended_at) SELECT ?,?,?,NULL,'automatic',?,NULL FROM support_live_chat_requests WHERE live_chat_id=? AND status='accepted' AND assigned_agent_principal_id=? AND accepted_at=? AND changes()=1").bind(assignmentId,liveChatId,candidate.principalId,at,liveChatId,candidate.principalId,at),
      database.prepare("INSERT INTO support_audit_events (audit_event_id,actor_principal_id,target_type,target_id,action,details_json,created_at) SELECT ?,NULL,'live_chat',?,'live_chat.auto_assigned',?,? WHERE changes()=1 AND EXISTS (SELECT 1 FROM support_live_chat_requests WHERE live_chat_id=? AND assigned_agent_principal_id=? AND status='accepted')").bind(audit,liveChatId,payload,at,liveChatId,candidate.principalId),
      database.prepare("INSERT INTO support_outbox (event_id,aggregate_type,aggregate_id,event_type,event_key,payload_json,status,attempts,available_at,created_at) SELECT ?,'conversation',conversation_id,'live_chat.accepted',?,?,'pending',0,?,? FROM support_live_chat_requests WHERE live_chat_id=? AND assigned_agent_principal_id=? AND status='accepted' AND changes()=1").bind(id,"live_chat.accepted:"+liveChatId,payload,at,at,liveChatId,candidate.principalId)
    ]);
    if (result.some(x=>!x.success)) throw new Error("Automatic live-chat assignment failed");
    if ((result[0].meta.changes ?? 0) === 1) return {status:"accepted",assignedAgentPrincipalId:candidate.principalId};
    const current = await database.prepare("SELECT status, assigned_agent_principal_id AS assignedAgentPrincipalId FROM support_live_chat_requests WHERE live_chat_id = ? LIMIT 1").bind(liveChatId).first<{status:string;assignedAgentPrincipalId:string|null}>();
    if (!current || current.status !== "waiting") return {status:current?.status ?? "waiting",assignedAgentPrincipalId:current?.assignedAgentPrincipalId ?? null};
  }
  return {status:"waiting",assignedAgentPrincipalId:null};
}

export interface LiveChatQueueDispatchResult {
  scanned: number;
  accepted: number;
  remaining: number;
}

/**
 * Re-evaluates the oldest waiting live chats after an agent becomes available
 * or an active chat releases capacity. Assignment remains conditional and
 * idempotent in routeWaitingLiveChat; this scan is only a recovery trigger.
 */
export async function dispatchWaitingLiveChats(
  database: D1Database,
  now = new Date(),
  limit = 40,
): Promise<LiveChatQueueDispatchResult> {
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
    throw new Error("invalid_live_chat_dispatch_limit");
  }
  const queued = await database.prepare(
    `SELECT live_chat_id AS liveChatId
       FROM support_live_chat_requests
      WHERE status = 'waiting' AND assigned_agent_principal_id IS NULL
      ORDER BY requested_at ASC, live_chat_id ASC
      LIMIT ?`,
  ).bind(limit).all<{ liveChatId: string }>();
  if (!queued.success) throw new Error("live_chat_queue_unavailable");
  let accepted = 0;
  for (const item of queued.results) {
    const result = await routeWaitingLiveChat(database, item.liveChatId, now);
    if (result.status === "accepted") accepted++;
  }
  return {
    scanned: queued.results.length,
    accepted,
    remaining: queued.results.length - accepted,
  };
}
