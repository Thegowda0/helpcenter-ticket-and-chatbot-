import { HttpError } from "../http/errors";

export type SupportSenderType = "customer" | "visitor" | "agent" | "assistant" | "system";
export type SupportMessageKind = "message" | "system_event" | "internal_note" | "handoff_summary";
export type SupportVisibility = "public" | "internal";

export interface AppendSupportMessageInput {
  conversationId: string;
  ticketId?: string | null;
  senderPrincipalId?: string | null;
  senderType: SupportSenderType;
  messageKind?: SupportMessageKind;
  visibility?: SupportVisibility;
  content: string;
  metadata?: Record<string, unknown> | null;
  clientMessageId?: string | null;
  createdAt?: string;
}

export interface AppendedSupportMessage {
  messageId: string;
  conversationId: string;
  ticketId: string | null;
  conversationSequence: number;
  ticketSequence: number | null;
  duplicate: boolean;
}

const CLIENT_ID = /^[A-Za-z0-9._:-]{8,128}$/;
const ID = /^[A-Za-z0-9._:-]{1,128}$/;

function validate(input: AppendSupportMessageInput): Required<Pick<
  AppendSupportMessageInput,
  "conversationId" | "senderType" | "content"
>> & AppendSupportMessageInput {
  if (!ID.test(input.conversationId) || (input.ticketId != null && !ID.test(input.ticketId))) {
    throw new HttpError(400, "invalid_support_reference", "A valid conversation and ticket reference are required.");
  }
  if (input.senderPrincipalId != null && !ID.test(input.senderPrincipalId)) {
    throw new HttpError(400, "invalid_sender", "The message sender is invalid.");
  }
  if (!["customer", "visitor", "agent", "assistant", "system"].includes(input.senderType)) {
    throw new HttpError(400, "invalid_sender_type", "The message sender type is invalid.");
  }
  if (typeof input.content !== "string" || input.content.length > 20000) {
    throw new HttpError(400, "invalid_message_content", "Message content must be 20,000 characters or fewer.");
  }
  const messageKind = input.messageKind ?? "message";
  const visibility = input.visibility ?? "public";
  if (!["message", "system_event", "internal_note", "handoff_summary"].includes(messageKind) ||
      !["public", "internal"].includes(visibility)) {
    throw new HttpError(400, "invalid_message_classification", "The message classification is invalid.");
  }
  if (["internal_note", "handoff_summary"].includes(messageKind) && visibility !== "internal") {
    throw new HttpError(400, "internal_message_visibility_required", "Internal notes and handoff summaries must remain internal.");
  }
  if (input.clientMessageId != null && !CLIENT_ID.test(input.clientMessageId)) {
    throw new HttpError(400, "invalid_client_message_id", "The client message identifier is invalid.");
  }
  if (["customer", "visitor", "agent"].includes(input.senderType) && !input.clientMessageId) {
    throw new HttpError(400, "client_message_id_required", "Customer and agent messages require an idempotency identifier.");
  }
  if (input.metadata != null) {
    try {
      if (JSON.stringify(input.metadata).length > 16000) throw new Error("too large");
    } catch {
      throw new HttpError(400, "invalid_message_metadata", "Message metadata is invalid or too large.");
    }
  }
  return { ...input, conversationId: input.conversationId, senderType: input.senderType, content: input.content };
}

async function findDuplicate(
  database: D1Database,
  conversationId: string,
  clientMessageId: string,
): Promise<(AppendedSupportMessage & { sender_type: string; content: string }) | null> {
  return database.prepare(
    `SELECT message_id AS messageId, conversation_id AS conversationId, ticket_id AS ticketId,
            conversation_sequence AS conversationSequence, ticket_sequence AS ticketSequence,
            sender_type, content
       FROM support_messages
      WHERE conversation_id = ? AND client_message_id = ?
      LIMIT 1`,
  ).bind(conversationId, clientMessageId).first();
}

/**
 * Inserts a message as one SQLite write. The BEFORE/AFTER triggers allocate
 * sequence state, update unread counters and create its outbox event atomically.
 * No auto-increment ID or client timestamp is used as a synchronization cursor.
 */
export async function appendSupportMessage(
  database: D1Database,
  rawInput: AppendSupportMessageInput,
): Promise<AppendedSupportMessage> {
  const input = validate(rawInput);
  const ticketId = input.ticketId ?? null;
  const clientMessageId = input.clientMessageId ?? null;

  if (clientMessageId) {
    const existing = await findDuplicate(database, input.conversationId, clientMessageId);
    if (existing) {
      if (existing.content !== input.content || existing.sender_type !== input.senderType ||
          existing.ticketId !== ticketId) {
        throw new HttpError(409, "idempotency_key_reused", "This message identifier was already used for different content.");
      }
      return {
        messageId: existing.messageId,
        conversationId: existing.conversationId,
        ticketId: existing.ticketId,
        conversationSequence: existing.conversationSequence,
        ticketSequence: existing.ticketSequence,
        duplicate: true,
      };
    }
  }

  const messageId = crypto.randomUUID();
  const createdAt = input.createdAt ?? new Date().toISOString();
  const metadataJson = input.metadata == null ? null : JSON.stringify(input.metadata);
  try {
    const result = await database.prepare(
      `INSERT INTO support_messages (
        message_id, conversation_id, ticket_id, conversation_sequence, ticket_sequence,
        sender_principal_id, sender_type, message_kind, visibility, content,
        metadata_json, client_message_id, created_at
      )
      SELECT ?, c.conversation_id, ?, c.last_committed_sequence + 1,
             CASE WHEN ? IS NULL THEN NULL ELSE t.last_committed_sequence + 1 END,
             ?, ?, ?, ?, ?, ?, ?, ?
        FROM support_conversations c
        LEFT JOIN support_tickets t
          ON t.ticket_id = ? AND t.human_conversation_id = c.conversation_id
       WHERE c.conversation_id = ?
         AND c.status IN ('active', 'paused')
         AND (? IS NULL OR (
           t.ticket_id IS NOT NULL AND t.status NOT IN ('closed', 'archived', 'converted')
         ))`,
    ).bind(
      messageId, ticketId, ticketId, input.senderPrincipalId ?? null, input.senderType,
      input.messageKind ?? "message", input.visibility ?? "public", input.content,
      metadataJson, clientMessageId, createdAt, ticketId, input.conversationId, ticketId,
    ).run();

    if (!result.success) throw new Error("Message insert failed");
    if ((result.meta.changes ?? 0) !== 1) {
      throw new HttpError(409, "conversation_not_writable", "The conversation or ticket is no longer accepting messages.");
    }
  } catch (error) {
    if (error instanceof HttpError) throw error;
    if (clientMessageId) {
      const existing = await findDuplicate(database, input.conversationId, clientMessageId);
      if (existing) {
        if (existing.content !== input.content || existing.sender_type !== input.senderType ||
            existing.ticketId !== ticketId) {
          throw new HttpError(409, "idempotency_key_reused", "This message identifier was already used for different content.");
        }
        return {
          messageId: existing.messageId,
          conversationId: existing.conversationId,
          ticketId: existing.ticketId,
          conversationSequence: existing.conversationSequence,
          ticketSequence: existing.ticketSequence,
          duplicate: true,
        };
      }
    }
    const message = error instanceof Error ? error.message.toLowerCase() : "";
    if (/conversation_sequence_or_status_conflict|ticket_sequence_or_status_conflict/.test(message)) {
      throw new HttpError(409, "conversation_write_conflict", "The conversation changed while saving this message. Please retry.");
    }
    throw new HttpError(503, "message_persistence_failed", "The message could not be saved. Please retry.");
  }

  const saved = await database.prepare(
    `SELECT message_id AS messageId, conversation_id AS conversationId, ticket_id AS ticketId,
            conversation_sequence AS conversationSequence, ticket_sequence AS ticketSequence
       FROM support_messages WHERE message_id = ? LIMIT 1`,
  ).bind(messageId).first<AppendedSupportMessage>();

  if (!saved) {
    throw new HttpError(503, "message_confirmation_failed", "The message was written but could not be confirmed.");
  }
  return { ...saved, duplicate: false };
}
