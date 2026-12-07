import { HttpError } from "../http/errors";

export async function endLiveChat(
  database: D1Database,
  input: { liveChatId: string; actorPrincipalId: string; canEndAny: boolean },
  now = new Date(),
): Promise<{ liveChatId: string; status: "ended"; endedAt: string }> {
  const endedAt = now.toISOString();
  const auditId = "live_chat_ended:" + input.liveChatId;
  const results = await database.batch([
    database.prepare("UPDATE support_live_chat_requests SET status = 'ended', ended_at = ?, updated_at = ? WHERE live_chat_id = ? AND status = 'accepted' AND (assigned_agent_principal_id = ? OR ? = 1)").bind(endedAt, endedAt, input.liveChatId, input.actorPrincipalId, input.canEndAny ? 1 : 0),
    database.prepare("UPDATE support_conversations SET status = 'closed', updated_at = ? WHERE conversation_id = (SELECT conversation_id FROM support_live_chat_requests WHERE live_chat_id = ? AND status = 'ended' AND ended_at = ?) AND status IN ('active', 'paused')").bind(endedAt, input.liveChatId, endedAt),
    database.prepare("UPDATE support_conversation_participants SET left_at = ? WHERE conversation_id = (SELECT conversation_id FROM support_live_chat_requests WHERE live_chat_id = ? AND status = 'ended' AND ended_at = ?) AND principal_id = (SELECT assigned_agent_principal_id FROM support_live_chat_requests WHERE live_chat_id = ?) AND left_at IS NULL").bind(endedAt, input.liveChatId, endedAt, input.liveChatId),
    database.prepare("INSERT OR IGNORE INTO support_audit_events (audit_event_id, actor_principal_id, target_type, target_id, action, details_json, created_at) SELECT ?, ?, 'live_chat', ?, 'live_chat.ended', ?, ? WHERE EXISTS (SELECT 1 FROM support_live_chat_requests WHERE live_chat_id = ? AND status = 'ended' AND ended_at = ?)").bind(auditId, input.actorPrincipalId, input.liveChatId, JSON.stringify({ live_chat_id: input.liveChatId }), endedAt, input.liveChatId, endedAt),
    database.prepare("INSERT INTO support_outbox (event_id, aggregate_type, aggregate_id, event_type, event_key, payload_json, status, attempts, available_at, created_at) SELECT ?, 'conversation', conversation_id, 'live_chat.ended', ?, json_object('live_chat_id', ?, 'ended_by_principal_id', ?, 'assigned_agent_principal_id', assigned_agent_principal_id), 'pending', 0, ?, ? FROM support_live_chat_requests WHERE live_chat_id = ? AND status = 'ended' AND ended_at = ? ON CONFLICT(event_key) DO NOTHING").bind(crypto.randomUUID(), "live_chat.ended:" + input.liveChatId, input.liveChatId, input.actorPrincipalId, endedAt, endedAt, input.liveChatId, endedAt),
  ]);
  if (results.some((result) => !result.success)) {
    throw new HttpError(503, "live_chat_end_failed", "The live chat could not be closed completely.");
  }
  if ((results[0].meta.changes ?? 0) !== 1) {
    throw new HttpError(409, "live_chat_not_endable", "The live chat is not active or is assigned to another agent.");
  }
  return { liveChatId: input.liveChatId, status: "ended", endedAt };
}


export async function endCustomerLiveChat(database: D1Database, input: { liveChatId: string; customerPrincipalId: string }, now = new Date()): Promise<{ liveChatId: string; status: "ended"; endedAt: string }> {
  const endedAt=now.toISOString();
  const auditId="live_chat_customer_ended:"+input.liveChatId;
  const results=await database.batch([
    database.prepare("UPDATE support_live_chat_requests SET status=CASE WHEN assigned_agent_principal_id IS NULL THEN 'expired' ELSE 'ended' END, ended_at=?, updated_at=? WHERE live_chat_id=? AND customer_principal_id=? AND status IN ('waiting','accepted')").bind(endedAt,endedAt,input.liveChatId,input.customerPrincipalId),
    database.prepare("UPDATE support_conversations SET status='closed', updated_at=? WHERE conversation_id=(SELECT conversation_id FROM support_live_chat_requests WHERE live_chat_id=? AND customer_principal_id=? AND status IN ('ended','expired') AND ended_at=?) AND status IN ('active','paused')").bind(endedAt,input.liveChatId,input.customerPrincipalId,endedAt),
    database.prepare("UPDATE support_conversation_participants SET left_at=? WHERE conversation_id=(SELECT conversation_id FROM support_live_chat_requests WHERE live_chat_id=? AND customer_principal_id=? AND status IN ('ended','expired') AND ended_at=?) AND principal_id=? AND left_at IS NULL").bind(endedAt,input.liveChatId,input.customerPrincipalId,endedAt,input.customerPrincipalId),
    database.prepare("UPDATE support_conversation_participants SET left_at=? WHERE conversation_id=(SELECT conversation_id FROM support_live_chat_requests WHERE live_chat_id=? AND customer_principal_id=? AND status IN ('ended','expired') AND ended_at=?) AND principal_id=(SELECT assigned_agent_principal_id FROM support_live_chat_requests WHERE live_chat_id=?) AND left_at IS NULL").bind(endedAt,input.liveChatId,input.customerPrincipalId,endedAt,input.liveChatId),
    database.prepare("INSERT OR IGNORE INTO support_audit_events (audit_event_id,actor_principal_id,target_type,target_id,action,details_json,created_at) SELECT ?,?,'live_chat',?,'live_chat.ended',?,? WHERE EXISTS (SELECT 1 FROM support_live_chat_requests WHERE live_chat_id=? AND customer_principal_id=? AND status IN ('ended','expired') AND ended_at=?)").bind(auditId,input.customerPrincipalId,input.liveChatId,JSON.stringify({live_chat_id:input.liveChatId,ended_by:"customer"}),endedAt,input.liveChatId,input.customerPrincipalId,endedAt),
    database.prepare("INSERT INTO support_outbox (event_id,aggregate_type,aggregate_id,event_type,event_key,payload_json,status,attempts,available_at,created_at) SELECT ?,'conversation',conversation_id,'live_chat.ended',?,json_object('live_chat_id',?,'ended_by_principal_id',?,'assigned_agent_principal_id',assigned_agent_principal_id),'pending',0,?,? FROM support_live_chat_requests WHERE live_chat_id=? AND customer_principal_id=? AND status IN ('ended','expired') AND ended_at=? ON CONFLICT(event_key) DO NOTHING").bind(crypto.randomUUID(),"live_chat.customer_ended:"+input.liveChatId,input.liveChatId,input.customerPrincipalId,endedAt,endedAt,input.liveChatId,input.customerPrincipalId,endedAt)
  ]);
  if(results.some(r=>!r.success))throw new HttpError(503,"live_chat_end_failed","The live chat could not be closed completely.");
  if((results[0].meta.changes??0)!==1)throw new HttpError(409,"live_chat_not_endable","This live chat is no longer active.");
  return {liveChatId:input.liveChatId,status:"ended",endedAt};
}
