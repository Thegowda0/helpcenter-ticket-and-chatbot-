import { HttpError } from "../http/errors";

export interface CreateSupportConversationInput {
  principalId?: string | null;
  conversationType: "ai" | "human";
  title?: string;
  visitorKeyHash?: string | null;
  originTicketId?: string | null;
  createdAt?: string;
}

export interface SupportConversation {
  conversationId: string;
  principalId: string | null;
  conversationType: "ai" | "human";
  status: "active";
  title: string;
  createdAt: string;
}

/** Creates a distinct AI or human transcript; an AI transcript is never repurposed as a ticket transcript. */
export async function createSupportConversation(
  database: D1Database,
  input: CreateSupportConversationInput,
): Promise<SupportConversation> {
  if (!["ai", "human"].includes(input.conversationType)) {
    throw new HttpError(400, "invalid_conversation_type", "Conversation type must be AI or human.");
  }
  if (input.principalId != null && !/^[A-Za-z0-9._:-]{1,128}$/.test(input.principalId)) {
    throw new HttpError(400, "invalid_principal", "The conversation owner is invalid.");
  }
  if (input.visitorKeyHash != null && !/^[a-f0-9]{64}$/i.test(input.visitorKeyHash)) {
    throw new HttpError(400, "invalid_visitor_key", "The visitor identity must be a SHA-256 hash.");
  }
  const title = (input.title ?? "New conversation").trim().slice(0, 255) || "New conversation";
  const conversationId = crypto.randomUUID();
  const createdAt = input.createdAt ?? new Date().toISOString();

  const statements = [
    database.prepare(
      `INSERT INTO support_conversations (
        conversation_id, principal_id, conversation_type, status, title,
        visitor_key_hash, origin_ticket_id, last_committed_sequence, message_count,
        created_at, updated_at
      ) VALUES (?, ?, ?, 'active', ?, ?, ?, 0, 0, ?, ?)`,
    ).bind(
      conversationId, input.principalId ?? null, input.conversationType, title,
      input.visitorKeyHash ?? null, input.originTicketId ?? null, createdAt, createdAt,
    ),
  ];
  if (input.principalId) {
    statements.push(database.prepare(
      `INSERT INTO support_conversation_participants
        (conversation_id, principal_id, participant_role, joined_at, left_at)
       VALUES (?, ?, 'customer', ?, NULL)`,
    ).bind(conversationId, input.principalId, createdAt));
  }
  try {
    const results = await database.batch(statements);
    if (results.some((result) => !result.success)) throw new Error("Conversation batch failed");
  } catch {
    throw new HttpError(503, "conversation_create_failed", "The conversation could not be created.");
  }

  return {
    conversationId,
    principalId: input.principalId ?? null,
    conversationType: input.conversationType,
    status: "active",
    title,
    createdAt,
  };
}


/** Opens the customer's active AI transcript, creating it once across concurrent tabs. */
export async function getOrCreateActiveAiConversation(database: D1Database, principalId: string): Promise<SupportConversation & { created: boolean }> {
  if (!/^[A-Za-z0-9._:-]{1,128}$/.test(principalId)) throw new HttpError(400, "invalid_principal", "The conversation owner is invalid.");
  const now = new Date().toISOString();
  const candidateId = crypto.randomUUID();
  let inserted = false;
  try {
    const results = await database.batch([
      database.prepare(`INSERT OR IGNORE INTO support_conversations
        (conversation_id, principal_id, conversation_type, status, title, visitor_key_hash, origin_ticket_id,
         last_committed_sequence, message_count, created_at, updated_at)
        VALUES (?, ?, 'ai', 'active', 'New conversation', NULL, NULL, 0, 0, ?, ?)`).bind(candidateId, principalId, now, now),
      database.prepare(`INSERT OR IGNORE INTO support_conversation_participants
        (conversation_id, principal_id, participant_role, joined_at, left_at)
        SELECT conversation_id, ?, 'customer', ?, NULL FROM support_conversations
        WHERE principal_id = ? AND conversation_type = 'ai' AND status = 'active'
        ORDER BY updated_at DESC, conversation_id DESC LIMIT 1`).bind(principalId, now, principalId),
    ]);
    inserted = (results[0]?.meta?.changes ?? 0) > 0;
  } catch {
    throw new HttpError(503, "ai_conversation_unavailable", "The AI conversation could not be opened.");
  }
  const row = await database.prepare(`SELECT conversation_id AS conversationId, principal_id AS principalId,
      title, created_at AS createdAt FROM support_conversations
      WHERE principal_id = ? AND conversation_type = 'ai' AND status = 'active' LIMIT 1`)
    .bind(principalId).first<{conversationId:string;principalId:string;title:string;createdAt:string}>();
  if (!row) throw new HttpError(503, "ai_conversation_unavailable", "The active AI conversation could not be loaded.");
  return {...row, conversationType:"ai", status:"active", created:inserted && row.conversationId === candidateId};
}
