import { HttpError } from "../http/errors";

export type ConversationTypingActor = "visitor" | "agent";

const TYPING_LEASE_MS = 6_500;

export async function setConversationTyping(
  database: D1Database,
  input: {
    conversationId: string;
    principalId: string;
    actorType: ConversationTypingActor;
    isTyping: boolean;
  },
  now = new Date(),
): Promise<{ typing: boolean; expiresAt: string }> {
  const updatedAt = now.toISOString();
  const expiresAt = new Date(now.getTime() + (input.isTyping ? TYPING_LEASE_MS : 0)).toISOString();
  const saved = await database.prepare(
    "INSERT INTO support_conversation_typing (conversation_id,principal_id,actor_type,is_typing,updated_at,expires_at) " +
    "VALUES (?,?,?,?,?,?) ON CONFLICT(conversation_id,principal_id) DO UPDATE SET " +
    "actor_type=excluded.actor_type,is_typing=excluded.is_typing,updated_at=excluded.updated_at,expires_at=excluded.expires_at",
  ).bind(input.conversationId,input.principalId,input.actorType,input.isTyping?1:0,updatedAt,expiresAt).run();
  if (!saved.success) throw new HttpError(503,"conversation_typing_unavailable","Typing status could not be updated.");
  return {typing:input.isTyping,expiresAt};
}

export async function readConversationTyping(
  database: D1Database,
  conversationId: string,
  now = new Date(),
): Promise<{ visitorTyping: boolean; agentTyping: boolean }> {
  const result = await database.prepare(
    "SELECT actor_type AS actorType FROM support_conversation_typing " +
    "WHERE conversation_id=? AND is_typing=1 AND expires_at>?",
  ).bind(conversationId,now.toISOString()).all<{actorType:ConversationTypingActor}>();
  if (!result.success) throw new HttpError(503,"conversation_typing_unavailable","Typing status could not be loaded.");
  return {
    visitorTyping:result.results.some(row=>row.actorType==="visitor"),
    agentTyping:result.results.some(row=>row.actorType==="agent"),
  };
}
