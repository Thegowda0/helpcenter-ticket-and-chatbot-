import type { Env } from "../env";
import { HttpError } from "../http/errors";
import { readJson } from "../http/body";
import { jsonResponse } from "../http/json";
import { appendSupportMessage } from "./messages";
import { listSupportMessages } from "./operations";
import { createLiveChatRequest } from "./live-chat-create";
import { dispatchWaitingLiveChats } from "./live-chat-routing";
import { requireVerifiedGuestTicket, sendGuestTicketOtp, verifyGuestTicketOtp } from "./guest-ticket-access";
import { upsertPushSubscription, revokePushSubscription } from "./web-push-subscriptions";
import { isAgentPresenceLeaseFresh, isWithinAgentSchedule, readAgentPresence } from "./agent-presence";
import { readConversationTyping, setConversationTyping } from "./live-chat-typing";
import { uploadSupportAttachment, readSupportAttachment } from "./attachments";
import { deleteGuestStagedAttachment, linkGuestMessageAttachments, listGuestStagedAttachments, parseGuestAttachmentIds, transferGuestAiAttachments, validateGuestAiAttachmentTransfer, validateGuestMessageAttachments } from "./guest-attachments";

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


type PublicGuestIdentity = {
  principalId: string;
  visitorKeyHash: string;
  visitorSessionHash: string;
  guestName: string;
  guestEmail: string;
};

async function ensureGuestIdentity(
  database: D1Database,
  identity: { visitorKeyHash: string; visitorSessionHash: string },
  name: string,
  email: string,
  now: string,
): Promise<PublicGuestIdentity> {
  const guestName = name.trim().replace(/\s+/g, " ");
  const guestEmail = email.trim().toLowerCase();
  if (guestName.length < 2 || guestName.length > 120 ||
      !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(guestEmail) || guestEmail.length > 254) {
    throw new HttpError(400, "guest_contact_invalid", "Enter your name and a valid email address to connect with support.");
  }

  const existing = await database.prepare(
    "SELECT visitor_key_hash AS visitorKeyHash,visitor_session_hash AS visitorSessionHash,principal_id AS principalId,guest_name AS guestName,guest_email AS guestEmail " +
    "FROM support_guest_identities WHERE visitor_session_hash=? LIMIT 1",
  ).bind(identity.visitorSessionHash).first<PublicGuestIdentity>();
  if (existing) {
    if (existing.visitorKeyHash !== identity.visitorKeyHash) {
      throw new HttpError(409, "guest_identity_conflict", "This support session is already bound to another browser identity.");
    }
    if (existing.guestEmail.toLowerCase() !== guestEmail) {
      throw new HttpError(409, "guest_contact_locked", "The email address for this support session cannot be changed after it is created.");
    }
    return existing;
  }

  // Deterministic non-authenticating principal IDs make concurrent requests
  // converge on the same guest identity without storing the raw browser key.
  const principalId = "guest_" + identity.visitorSessionHash.slice(0, 48);
  const results = await database.batch([
    database.prepare(
      "INSERT OR IGNORE INTO support_principals (principal_id,principal_type,status,display_name,email_normalized,created_at,updated_at) " +
      "VALUES (?,'customer','active',?,?,?,?)",
    ).bind(principalId, guestName, guestEmail, now, now),
    database.prepare(
      "INSERT OR IGNORE INTO principal_roles (assignment_id,principal_id,role,granted_by_principal_id,granted_at,revoked_at) " +
      "SELECT ?,?,'customer',NULL,?,NULL WHERE EXISTS (SELECT 1 FROM support_principals WHERE principal_id=? AND principal_type='customer' AND status='active')",
    ).bind(crypto.randomUUID(), principalId, now, principalId),
    database.prepare(
      "INSERT OR IGNORE INTO support_guest_identities (visitor_session_hash,visitor_key_hash,principal_id,guest_name,guest_email,email_verified_at,created_at,updated_at) " +
      "SELECT ?,?,?,?,?,NULL,?,? WHERE EXISTS (SELECT 1 FROM support_principals WHERE principal_id=? AND principal_type='customer' AND status='active')",
    ).bind(identity.visitorSessionHash, identity.visitorKeyHash, principalId, guestName, guestEmail, now, now, principalId),
  ]);
  if (results.some(result => !result.success)) {
    throw new HttpError(503, "guest_identity_create_failed", "Your guest support session could not be prepared.");
  }
  const created = await database.prepare(
    "SELECT visitor_key_hash AS visitorKeyHash,visitor_session_hash AS visitorSessionHash,principal_id AS principalId,guest_name AS guestName,guest_email AS guestEmail " +
    "FROM support_guest_identities WHERE visitor_session_hash=? LIMIT 1",
  ).bind(identity.visitorSessionHash).first<PublicGuestIdentity>();
  if (!created || created.visitorKeyHash !== identity.visitorKeyHash || created.principalId !== principalId) {
    throw new HttpError(409, "guest_identity_conflict", "This support session is already bound to another browser identity.");
  }
  return created;
}

async function findGuestIdentity(
  database: D1Database,
  identity: { visitorKeyHash: string; visitorSessionHash: string },
): Promise<PublicGuestIdentity | null> {
  return database.prepare(
    "SELECT visitor_key_hash AS visitorKeyHash,visitor_session_hash AS visitorSessionHash,principal_id AS principalId,guest_name AS guestName,guest_email AS guestEmail " +
    "FROM support_guest_identities WHERE visitor_key_hash=? AND visitor_session_hash=? LIMIT 1",
  ).bind(identity.visitorKeyHash, identity.visitorSessionHash).first<PublicGuestIdentity>();
}

async function hasExistingGuestMessage(
  database: D1Database,
  conversationId: string,
  clientMessageId: string,
): Promise<boolean> {
  const existing = await database.prepare(
    "SELECT message_id FROM support_messages WHERE conversation_id=? AND client_message_id=? " +
    "AND sender_type='visitor' AND visibility='public' LIMIT 1",
  ).bind(conversationId,clientMessageId).first<{message_id:string}>();
  return !!existing;
}

async function getOwnedLiveChat(
  database: D1Database,
  liveChatId: string,
  guestPrincipalId: string,
) {
  return database.prepare(
    "SELECT r.live_chat_id AS liveChatId,r.conversation_id AS conversationId,r.status," +
    "r.requested_at AS requestedAt,r.accepted_at AS acceptedAt,r.assigned_agent_principal_id AS assignedAgentPrincipalId," +
    "p.display_name AS assignedAgentName " +
    "FROM support_live_chat_requests r LEFT JOIN support_principals p ON p.principal_id=r.assigned_agent_principal_id " +
    "WHERE r.live_chat_id=? AND r.customer_principal_id=? LIMIT 1",
  ).bind(liveChatId, guestPrincipalId).first<{
    liveChatId: string; conversationId: string; status: "waiting"|"accepted"|"ended"|"expired";
    requestedAt: string; acceptedAt: string|null; assignedAgentPrincipalId: string|null; assignedAgentName: string|null;
  }>();
}

type ParsedGuestAttachmentRequest = {
  identity: {visitorKeyHash:string;visitorSessionHash:string};
  form: FormData | null;
  attachmentId: string | null;
};

async function parseGuestAttachmentRequest(request: Request, url: URL): Promise<ParsedGuestAttachmentRequest> {
  if (request.method === "GET") {
    return {
      identity: await visitorIdentity(url.searchParams.get("visitorKey"),url.searchParams.get("sessionId")),
      form: null,
      attachmentId: null,
    };
  }
  if (request.method === "POST") {
    const contentLength = Number(request.headers.get("content-length") ?? 0);
    if (contentLength > 11 * 1024 * 1024) {
      throw new HttpError(413,"attachment_size_invalid","Attachments must be 10 MB or smaller.");
    }
    let form: FormData;
    try { form = await request.formData(); }
    catch { throw new HttpError(400,"attachment_form_invalid","Choose a valid file to upload."); }
    return {
      identity: await visitorIdentity(form.get("visitorKey"),form.get("sessionId")),
      form,
      attachmentId: null,
    };
  }
  if (request.method === "DELETE") {
    const body = await readJson<{visitorKey?:unknown;sessionId?:unknown;attachmentId?:unknown}>(request,4096);
    return {
      identity: await visitorIdentity(body.visitorKey,body.sessionId),
      form: null,
      attachmentId: typeof body.attachmentId === "string" ? body.attachmentId : "",
    };
  }
  throw new HttpError(405,"method_not_allowed","Use GET, POST or DELETE to manage staged attachments.");
}

async function handleGuestAttachmentCollection(
  request: Request,
  env: Env,
  database: D1Database,
  input: {
    conversationId: string;
    uploaderPrincipalId: string | null;
    ticketId: string | null;
    parsed: ParsedGuestAttachmentRequest;
  },
): Promise<Response> {
  const now = new Date();
  if (request.method === "GET") {
    const items = await listGuestStagedAttachments(database,input.conversationId,input.uploaderPrincipalId,now);
    return jsonResponse({data:{items}},{headers:{"Cache-Control":"no-store"}});
  }
  if (request.method === "DELETE") {
    const result = await deleteGuestStagedAttachment(env,database,{
      conversationId:input.conversationId,
      uploaderPrincipalId:input.uploaderPrincipalId,
      attachmentId:input.parsed.attachmentId ?? "",
    },now);
    return jsonResponse({data:result},{headers:{"Cache-Control":"no-store"}});
  }
  const file = input.parsed.form?.get("file");
  if (typeof File === "undefined" || !(file instanceof File)) {
    throw new HttpError(400,"attachment_file_required","Choose a file to upload.");
  }
  const current = await listGuestStagedAttachments(database,input.conversationId,input.uploaderPrincipalId,now);
  if (current.length >= 5) throw new HttpError(409,"attachment_limit_reached","You can stage up to five files in one support conversation.");
  const uploaded = await uploadSupportAttachment(env,{
    database,
    conversationId:input.conversationId,
    ticketId:input.ticketId,
    principalId:input.uploaderPrincipalId,
    file,
  },now);
  return jsonResponse({data:uploaded},{status:201,headers:{"Cache-Control":"no-store"}});
}

/**
 * Guest sessions use the production AI worker, D1 message sequencing, outbox
 * and published-Knowledge retrieval. They never create principals or tickets.
 */
export async function handlePublicAiRoute(request: Request, env: Env, url: URL): Promise<Response | null> {
  const collection = url.pathname === "/v1/public/ai-conversations";
  const feedbackMatch = /^\/v1\/public\/ai-conversations\/([A-Za-z0-9._:-]{1,128})\/messages\/([A-Za-z0-9._:-]{1,128})\/feedback$/.exec(url.pathname);
  const messagesMatch = /^\/v1\/public\/ai-conversations\/([A-Za-z0-9._:-]{1,128})\/messages$/.exec(url.pathname);

  const escalationMatch = /^\/v1\/public\/ai-conversations\/([A-Za-z0-9._:-]{1,128})\/escalate$/.exec(url.pathname);
  const escalationStatusMatch = /^\/v1\/public\/ai-conversations\/([A-Za-z0-9._:-]{1,128})\/escalation$/.exec(url.pathname);
  const liveMessagesMatch = /^\/v1\/public\/live-chats\/([A-Za-z0-9._:-]{1,128})\/messages$/.exec(url.pathname);
  const liveActivityMatch = /^\/v1\/public\/live-chats\/([A-Za-z0-9._:-]{1,128})\/activity$/.exec(url.pathname);
  const liveTypingMatch = /^\/v1\/public\/live-chats\/([A-Za-z0-9._:-]{1,128})\/typing$/.exec(url.pathname);
  const aiAttachmentsMatch = /^\/v1\/public\/ai-conversations\/([A-Za-z0-9._:-]{1,128})\/attachments$/.exec(url.pathname);
  const liveAttachmentsMatch = /^\/v1\/public\/live-chats\/([A-Za-z0-9._:-]{1,128})\/attachments$/.exec(url.pathname);
  const guestTicketAttachmentsMatch = /^\/v1\/public\/guest-tickets\/([A-Za-z0-9._:-]{1,128})\/attachments$/.exec(url.pathname);
  const publicAttachmentDownloadMatch = /^\/v1\/public\/attachments\/([A-Za-z0-9._:-]{1,128})$/.exec(url.pathname);
  const guestTicketOtpMatch = /^\/v1\/public\/guest-tickets\/([A-Za-z0-9._:-]{1,128})\/otp$/.exec(url.pathname);
  const guestTicketVerifyMatch = /^\/v1\/public\/guest-tickets\/([A-Za-z0-9._:-]{1,128})\/verify$/.exec(url.pathname);
  const guestTicketMessagesMatch = /^\/v1\/public\/guest-tickets\/([A-Za-z0-9._:-]{1,128})\/messages$/.exec(url.pathname);
  const publicPushConfig = url.pathname === "/v1/public/push/config";
  const publicPushSubscriptions = url.pathname === "/v1/public/push/subscriptions";
  if (!collection && !messagesMatch && !feedbackMatch && !escalationMatch && !escalationStatusMatch && !liveMessagesMatch && !liveActivityMatch && !liveTypingMatch && !aiAttachmentsMatch && !liveAttachmentsMatch && !guestTicketAttachmentsMatch && !publicAttachmentDownloadMatch &&
      !guestTicketOtpMatch && !guestTicketVerifyMatch && !guestTicketMessagesMatch && !publicPushConfig && !publicPushSubscriptions) return null;
  if (!env.DB) throw new HttpError(503, "database_not_configured", "The support database is not configured.");

  if (publicPushConfig && request.method === "GET") {
    return jsonResponse({
      data: {
        enabled: Boolean(env.WEB_PUSH_VAPID_PUBLIC_KEY && env.WEB_PUSH_VAPID_PRIVATE_KEY && env.WEB_PUSH_SUBJECT),
        publicKey: env.WEB_PUSH_VAPID_PUBLIC_KEY ?? null,
      },
    }, { headers: { "Cache-Control": "no-store" } });
  }

  if (publicPushSubscriptions) {
    if (request.method !== "POST" && request.method !== "DELETE") {
      throw new HttpError(405, "method_not_allowed", "Use POST or DELETE to manage browser notifications.");
    }
    const body = await readJson<{
      visitorKey?: unknown; sessionId?: unknown; endpoint?: unknown;
      keys?: { p256dh?: unknown; auth?: unknown }; expirationTime?: unknown;
    }>(request, 8192);
    const identity = await visitorIdentity(body.visitorKey, body.sessionId);
    const guest = await findGuestIdentity(env.DB, identity);
    if (!guest) throw new HttpError(404, "guest_identity_not_found", "Connect with support before enabling guest conversation notifications.");
    if (request.method === "POST") {
      const data = await upsertPushSubscription(env.DB, guest.principalId, {
        endpoint: body.endpoint,
        p256dh: body.keys?.p256dh,
        auth: body.keys?.auth,
        expirationTime: body.expirationTime,
        userAgent: request.headers.get("user-agent"),
      });
      return jsonResponse({ data }, { status: 201, headers: { "Cache-Control": "no-store" } });
    }
    if (typeof body.endpoint !== "string" || !body.endpoint) {
      throw new HttpError(400, "push_endpoint_required", "A browser push endpoint is required.");
    }
    const data = await revokePushSubscription(env.DB, guest.principalId, body.endpoint);
    return jsonResponse({ data }, { headers: { "Cache-Control": "no-store" } });
  }

  if (publicAttachmentDownloadMatch) {
    if (request.method !== "GET") throw new HttpError(405,"method_not_allowed","Use GET to download a support attachment.");
    const attachmentId = publicAttachmentDownloadMatch[1];
    const identity = await visitorIdentity(url.searchParams.get("visitorKey"),url.searchParams.get("sessionId"));
    const attachment = await env.DB.prepare(
      "SELECT a.conversation_id AS conversationId,a.ticket_id AS ticketId,a.status," +
      "m.visibility AS visibility,c.conversation_type AS conversationType,c.principal_id AS ownerPrincipalId," +
      "c.visitor_key_hash AS visitorKeyHash,c.visitor_session_hash AS visitorSessionHash " +
      "FROM support_attachments a JOIN support_conversations c ON c.conversation_id=a.conversation_id " +
      "LEFT JOIN support_messages m ON m.message_id=a.message_id WHERE a.attachment_id=? LIMIT 1",
    ).bind(attachmentId).first<{
      conversationId:string;ticketId:string|null;status:string;visibility:string|null;
      conversationType:string;ownerPrincipalId:string|null;visitorKeyHash:string|null;visitorSessionHash:string|null;
    }>();
    if (!attachment || attachment.status !== "attached" || attachment.visibility !== "public") {
      throw new HttpError(404,"attachment_not_found","The attachment was not found.");
    }
    if (attachment.conversationType === "ai") {
      if (attachment.ownerPrincipalId !== null ||
          attachment.visitorKeyHash !== identity.visitorKeyHash ||
          attachment.visitorSessionHash !== identity.visitorSessionHash) {
        throw new HttpError(404,"attachment_not_found","The attachment was not found.");
      }
    } else {
      const guest = await findGuestIdentity(env.DB,identity);
      if (!guest || attachment.ownerPrincipalId !== guest.principalId) {
        throw new HttpError(404,"attachment_not_found","The attachment was not found.");
      }
      if (attachment.ticketId) {
        await requireVerifiedGuestTicket(env.DB,attachment.ticketId,identity);
      } else {
        const live = await env.DB.prepare(
          "SELECT 1 AS owned FROM support_live_chat_requests WHERE conversation_id=? AND customer_principal_id=? LIMIT 1",
        ).bind(attachment.conversationId,guest.principalId).first<{owned:number}>();
        if (!live) throw new HttpError(404,"attachment_not_found","The attachment was not found.");
      }
    }
    return readSupportAttachment(env,env.DB,attachmentId);
  }

  if (aiAttachmentsMatch) {
    const conversationId = aiAttachmentsMatch[1];
    if (!RESOURCE_ID.test(conversationId)) throw new HttpError(400,"invalid_ai_conversation_reference","The assistant conversation reference is invalid.");
    const parsed = await parseGuestAttachmentRequest(request,url);
    const source = await findOwnedConversation(env.DB,conversationId,parsed.identity.visitorKeyHash,parsed.identity.visitorSessionHash);
    if (!source) throw new HttpError(404,"ai_conversation_not_found","The assistant conversation was not found.");
    if (!["active","paused"].includes(source.status)) {
      throw new HttpError(409,"ai_attachment_staging_closed","Files can only be staged before this AI conversation is handed off.");
    }
    return handleGuestAttachmentCollection(request,env,env.DB,{
      conversationId,
      uploaderPrincipalId:null,
      ticketId:null,
      parsed,
    });
  }

  if (liveAttachmentsMatch) {
    const liveChatId = liveAttachmentsMatch[1];
    if (!RESOURCE_ID.test(liveChatId)) throw new HttpError(400,"invalid_live_chat_reference","The live-chat reference is invalid.");
    const parsed = await parseGuestAttachmentRequest(request,url);
    const guest = await findGuestIdentity(env.DB,parsed.identity);
    if (!guest) throw new HttpError(404,"live_chat_not_found","The live conversation was not found.");
    const chat = await getOwnedLiveChat(env.DB,liveChatId,guest.principalId);
    if (!chat) throw new HttpError(404,"live_chat_not_found","The live conversation was not found.");
    if (!["waiting","accepted"].includes(chat.status)) {
      throw new HttpError(409,"live_chat_not_writable","This support conversation is no longer accepting attachments.");
    }
    return handleGuestAttachmentCollection(request,env,env.DB,{
      conversationId:chat.conversationId,
      uploaderPrincipalId:guest.principalId,
      ticketId:null,
      parsed,
    });
  }

  if (guestTicketAttachmentsMatch) {
    const ticketId = guestTicketAttachmentsMatch[1];
    if (!RESOURCE_ID.test(ticketId)) throw new HttpError(400,"invalid_ticket_reference","The ticket reference is invalid.");
    const parsed = await parseGuestAttachmentRequest(request,url);
    const ticket = await requireVerifiedGuestTicket(env.DB,ticketId,parsed.identity);
    if (request.method !== "GET" && ["closed","archived","converted"].includes(ticket.status)) {
      throw new HttpError(409,"guest_ticket_not_writable","This ticket is closed and no longer accepts attachments.");
    }
    return handleGuestAttachmentCollection(request,env,env.DB,{
      conversationId:ticket.humanConversationId,
      uploaderPrincipalId:ticket.principalId,
      ticketId:ticket.ticketId,
      parsed,
    });
  }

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

  if (escalationMatch && request.method === "POST") {
    const conversationId = escalationMatch[1];
    const body = await readJson<{
      visitorKey?: unknown; sessionId?: unknown; name?: unknown; email?: unknown;
      issue?: unknown; idempotencyKey?: unknown; attachmentIds?: unknown;
    }>(request, 16_000);
    const identity = await visitorIdentity(body.visitorKey, body.sessionId);
    const source = await findOwnedConversation(env.DB, conversationId, identity.visitorKeyHash, identity.visitorSessionHash);
    if (!source) {
      throw new HttpError(409, "ai_escalation_unavailable", "This AI conversation is no longer available for human support.");
    }
    const issue = typeof body.issue === "string" ? body.issue.trim() : "";
    if (issue.length < 100) throw new HttpError(400, "ai_escalation_concern_too_short", "Please describe your concern in at least 100 characters.");
    if (issue.length > 5_000) throw new HttpError(400, "ai_escalation_concern_too_long", "Your concern must be 5,000 characters or fewer.");
    const idempotencyKey = typeof body.idempotencyKey === "string" ? body.idempotencyKey : request.headers.get("idempotency-key") ?? "";
    if (!CLIENT_MESSAGE_ID.test(idempotencyKey)) throw new HttpError(400, "idempotency_key_required", "A valid support request ID is required. Please try again.");
    const attachmentIds = parseGuestAttachmentIds(body.attachmentIds);

    const guest = await ensureGuestIdentity(
      env.DB, identity,
      typeof body.name === "string" ? body.name : "",
      typeof body.email === "string" ? body.email : "",
      new Date().toISOString(),
    );
    const firstMessageId = "guest_handoff_" + (await sha256(idempotencyKey)).slice(0, 32);
    // The source AI conversation is marked converted as part of the handoff transaction.
    // Allow a retry only when the same browser-owned source already has its handoff row.
    // createLiveChatRequest still verifies the original idempotency key and message content.
    const existingChat = await env.DB.prepare(
      "SELECT conversation_id AS conversationId FROM support_live_chat_requests " +
      "WHERE origin_ai_conversation_id=? AND customer_principal_id=? LIMIT 1",
    ).bind(conversationId,guest.principalId).first<{conversationId:string}>();
    if (!["active","paused"].includes(source.status) &&
        !(source.status === "converted" && existingChat)) {
      throw new HttpError(409, "ai_escalation_unavailable", "This AI conversation is no longer available for human support.");
    }
    if (attachmentIds.length) {
      await validateGuestAiAttachmentTransfer(env.DB,{
        attachmentIds,
        sourceConversationId:conversationId,
        targetConversationId:existingChat?.conversationId ?? "__new_guest_handoff__",
        uploaderPrincipalId:guest.principalId,
        firstMessageClientId:firstMessageId,
      });
    }
    const chat = await createLiveChatRequest(env.DB, {
      customerPrincipalId: guest.principalId,
      subject: "HelpCenter human support",
      idempotencyKey,
      originAiConversationId: conversationId,
      guestOwner: identity,
    });
    const saved = await appendSupportMessage(env.DB, {
      conversationId: chat.conversationId,
      senderPrincipalId: guest.principalId,
      senderType: "visitor",
      content: issue,
      clientMessageId: firstMessageId,
    });
    if (attachmentIds.length) {
      await transferGuestAiAttachments(env.DB,{
        attachmentIds,
        sourceConversationId:conversationId,
        targetConversationId:chat.conversationId,
        uploaderPrincipalId:guest.principalId,
        messageId:saved.messageId,
      });
    }
    try { await dispatchWaitingLiveChats(env.DB, new Date(), 20); } catch { /* scheduled dispatch recovers the waiting row */ }
    const current = await getOwnedLiveChat(env.DB, chat.liveChatId, guest.principalId);
    if (!current) throw new HttpError(503, "live_chat_confirmation_failed", "Your support request was saved but could not be confirmed.");
    return jsonResponse({
      data: {
        ...current,
        created: chat.created,
        firstMessageId: saved.messageId,
        firstMessageSequence: saved.conversationSequence,
        maxWaitMessages: 3,
        waitMinutes: 5,
        agentAssigned: current.status === "accepted",
        agentConnected: current.status === "accepted",
      },
    }, { status: chat.created ? 201 : 200, headers: { "Cache-Control": "no-store" } });
  }

  if (escalationStatusMatch && request.method === "GET") {
    const conversationId = escalationStatusMatch[1];
    const identity = await visitorIdentity(url.searchParams.get("visitorKey"), url.searchParams.get("sessionId"));
    const source = await findOwnedConversation(env.DB, conversationId, identity.visitorKeyHash, identity.visitorSessionHash);
    if (!source) throw new HttpError(404, "ai_conversation_not_found", "The assistant conversation was not found.");
    const guest = await findGuestIdentity(env.DB, identity);
    if (!guest) return jsonResponse({ data: { liveChat: null } }, { headers: { "Cache-Control": "no-store" } });
    const reference = await env.DB.prepare(
      "SELECT live_chat_id AS liveChatId FROM support_live_chat_requests WHERE origin_ai_conversation_id=? AND customer_principal_id=? LIMIT 1",
    ).bind(conversationId, guest.principalId).first<{liveChatId:string}>();
    if (!reference) return jsonResponse({ data: { liveChat: null } }, { headers: { "Cache-Control": "no-store" } });
    const liveChat = await getOwnedLiveChat(env.DB, reference.liveChatId, guest.principalId);
    const ticket = liveChat?.status === "expired" ? await env.DB.prepare(
      "SELECT t.ticket_id AS ticketId,t.ticket_number AS ticketNumber,t.status,t.guest_email AS guestEmail," +
      "a.email_verified_at AS emailVerifiedAt " +
      "FROM support_tickets t JOIN support_guest_identities g ON g.principal_id=t.customer_principal_id " +
      "AND g.visitor_key_hash=t.guest_key_hash " +
      "LEFT JOIN support_guest_ticket_access a ON a.ticket_id=t.ticket_id AND a.guest_principal_id=g.principal_id " +
      "AND a.visitor_key_hash=g.visitor_key_hash AND a.visitor_session_hash=g.visitor_session_hash " +
      "WHERE t.human_conversation_id=? AND t.guest_key_hash=? AND g.visitor_session_hash=? LIMIT 1",
    ).bind(liveChat.conversationId,identity.visitorKeyHash,identity.visitorSessionHash).first<{
      ticketId:string;ticketNumber:string;status:string;guestEmail:string;emailVerifiedAt:string|null;
    }>() : null;
    return jsonResponse({
      data: {
        liveChat,
        ticket: ticket ? {
          ticketId:ticket.ticketId,
          ticketNumber:ticket.ticketNumber,
          status:ticket.status,
          accessVerificationRequired:!ticket.emailVerifiedAt,
          emailVerified:!!ticket.emailVerifiedAt,
          emailMasked:ticket.guestEmail.replace(/^(.).+(@.+)$/,"$1••••$2"),
        } : null,
        maxWaitMessages: 3,
        waitMinutes: 5,
      },
    }, { headers: { "Cache-Control": "no-store" } });
  }

  if (liveActivityMatch) {
    if (request.method !== "GET") throw new HttpError(405,"method_not_allowed","Use GET to read live-chat presence and typing status.");
    const liveChatId = liveActivityMatch[1];
    if (!RESOURCE_ID.test(liveChatId)) throw new HttpError(400,"invalid_live_chat_reference","The live-chat reference is invalid.");
    const identity = await visitorIdentity(url.searchParams.get("visitorKey"),url.searchParams.get("sessionId"));
    const guest = await findGuestIdentity(env.DB,identity);
    if (!guest) throw new HttpError(404,"live_chat_not_found","The live conversation was not found.");
    const chat = await getOwnedLiveChat(env.DB,liveChatId,guest.principalId);
    if (!chat) throw new HttpError(404,"live_chat_not_found","The live conversation was not found.");
    if (chat.status === "expired") throw new HttpError(409,"guest_ticket_email_verification_required","This waiting conversation has moved to a secure email-verified ticket.");
    const now = new Date();
    const typing = await readConversationTyping(env.DB,chat.conversationId,now);
    let agentOnline = false;
    let availableAgentCount: number | null = null;
    if (chat.assignedAgentPrincipalId) {
      const presence = await readAgentPresence(env.DB,chat.assignedAgentPrincipalId,now);
      agentOnline = chat.status === "accepted" && isAgentPresenceLeaseFresh(presence.lastSeenAt,now);
    } else if (chat.status === "waiting") {
      const candidates = await env.DB.prepare(
        "SELECT p.principal_id AS principalId,ap.is_available AS isAvailable,ap.last_seen_at AS lastSeenAt," +
        "ap.cooldown_until AS cooldownUntil,ap.force_logged_out AS forceLoggedOut," +
        "ap.daily_available_from AS dailyAvailableFrom,ap.daily_available_until AS dailyAvailableUntil," +
        "COALESCE(ap.timezone,'UTC') AS timezone " +
        "FROM support_principals p LEFT JOIN support_agent_presence ap ON ap.principal_id=p.principal_id " +
        "WHERE p.status='active' AND p.principal_type IN ('agent','admin') " +
        "AND EXISTS (SELECT 1 FROM principal_roles pr WHERE pr.principal_id=p.principal_id " +
        "AND pr.revoked_at IS NULL AND pr.role IN ('agent','supervisor','admin')) " +
        "AND NOT EXISTS (SELECT 1 FROM support_live_chat_declines d WHERE d.live_chat_id=? AND d.agent_principal_id=p.principal_id) " +
        "AND (SELECT COUNT(*) FROM support_live_chat_requests active WHERE active.assigned_agent_principal_id=p.principal_id AND active.status='accepted') < 3",
      ).bind(liveChatId).all<{
        principalId:string;isAvailable:number|null;lastSeenAt:string|null;cooldownUntil:string|null;
        forceLoggedOut:number|null;dailyAvailableFrom:string|null;dailyAvailableUntil:string|null;timezone:string;
      }>();
      if (!candidates.success) throw new HttpError(503,"agent_presence_list_unavailable","Agent availability could not be checked.");
      availableAgentCount = candidates.results.filter(agent =>
        agent.isAvailable === 1 &&
        agent.forceLoggedOut === 0 &&
        !(agent.cooldownUntil && Date.parse(agent.cooldownUntil) > now.getTime()) &&
        isAgentPresenceLeaseFresh(agent.lastSeenAt,now) &&
        isWithinAgentSchedule(now,agent.dailyAvailableFrom,agent.dailyAvailableUntil,agent.timezone),
      ).length;
    }
    return jsonResponse({data:{
      status:chat.status,
      agentName:chat.assignedAgentName,
      agentOnline,
      availableAgentCount,
      visitorTyping:typing.visitorTyping,
      agentTyping:typing.agentTyping,
    }},{headers:{"Cache-Control":"no-store"}});
  }

  if (liveTypingMatch) {
    if (request.method !== "POST") throw new HttpError(405,"method_not_allowed","Use POST to update visitor typing status.");
    const liveChatId = liveTypingMatch[1];
    if (!RESOURCE_ID.test(liveChatId)) throw new HttpError(400,"invalid_live_chat_reference","The live-chat reference is invalid.");
    const body = await readJson<{visitorKey?:unknown;sessionId?:unknown;isTyping?:unknown}>(request,4096);
    if (typeof body.isTyping !== "boolean") throw new HttpError(400,"typing_state_required","Specify whether you are typing.");
    const identity = await visitorIdentity(body.visitorKey,body.sessionId);
    const guest = await findGuestIdentity(env.DB,identity);
    if (!guest) throw new HttpError(404,"live_chat_not_found","The live conversation was not found.");
    const chat = await getOwnedLiveChat(env.DB,liveChatId,guest.principalId);
    if (!chat) throw new HttpError(404,"live_chat_not_found","The live conversation was not found.");
    if (!["waiting","accepted"].includes(chat.status)) throw new HttpError(409,"live_chat_not_writable","This support conversation is no longer active.");
    const data = await setConversationTyping(env.DB,{
      conversationId:chat.conversationId,
      principalId:guest.principalId,
      actorType:"visitor",
      isTyping:body.isTyping,
    });
    return jsonResponse({data},{headers:{"Cache-Control":"no-store"}});
  }

  if (liveMessagesMatch) {
    const liveChatId = liveMessagesMatch[1];
    if (!RESOURCE_ID.test(liveChatId)) throw new HttpError(400, "invalid_live_chat_reference", "The live-chat reference is invalid.");
    let body: {visitorKey?:unknown;sessionId?:unknown;content?:unknown;clientMessageId?:unknown;attachmentIds?:unknown}|null = null;
    if (request.method === "POST") body = await readJson(request, 16_000);
    const identity = await visitorIdentity(
      request.method === "GET" ? url.searchParams.get("visitorKey") : body?.visitorKey,
      request.method === "GET" ? url.searchParams.get("sessionId") : body?.sessionId,
    );
    const guest = await findGuestIdentity(env.DB, identity);
    if (!guest) throw new HttpError(404, "live_chat_not_found", "The live conversation was not found.");
    const chat = await getOwnedLiveChat(env.DB, liveChatId, guest.principalId);
    if (!chat) throw new HttpError(404, "live_chat_not_found", "The live conversation was not found.");
    if (chat.status === "expired") {
      throw new HttpError(409, "guest_ticket_email_verification_required", "This waiting conversation has moved to a secure email-verified ticket.");
    }

    if (request.method === "GET") {
      const rawAfter = url.searchParams.get("after");
      const rawBefore = url.searchParams.get("before");
      const rawLimit = url.searchParams.get("limit");
      if (rawAfter !== null && rawBefore !== null) throw new HttpError(400, "invalid_message_cursor", "Use either an after or before message cursor, not both.");
      const afterSequence = rawAfter === null ? undefined : Number(rawAfter);
      const beforeSequence = rawBefore === null ? undefined : Number(rawBefore);
      const limit = rawLimit === null ? 50 : Number(rawLimit);
      if ((afterSequence !== undefined && (!Number.isSafeInteger(afterSequence)||afterSequence<0)) ||
          (beforeSequence !== undefined && (!Number.isSafeInteger(beforeSequence)||beforeSequence<1)) ||
          !Number.isInteger(limit)||limit<1||limit>100) {
        throw new HttpError(400, "invalid_message_cursor", "The live conversation cursor or page size is invalid.");
      }
      const page=await listSupportMessages(env.DB,{
        conversationId:chat.conversationId,
        ...(afterSequence===undefined?{}:{afterSequence}),
        ...(beforeSequence===undefined?{}:{beforeSequence}),
        limit,
        includeInternal:false,
      });
      const lastReadSequence = page.messages.reduce((max, message) => Math.max(max, message.conversationSequence), 0);
      const cursor = await env.DB.prepare(
        "INSERT INTO support_read_cursors (conversation_id,principal_id,last_read_sequence,updated_at) VALUES (?,?,?,?) " +
        "ON CONFLICT(conversation_id,principal_id) DO UPDATE SET last_read_sequence=MAX(last_read_sequence,excluded.last_read_sequence),updated_at=excluded.updated_at",
      ).bind(chat.conversationId, guest.principalId, lastReadSequence, new Date().toISOString()).run();
      if (!cursor.success) throw new HttpError(503, "live_chat_read_state_unavailable", "Your conversation was loaded but its read position could not be saved.");
      return jsonResponse({ data: { liveChat: chat, ...page } }, { headers: { "Cache-Control": "no-store" } });
    }

    if (request.method === "POST") {
      const messageBody = body ?? {};
      const text = typeof messageBody.content === "string" ? messageBody.content.trim() : "";
      const attachmentIds = parseGuestAttachmentIds(messageBody.attachmentIds);
      if (!text && attachmentIds.length === 0) throw new HttpError(400, "message_content_required", "A message must contain text or an attachment.");
      if (text.length > 5_000) throw new HttpError(400, "message_content_too_long", "Messages must be 5,000 characters or fewer.");
      const clientMessageId = typeof messageBody.clientMessageId === "string" ? messageBody.clientMessageId : "";
      if (!CLIENT_MESSAGE_ID.test(clientMessageId)) throw new HttpError(400, "client_message_id_required", "A valid message ID is required. Please retry your message.");
      if (!["waiting","accepted"].includes(chat.status)) throw new HttpError(409, "live_chat_not_writable", "This support conversation is no longer accepting messages.");

      if (attachmentIds.length) {
        await validateGuestMessageAttachments(env.DB,{
          attachmentIds,conversationId:chat.conversationId,
          uploaderPrincipalId:guest.principalId,clientMessageId,
        });
      }
      // A retry of an already-committed message must still return its original
      // row even after the waiting-message allowance has been exhausted.
      const alreadySaved = await hasExistingGuestMessage(env.DB,chat.conversationId,clientMessageId);
      if (chat.status === "waiting" && !alreadySaved) {
        const sent = await env.DB.prepare(
          "SELECT COUNT(*) AS total FROM support_messages WHERE conversation_id=? AND sender_type='visitor' AND visibility='public' AND message_kind='message' AND deleted_at IS NULL",
        ).bind(chat.conversationId).first<{total:number}>();
        if (Number(sent?.total ?? 0) >= 3) throw new HttpError(409, "live_chat_pre_agent_limit", "You have sent the three messages allowed while waiting. An agent will reply when one connects.");
      }
      const saved = await appendSupportMessage(env.DB, {
        conversationId: chat.conversationId,
        senderPrincipalId: guest.principalId,
        senderType: "visitor",
        content: text,
        clientMessageId,
      });
      if (attachmentIds.length) {
        await linkGuestMessageAttachments(env.DB,{
          attachmentIds,conversationId:chat.conversationId,
          uploaderPrincipalId:guest.principalId,messageId:saved.messageId,ticketId:null,
        });
      }
      return jsonResponse({ data: saved }, { status: saved.duplicate ? 200 : 201, headers: { "Cache-Control": "no-store" } });
    }
    throw new HttpError(405, "method_not_allowed", "This method is not supported for this endpoint.");
  }


  if (guestTicketOtpMatch) {
    if (request.method !== "POST") throw new HttpError(405, "method_not_allowed", "Use POST to request a ticket access code.");
    const ticketId = guestTicketOtpMatch[1];
    if (!RESOURCE_ID.test(ticketId)) throw new HttpError(400, "invalid_ticket_reference", "The ticket reference is invalid.");
    const body = await readJson<{visitorKey?:unknown;sessionId?:unknown}>(request, 4096);
    const identity = await visitorIdentity(body.visitorKey, body.sessionId);
    const result = await sendGuestTicketOtp(env.DB, env, ticketId, identity);
    return jsonResponse({data:result},{headers:{"Cache-Control":"no-store"}});
  }

  if (guestTicketVerifyMatch) {
    if (request.method !== "POST") throw new HttpError(405, "method_not_allowed", "Use POST to verify a ticket access code.");
    const ticketId = guestTicketVerifyMatch[1];
    if (!RESOURCE_ID.test(ticketId)) throw new HttpError(400, "invalid_ticket_reference", "The ticket reference is invalid.");
    const body = await readJson<{visitorKey?:unknown;sessionId?:unknown;code?:unknown}>(request, 4096);
    const identity = await visitorIdentity(body.visitorKey, body.sessionId);
    const result = await verifyGuestTicketOtp(env.DB, ticketId, identity, body.code);
    return jsonResponse({data:result},{headers:{"Cache-Control":"no-store"}});
  }

  if (guestTicketMessagesMatch) {
    const ticketId = guestTicketMessagesMatch[1];
    if (!RESOURCE_ID.test(ticketId)) throw new HttpError(400, "invalid_ticket_reference", "The ticket reference is invalid.");
    let body: {visitorKey?:unknown;sessionId?:unknown;content?:unknown;clientMessageId?:unknown;attachmentIds?:unknown}|null = null;
    if (request.method === "POST") body = await readJson(request, 16_000);
    const identity = await visitorIdentity(
      request.method === "GET" ? url.searchParams.get("visitorKey") : body?.visitorKey,
      request.method === "GET" ? url.searchParams.get("sessionId") : body?.sessionId,
    );
    const ticket = await requireVerifiedGuestTicket(env.DB, ticketId, identity);
    if (request.method === "GET") {
      const rawAfter = url.searchParams.get("after");
      const rawBefore = url.searchParams.get("before");
      const rawLimit = url.searchParams.get("limit");
      if (rawAfter !== null && rawBefore !== null) throw new HttpError(400, "invalid_message_cursor", "Use either an after or before message cursor, not both.");
      const afterSequence = rawAfter === null ? undefined : Number(rawAfter);
      const beforeSequence = rawBefore === null ? undefined : Number(rawBefore);
      const limit = rawLimit === null ? 50 : Number(rawLimit);
      if ((afterSequence !== undefined && (!Number.isSafeInteger(afterSequence)||afterSequence<0)) ||
          (beforeSequence !== undefined && (!Number.isSafeInteger(beforeSequence)||beforeSequence<1)) ||
          !Number.isInteger(limit)||limit<1||limit>100) {
        throw new HttpError(400, "invalid_message_cursor", "The ticket message cursor or page size is invalid.");
      }
      const page = await listSupportMessages(env.DB,{
        conversationId:ticket.humanConversationId,
        ...(afterSequence===undefined?{}:{afterSequence}),
        ...(beforeSequence===undefined?{}:{beforeSequence}),
        limit,
        includeInternal:false,
      });
      const lastReadSequence = page.messages.reduce((max,message)=>Math.max(max,message.conversationSequence),0);
      const cursor = await env.DB.prepare(
        "INSERT INTO support_read_cursors (conversation_id,principal_id,last_read_sequence,updated_at) VALUES (?,?,?,?) " +
        "ON CONFLICT(conversation_id,principal_id) DO UPDATE SET last_read_sequence=MAX(last_read_sequence,excluded.last_read_sequence),updated_at=excluded.updated_at",
      ).bind(ticket.humanConversationId,ticket.principalId,lastReadSequence,new Date().toISOString()).run();
      if (!cursor.success) throw new HttpError(503,"guest_ticket_read_state_unavailable","The ticket messages loaded, but read status could not be saved.");
      return jsonResponse({
        data:{
          ticket:{ticketId:ticket.ticketId,ticketNumber:ticket.ticketNumber,status:ticket.status,emailVerified:true,guestName:ticket.guestName,guestEmailMasked:ticket.guestEmail.replace(/^(.).+(@.+)$/,"$1••••$2")},
          ...page,
        },
      },{headers:{"Cache-Control":"no-store"}});
    }

    if (request.method === "POST") {
      const messageBody = body ?? {};
      const text = typeof messageBody.content === "string" ? messageBody.content.trim() : "";
      const attachmentIds = parseGuestAttachmentIds(messageBody.attachmentIds);
      if (!text && attachmentIds.length === 0) throw new HttpError(400,"message_content_required","A ticket reply must contain text or an attachment.");
      if (text.length>5_000) throw new HttpError(400,"message_content_too_long","Ticket replies must be 5,000 characters or fewer.");
      const clientMessageId = typeof messageBody.clientMessageId === "string" ? messageBody.clientMessageId : "";
      if (!CLIENT_MESSAGE_ID.test(clientMessageId)) throw new HttpError(400,"client_message_id_required","A valid message ID is required. Please retry your reply.");
      if (["closed","archived","converted"].includes(ticket.status)) {
        throw new HttpError(409,"guest_ticket_not_writable","This ticket is closed and no longer accepts replies.");
      }
      if (attachmentIds.length) {
        await validateGuestMessageAttachments(env.DB,{
          attachmentIds,conversationId:ticket.humanConversationId,
          uploaderPrincipalId:ticket.principalId,clientMessageId,
        });
      }
      // Do not rate-limit an idempotent retry: the same client message ID can
      // only resolve to its original visitor message or be rejected as a conflict.
      const alreadySaved = await hasExistingGuestMessage(env.DB,ticket.humanConversationId,clientMessageId);
      if (!alreadySaved) {
        const rateWindow = new Date(Date.now()-60_000).toISOString();
        const recent = await env.DB.prepare(
          "SELECT COUNT(*) AS total FROM support_messages WHERE conversation_id=? AND sender_type='visitor' AND created_at>=?",
        ).bind(ticket.humanConversationId,rateWindow).first<{total:number}>();
        if ((recent?.total??0)>=10) throw new HttpError(429,"guest_ticket_reply_rate_limited","Please wait a moment before sending another reply.");
      }
      const saved = await appendSupportMessage(env.DB,{
        conversationId:ticket.humanConversationId,
        ticketId:ticket.ticketId,
        senderPrincipalId:ticket.principalId,
        senderType:"visitor",
        content:text,
        clientMessageId,
      });
      if (attachmentIds.length) {
        await linkGuestMessageAttachments(env.DB,{
          attachmentIds,conversationId:ticket.humanConversationId,
          uploaderPrincipalId:ticket.principalId,messageId:saved.messageId,ticketId:ticket.ticketId,
        });
      }
      return jsonResponse({data:saved},{status:saved.duplicate?200:201,headers:{"Cache-Control":"no-store"}});
    }
    throw new HttpError(405,"method_not_allowed","This method is not supported for this endpoint.");
  }

  if (feedbackMatch) {
    if (request.method !== "POST") {
      throw new HttpError(405, "method_not_allowed", "This method is not supported for this endpoint.");
    }
    const conversationId = feedbackMatch[1];
    const messageId = feedbackMatch[2];
    const body = await readJson<{ visitorKey?: unknown; sessionId?: unknown; helpful?: unknown; comment?: unknown }>(request, 4096);
    const identity = await visitorIdentity(body.visitorKey, body.sessionId);
    const conversation = await findOwnedConversation(env.DB, conversationId, identity.visitorKeyHash, identity.visitorSessionHash);
    if (!conversation) throw new HttpError(404, "ai_conversation_not_found", "The assistant conversation was not found.");
    if (typeof body.helpful !== "boolean") {
      throw new HttpError(400, "ai_feedback_vote_invalid", "Choose whether this answer was helpful.");
    }
    const comment = typeof body.comment === "string" ? body.comment.trim() : "";
    if (comment.length > 1000) throw new HttpError(400, "ai_feedback_comment_too_long", "Feedback comments must be 1,000 characters or fewer.");

    const answer = await env.DB.prepare(
      "SELECT message_id FROM support_messages WHERE message_id=? AND conversation_id=? AND sender_type='assistant' AND visibility='public' AND message_kind='message' AND deleted_at IS NULL LIMIT 1",
    ).bind(messageId, conversationId).first<{ message_id: string }>();
    if (!answer) throw new HttpError(404, "ai_answer_not_found", "The assistant answer was not found.");

    const now = new Date().toISOString();
    const feedbackId = crypto.randomUUID();
    const saved = await env.DB.prepare(
      "INSERT INTO support_ai_answer_feedback (feedback_id,conversation_id,message_id,visitor_key_hash,helpful,comment,created_at,updated_at) " +
      "VALUES (?,?,?,?,?,?,?,?) ON CONFLICT(message_id,visitor_key_hash) DO UPDATE SET helpful=excluded.helpful,comment=excluded.comment,updated_at=excluded.updated_at",
    ).bind(feedbackId, conversationId, messageId, identity.visitorKeyHash, body.helpful ? 1 : 0, comment, now, now).run();
    if (!saved.success) throw new HttpError(503, "ai_feedback_save_failed", "Your feedback could not be saved. Please try again.");

    const counts = await env.DB.prepare(
      "SELECT COUNT(*) AS total,COALESCE(SUM(helpful),0) AS helpfulCount," +
      "COALESCE(SUM(CASE WHEN helpful=0 THEN 1 ELSE 0 END),0) AS notHelpfulCount " +
      "FROM support_ai_answer_feedback WHERE message_id=?",
    ).bind(messageId).first<{ total: number; helpfulCount: number; notHelpfulCount: number }>();
    const current = await env.DB.prepare(
      "SELECT feedback_id AS feedbackId FROM support_ai_answer_feedback WHERE message_id=? AND visitor_key_hash=? LIMIT 1",
    ).bind(messageId, identity.visitorKeyHash).first<{ feedbackId: string }>();
    if (!counts || !current) throw new HttpError(503, "ai_feedback_summary_unavailable", "Your feedback was saved, but its summary could not be loaded.");
    return jsonResponse({
      data: {
        feedbackId: current.feedbackId,
        helpful: body.helpful,
        total: Number(counts.total) || 0,
        helpfulCount: Number(counts.helpfulCount) || 0,
        notHelpfulCount: Number(counts.notHelpfulCount) || 0,
      },
    }, { headers: { "Cache-Control": "no-store" } });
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
