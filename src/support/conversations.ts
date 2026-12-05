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
