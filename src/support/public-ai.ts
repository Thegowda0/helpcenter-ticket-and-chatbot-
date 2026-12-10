import type { Env } from "../env";
import { HttpError } from "../http/errors";
import { readJson } from "../http/body";
import { jsonResponse } from "../http/json";
import { appendSupportMessage } from "./messages";
import { listSupportMessages } from "./operations";

const VISITOR_ID = /^[a-f0-9-]{32,64}$/i;
const RESOURCE_ID = /^[A-Za-z0-9._:-]{1,128}$/;
const CLIENT_MESSAGE_ID = /^[A-Za-z0-9_-]{16,64}$/;

type PublicAiConversation = {
  conversationId: string;
  title: string;
  status: string;
  messageCount: number;
  lastCommittedSequence: number;
  createdAt: string;
  updatedAt: string;
};

async function sha256(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
}

function conversationSelect(): string {
  return "SELECT conversation_id AS conversationId,title,status," +
    "message_count AS messageCount,last_committed_sequence AS lastCommittedSequence," +
    "created_at AS createdAt,updated_at AS updatedAt FROM support_conversations";
}

async function visitorIdentity(visitorKey: unknown, sessionId: unknown): Promise<{
  visitorKeyHash: string;
  visitorSessionHash: string;
}> {
  if (typeof visitorKey !== "string" || !VISITOR_ID.test(visitorKey) ||
      typeof sessionId !== "string" || !VISITOR_ID.test(sessionId)) {
    throw new HttpError(400, "ai_visitor_identity_invalid", "Refresh the HelpCenter page and try again.");
  }
  const visitorKeyHash = await sha256(visitorKey);
  // A browser can keep several independent AI sessions. Bind each conversation
  // to both random values so the visitor can restore history without sharing it.
  const visitorSessionHash = await sha256(visitorKey + ":" + sessionId);
  return { visitorKeyHash, visitorSessionHash };
}

async function findOwnedConversation(
  database: D1Database,
  conversationId: string,
  visitorKeyHash: string,
  visitorSessionHash: string,
): Promise<PublicAiConversation | null> {
  return database.prepare(
    conversationSelect() +
    " WHERE conversation_id=? AND conversation_type='ai' AND principal_id IS NULL AND visitor_key_hash=? AND visitor_session_hash=? LIMIT 1",
  ).bind(conversationId, visitorKeyHash, visitorSessionHash).first<PublicAiConversation>();
}

/**
 * Guest sessions use the production AI worker, D1 message sequencing, outbox
 * and published-Knowledge retrieval. They never create principals or tickets.
 */
export async function handlePublicAiRoute(request: Request, env: Env, url: URL): Promise<Response | null> {
  const collection = url.pathname === "/v1/public/ai-conversations";
  const messagesMatch = /^\/v1\/public\/ai-conversations\/([A-Za-z0-9._:-]{1,128})\/messages$/.exec(url.pathname);
  if (!collection && !messagesMatch) return null;
  if (!env.DB) throw new HttpError(503, "database_not_configured", "The support database is not configured.");

  if (collection && request.method === "POST") {
    const body = await readJson<{ visitorKey?: unknown; sessionId?: unknown; title?: unknown }>(request, 4096);
    const identity = await visitorIdentity(body.visitorKey, body.sessionId);
    const now = new Date().toISOString();
    const candidateId = crypto.randomUUID();
    const title = typeof body.title === "string" ? body.title.trim().replace(/\s+/g, " ").slice(0, 72) : "";
    const inserted = await env.DB.prepare(
      "INSERT OR IGNORE INTO support_conversations " +
      "(conversation_id,principal_id,conversation_type,status,title,visitor_key_hash,visitor_session_hash,origin_ticket_id,last_committed_sequence,message_count,created_at,updated_at) " +
      "VALUES (?,NULL,'ai','active',?,?,?,NULL,0,0,?,?)",
    ).bind(candidateId, title || "New conversation", identity.visitorKeyHash, identity.visitorSessionHash, now, now).run();
    if (!inserted.success) throw new HttpError(503, "ai_conversation_create_failed", "The assistant conversation could not be opened.");

    const conversation = await env.DB.prepare(
      conversationSelect() +
      " WHERE visitor_key_hash=? AND visitor_session_hash=? AND conversation_type='ai' AND principal_id IS NULL AND status='active' LIMIT 1",
    ).bind(identity.visitorKeyHash, identity.visitorSessionHash).first<PublicAiConversation>();
    if (!conversation) throw new HttpError(503, "ai_conversation_create_failed", "The assistant conversation could not be opened.");

    const created = conversation.conversationId === candidateId;
    return jsonResponse({ data: { ...conversation, created } }, {
      status: created ? 201 : 200,
      headers: { "Cache-Control": "no-store" },
    });
  }

  if (collection && request.method === "GET") {
    const visitorKey = url.searchParams.get("visitorKey");
    if (typeof visitorKey !== "string" || !VISITOR_ID.test(visitorKey)) {
      throw new HttpError(400, "ai_visitor_identity_invalid", "Refresh the HelpCenter page and try again.");
    }
    const visitorKeyHash = await sha256(visitorKey);
    const rows = await env.DB.prepare(
      "SELECT c.conversation_id AS conversationId,c.title,c.status,c.message_count AS messageCount," +
      "c.created_at AS createdAt,c.updated_at AS updatedAt," +
      "(SELECT m.content FROM support_messages m WHERE m.conversation_id=c.conversation_id " +
      "AND m.visibility='public' AND m.deleted_at IS NULL ORDER BY m.conversation_sequence DESC LIMIT 1) AS lastMessagePreview " +
      "FROM support_conversations c WHERE c.visitor_key_hash=? AND c.conversation_type='ai' AND c.principal_id IS NULL " +
      "ORDER BY c.updated_at DESC,c.conversation_id DESC LIMIT 10",
    ).bind(visitorKeyHash).all<{
      conversationId: string; title: string; status: string; messageCount: number;
      createdAt: string; updatedAt: string; lastMessagePreview: string | null;
    }>();
    if (!rows.success) throw new HttpError(503, "ai_conversation_history_unavailable", "Conversation history could not be loaded.");
    return jsonResponse({ data: { items: rows.results } }, { headers: { "Cache-Control": "no-store" } });
  }

  const conversationId = messagesMatch![1];
  if (!RESOURCE_ID.test(conversationId)) throw new HttpError(400, "invalid_conversation_reference", "The conversation reference is invalid.");

  if (request.method === "GET") {
    const identity = await visitorIdentity(url.searchParams.get("visitorKey"), url.searchParams.get("sessionId"));
    const conversation = await findOwnedConversation(env.DB, conversationId, identity.visitorKeyHash, identity.visitorSessionHash);
    if (!conversation) throw new HttpError(404, "ai_conversation_not_found", "The assistant conversation was not found.");
    const rawAfter = url.searchParams.get("after");
    const rawLimit = url.searchParams.get("limit");
    const afterSequence = rawAfter === null ? 0 : Number(rawAfter);
    const limit = rawLimit === null ? 50 : Number(rawLimit);
    if (!Number.isSafeInteger(afterSequence) || afterSequence < 0 || !Number.isInteger(limit) || limit < 1 || limit > 100) {
      throw new HttpError(400, "invalid_ai_conversation_cursor", "The assistant conversation cursor or page size is invalid.");
    }
    const page = await listSupportMessages(env.DB, { conversationId, afterSequence, limit, includeInternal: false });
    return jsonResponse({ data: { conversation, ...page } }, { headers: { "Cache-Control": "no-store" } });
  }

  if (request.method === "POST") {
    const body = await readJson<{ visitorKey?: unknown; sessionId?: unknown; content?: unknown; clientMessageId?: unknown }>(request, 16_000);
    const identity = await visitorIdentity(body.visitorKey, body.sessionId);
    const conversation = await findOwnedConversation(env.DB, conversationId, identity.visitorKeyHash, identity.visitorSessionHash);
    if (!conversation) throw new HttpError(404, "ai_conversation_not_found", "The assistant conversation was not found.");
    if (conversation.status !== "active") throw new HttpError(409, "ai_conversation_not_active", "This AI conversation is no longer active.");

    const content = typeof body.content === "string" ? body.content.trim() : "";
    if (content.length < 2) throw new HttpError(400, "message_content_required", "Please enter a question.");
    if (content.length > 1_200) throw new HttpError(400, "message_content_too_long", "Questions must be 1,200 characters or fewer.");
    const clientMessageId = typeof body.clientMessageId === "string" ? body.clientMessageId : request.headers.get("idempotency-key") ?? "";
    if (!CLIENT_MESSAGE_ID.test(clientMessageId)) throw new HttpError(400, "client_message_id_required", "A valid message ID is required. Please retry your message.");

    const rateWindow = new Date(Date.now() - 60_000).toISOString();
    const recent = await env.DB.prepare(
      "SELECT COUNT(*) AS total FROM support_messages WHERE conversation_id=? AND sender_type='visitor' AND created_at>=?",
    ).bind(conversationId, rateWindow).first<{ total: number }>();
    if ((recent?.total ?? 0) >= 10) throw new HttpError(429, "ai_message_rate_limited", "Please wait a moment before sending another question.");

    const saved = await appendSupportMessage(env.DB, {
      conversationId, senderType: "visitor", content, clientMessageId,
    });
    if (!saved.duplicate && conversation.title === "New conversation") {
      const title = content.replace(/\s+/g, " ").slice(0, 72);
      await env.DB.prepare(
        "UPDATE support_conversations SET title=?,updated_at=? WHERE conversation_id=? AND title='New conversation'",
      ).bind(title, new Date().toISOString(), conversationId).run();
    }
    return jsonResponse({ data: saved }, { status: saved.duplicate ? 200 : 201, headers: { "Cache-Control": "no-store" } });
  }

  throw new HttpError(405, "method_not_allowed", "This method is not supported for this endpoint.");
}
