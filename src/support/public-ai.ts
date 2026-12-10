import type { Env } from "../env";
import { HttpError } from "../http/errors";
import { readJson } from "../http/body";
import { jsonResponse } from "../http/json";
import { appendSupportMessage } from "./messages";
import { listSupportMessages } from "./operations";

/**
 * Public HelpCenter AI conversations are scoped to a random browser visitor key.
 * Only its SHA-256 digest is stored; the raw key never leaves the browser/request.
 * These transcripts remain separate from customer accounts, live chats and tickets.
 */
export async function handlePublicAiRoute(request: Request, env: Env, url: URL): Promise<Response | null> {
  const currentRoute = url.pathname === "/v1/public/ai-conversations/current";
  const messageRoute = /^\/v1\/public\/ai-conversations\/([A-Za-z0-9._:-]{1,128})\/messages$/.exec(url.pathname);
  if (!currentRoute && !messageRoute) return null;

  if (!env.DB) throw new HttpError(503, "database_not_configured", "The support database is not configured.");

  const body = request.method === "GET"
    ? null
    : await readJson<{ visitorKey?: unknown; content?: unknown; clientMessageId?: unknown }>(request, 24_000);
  const visitorKey = request.method === "GET" ? url.searchParams.get("visitorKey") : body?.visitorKey;
  if (typeof visitorKey !== "string" || visitorKey.length < 16 || visitorKey.length > 128) {
    throw new HttpError(400, "visitor_identity_invalid", "A valid anonymous visitor identity is required.");
  }

  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(visitorKey));
  const visitorKeyHash = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");

  if (currentRoute) {
    if (request.method !== "POST") {
      throw new HttpError(405, "method_not_allowed", "This method is not supported for this endpoint.");
    }

    const candidateId = crypto.randomUUID();
    const now = new Date().toISOString();
    const inserted = await env.DB.prepare(
      "INSERT OR IGNORE INTO support_conversations (conversation_id,principal_id,conversation_type,status,title,visitor_key_hash,origin_ticket_id,last_committed_sequence,message_count,created_at,updated_at) VALUES (?,NULL,'ai','active','HelpCenter assistant',?,NULL,0,0,?,?)",
    ).bind(candidateId, visitorKeyHash, now, now).run();
    if (!inserted.success) {
      throw new HttpError(503, "ai_conversation_unavailable", "The assistant could not be opened.");
    }

    const conversation = await env.DB.prepare(
      "SELECT conversation_id AS conversationId,title,status,message_count AS messageCount,last_committed_sequence AS lastCommittedSequence,created_at AS createdAt,updated_at AS updatedAt FROM support_conversations WHERE visitor_key_hash=? AND conversation_type='ai' AND status='active' LIMIT 1",
    ).bind(visitorKeyHash).first<Record<string, unknown>>();
    if (!conversation) {
      throw new HttpError(503, "ai_conversation_unavailable", "The assistant could not be opened.");
    }

    const created = (inserted.meta.changes ?? 0) === 1 && conversation.conversationId === candidateId;
    return jsonResponse({ data: { ...conversation, created } }, {
      status: created ? 201 : 200,
      headers: { "Cache-Control": "no-store" },
    });
  }

  const conversationId = messageRoute![1];
  const conversation = await env.DB.prepare(
    "SELECT conversation_id AS conversationId,title,status,message_count AS messageCount,last_committed_sequence AS lastCommittedSequence,created_at AS createdAt,updated_at AS updatedAt FROM support_conversations WHERE conversation_id=? AND visitor_key_hash=? AND conversation_type='ai' LIMIT 1",
  ).bind(conversationId, visitorKeyHash).first<Record<string, unknown>>();
  if (!conversation) {
    throw new HttpError(404, "ai_conversation_not_found", "The assistant conversation was not found.");
  }

  if (request.method === "POST") {
    if (conversation.status !== "active") {
      throw new HttpError(409, "ai_conversation_not_active", "This assistant conversation is no longer active.");
    }
    const content = typeof body?.content === "string" ? body.content.trim() : "";
    if (!content) throw new HttpError(400, "message_content_required", "A message cannot be empty.");
    if (content.length > 8_000) {
      throw new HttpError(400, "message_content_too_long", "Messages must be 8,000 characters or fewer.");
    }

    const clientMessageId = typeof body?.clientMessageId === "string"
      ? body.clientMessageId
      : request.headers.get("idempotency-key") ?? undefined;
    const saved = await appendSupportMessage(env.DB, {
      conversationId,
      senderType: "visitor",
      content,
      clientMessageId,
    });
    return jsonResponse({ data: saved }, {
      status: saved.duplicate ? 200 : 201,
      headers: { "Cache-Control": "no-store" },
    });
  }

  if (request.method === "GET") {
    const afterSequence = Number(url.searchParams.get("after") ?? "0");
    const limit = Number(url.searchParams.get("limit") ?? "50");
    if (!Number.isSafeInteger(afterSequence) || afterSequence < 0 ||
        !Number.isInteger(limit) || limit < 1 || limit > 100) {
      throw new HttpError(400, "invalid_ai_conversation_cursor", "The assistant conversation cursor is invalid.");
    }
    const page = await listSupportMessages(env.DB, {
      conversationId,
      afterSequence,
      limit,
      includeInternal: false,
    });
    return jsonResponse({ data: { conversation, ...page } }, {
      headers: { "Cache-Control": "no-store" },
    });
  }

  throw new HttpError(405, "method_not_allowed", "This method is not supported for this endpoint.");
}
