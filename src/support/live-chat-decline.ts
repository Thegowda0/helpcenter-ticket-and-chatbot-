import { HttpError } from "../http/errors";

export async function declineLiveChat(database: D1Database, input: { liveChatId: string; agentPrincipalId: string; canDeclineAny: boolean }, now = new Date()) {
  const declinedAt = now.toISOString();
  const details = JSON.stringify({ live_chat_id: input.liveChatId, declined_by_principal_id: input.agentPrincipalId });
  const results = await database.batch([
    database.prepare("INSERT INTO support_live_chat_declines (live_chat_id, agent_principal_id, declined_at) SELECT live_chat_id, assigned_agent_principal_id, ? FROM support_live_chat_requests WHERE live_chat_id=? AND status='accepted' AND assigned_agent_principal_id IS NOT NULL AND (assigned_agent_principal_id=? OR ?=1) ON CONFLICT(live_chat_id,agent_principal_id) DO UPDATE SET declined_at=excluded.declined_at").bind(declinedAt, input.liveChatId, input.agentPrincipalId, input.canDeclineAny ? 1 : 0),
    database.prepare("UPDATE support_live_chat_requests SET status='waiting', assigned_agent_principal_id=NULL, accepted_at=NULL, updated_at=? WHERE live_chat_id=? AND status='accepted' AND changes()=1 AND EXISTS (SELECT 1 FROM support_live_chat_declines d WHERE d.live_chat_id=support_live_chat_requests.live_chat_id AND d.declined_at=?)").bind(declinedAt, input.liveChatId, declinedAt),
    database.prepare("UPDATE support_conversation_participants SET left_at=? WHERE conversation_id=(SELECT conversation_id FROM support_live_chat_requests WHERE live_chat_id=?) AND participant_role='agent' AND left_at IS NULL AND changes()=1 AND EXISTS (SELECT 1 FROM support_live_chat_declines d WHERE d.live_chat_id=? AND d.declined_at=?)").bind(declinedAt, input.liveChatId, input.liveChatId, declinedAt),
    database.prepare("INSERT INTO support_audit_events (audit_event_id,actor_principal_id,target_type,target_id,action,details_json,created_at) SELECT ?,?,'live_chat',?,'live_chat.declined',?,? WHERE EXISTS (SELECT 1 FROM support_live_chat_requests WHERE live_chat_id=? AND status='waiting' AND assigned_agent_principal_id IS NULL AND updated_at=?)").bind(crypto.randomUUID(), input.agentPrincipalId, input.liveChatId, details, declinedAt, input.liveChatId, declinedAt),
    database.prepare("INSERT INTO support_outbox (event_id,aggregate_type,aggregate_id,event_type,event_key,payload_json,status,attempts,available_at,created_at) SELECT ?,'conversation',conversation_id,'live_chat.declined',?,?,'pending',0,?,? FROM support_live_chat_requests WHERE live_chat_id=? AND status='waiting' AND assigned_agent_principal_id IS NULL AND updated_at=? ON CONFLICT(event_key) DO NOTHING").bind(crypto.randomUUID(), "live_chat.declined:"+input.liveChatId+":"+input.agentPrincipalId+":"+declinedAt, details, declinedAt, declinedAt, input.liveChatId, declinedAt),
  ]);
  if (results.some(result => !result.success)) throw new HttpError(503, "live_chat_decline_failed", "The live chat could not be declined safely.");
  if ((results[1].meta.changes ?? 0) !== 1) throw new HttpError(409, "live_chat_not_declineable", "This live chat is no longer assigned to you or is not active.");
  return { liveChatId: input.liveChatId, declinedByPrincipalId: input.agentPrincipalId, declinedAt };
}
