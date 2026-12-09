import { HttpError } from "../http/errors";

export type CustomerLiveChat = {
  liveChatId: string;
  conversationId: string;
  status: "waiting" | "accepted" | "ended" | "expired";
  requestedAt: string;
  acceptedAt: string | null;
  endedAt: string | null;
  assignedAgentPrincipalId: string | null;
  assignedAgentName: string | null;
  lastAgentDeclinedAt: string | null;
};

export async function getCustomerCurrentLiveChat(database: D1Database, customerPrincipalId: string): Promise<CustomerLiveChat | null> {
  const result = await database.prepare(
    `SELECT r.live_chat_id AS liveChatId, r.conversation_id AS conversationId,
            r.status,
            r.requested_at AS requestedAt, r.accepted_at AS acceptedAt, r.ended_at AS endedAt,
            r.assigned_agent_principal_id AS assignedAgentPrincipalId,
            a.display_name AS assignedAgentName,
            (SELECT MAX(d.declined_at) FROM support_live_chat_declines d
              WHERE d.live_chat_id = r.live_chat_id) AS lastAgentDeclinedAt
       FROM support_live_chat_requests r
       LEFT JOIN support_principals a ON a.principal_id = r.assigned_agent_principal_id
      WHERE r.customer_principal_id = ? AND r.status IN ('waiting', 'accepted', 'ended', 'expired')
      ORDER BY r.requested_at DESC LIMIT 1`,
  ).bind(customerPrincipalId).first<CustomerLiveChat>();
  if (result === null) return null;
  if (!result.liveChatId || !result.conversationId) throw new HttpError(503, "live_chat_restore_unavailable", "Your live chat could not be restored.");
  return result;
}

export async function getCustomerLiveChatById(
  database: D1Database,
  customerPrincipalId: string,
  liveChatId: string,
): Promise<CustomerLiveChat> {
  const result = await database.prepare(
    `SELECT r.live_chat_id AS liveChatId, r.conversation_id AS conversationId,
            r.status,
            r.requested_at AS requestedAt, r.accepted_at AS acceptedAt, r.ended_at AS endedAt,
            r.assigned_agent_principal_id AS assignedAgentPrincipalId,
            a.display_name AS assignedAgentName,
            (SELECT MAX(d.declined_at) FROM support_live_chat_declines d
              WHERE d.live_chat_id = r.live_chat_id) AS lastAgentDeclinedAt
       FROM support_live_chat_requests r
       LEFT JOIN support_principals a ON a.principal_id = r.assigned_agent_principal_id
      WHERE r.live_chat_id = ? AND r.customer_principal_id = ?
      LIMIT 1`,
  ).bind(liveChatId, customerPrincipalId).first<CustomerLiveChat>();
  if (result === null) {
    throw new HttpError(404, "live_chat_not_found", "This live chat could not be found in your support history.");
  }
  if (!result.liveChatId || !result.conversationId) {
    throw new HttpError(503, "live_chat_restore_unavailable", "Your live chat could not be restored.");
  }
  return result;
}
