import type { Env } from "../env";
import { HttpError } from "../http/errors";

const EMAIL_RE = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/;
const MAX_BODY_CHARS = 200_000;
const MAX_ATTACHMENT_COUNT = 10;
const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024;

export interface InboundEmailAttachment {
  fileName?: string | null;
  contentType?: string | null;
  content: Uint8Array;
}

export interface InboundEmailPayload {
  envelopeFrom: string;
  envelopeTo: string;
  messageId: string | null;
  inReplyTo: string | null;
  references: string[];
  senderName?: string | null;
  subject?: string | null;
  text?: string | null;
  html?: string | null;
  to?: string[];
  cc?: string[];
  attachments?: InboundEmailAttachment[];
  receivedAt?: string | null;
}

export function normalizeEmailAddress(value: string): string {
  return value.trim().replace(/^<|>$/g, "").toLowerCase();
}

function normalizedSubject(value: string): string {
  return value.trim().replace(/^(\s*(re|fw|fwd)\s*:\s*)+/i, "").replace(/\s+/g, " ").toLowerCase().slice(0, 300);
}

function cleanText(value: string, limit: number): string {
  return value.replace(/\u0000/g, "").replace(/\r\n?/g, "\n").slice(0, limit);
}

function preview(value: string): string {
  return cleanText(value, MAX_BODY_CHARS).replace(/\s+/g, " ").trim().slice(0, 240);
}

function safeFileName(value: string): string {
  const safe = value.normalize("NFKC").replace(/[\\/]/g, "_").replace(/[\u0000-\u001f\u007f]/g, "")
    .replace(/[^A-Za-z0-9._ -]/g, "_").trim().slice(0, 120);
  return safe || "email-attachment";
}

function hex(bytes: Uint8Array): string {
  return [...bytes].map(value => value.toString(16).padStart(2, "0")).join("");
}

function safeMessageId(value: string | null | undefined): string | null {
  const candidate = value?.trim() ?? "";
  return candidate.length <= 998 && /^<[^\s<>]{1,990}>$/.test(candidate) ? candidate : null;
}

function uniqueReferences(references: string[]): string[] {
  return [...new Set(references.map(value => safeMessageId(value)).filter((value): value is string => value !== null))].slice(-20);
}

async function pickAutomaticAssignee(database: D1Database): Promise<string | null> {
  const candidates = await database.prepare(
    `SELECT p.principal_id AS principalId,
            COUNT(t.thread_id) AS openEmailCount
       FROM support_principals p
       LEFT JOIN support_email_threads t
         ON t.assigned_agent_principal_id=p.principal_id AND t.status='open'
      WHERE p.status='active' AND p.principal_type IN ('agent','admin')
        AND EXISTS (
          SELECT 1 FROM principal_roles r
           WHERE r.principal_id=p.principal_id AND r.revoked_at IS NULL
             AND r.role IN ('agent','supervisor','admin')
        )
      GROUP BY p.principal_id
      ORDER BY CASE WHEN p.principal_type='agent' THEN 0 ELSE 1 END ASC,
               openEmailCount ASC, p.display_name COLLATE NOCASE ASC, p.principal_id ASC
      LIMIT 1`,
  ).all<{ principalId: string; openEmailCount: number }>();
  return candidates.success ? candidates.results[0]?.principalId ?? null : null;
}

async function findThreadForInbound(
  database: D1Database,
  mailboxId: string,
  senderEmail: string,
  subjectKey: string,
  inReplyTo: string | null,
  references: string[],
): Promise<{ threadId: string; status: string; assignedAgentPrincipalId: string | null } | null> {
  const headerCandidates = uniqueReferences([...(inReplyTo ? [inReplyTo] : []), ...references]);
  for (const header of headerCandidates) {
    const match = await database.prepare(
      `SELECT t.thread_id AS threadId,t.status,t.assigned_agent_principal_id AS assignedAgentPrincipalId
         FROM support_email_messages m
         JOIN support_email_threads t ON t.thread_id=m.thread_id
        WHERE m.mailbox_id=? AND m.internet_message_id=? AND t.status<>'archived'
        LIMIT 1`,
    ).bind(mailboxId, header).first<{ threadId: string; status: string; assignedAgentPrincipalId: string | null }>();
    if (match) return match;
  }
  if (!subjectKey) return null;
  return database.prepare(
    `SELECT thread_id AS threadId,status,assigned_agent_principal_id AS assignedAgentPrincipalId
       FROM support_email_threads
      WHERE mailbox_id=? AND requester_email=? AND normalized_subject=?
        AND status='open'
      ORDER BY last_message_at DESC LIMIT 1`,
  ).bind(mailboxId, senderEmail, subjectKey)
    .first<{ threadId: string; status: string; assignedAgentPrincipalId: string | null }>();
}

/**
 * Stores an inbound Cloudflare Email Routing event as a durable mailbox thread.
 * Envelope addresses, not spoofable From/To MIME headers, decide mailbox routing
 * and sender identity. Message-ID deduplication makes provider retries safe.
 */
export async function ingestInboundEmail(env: Env, input: InboundEmailPayload, now = new Date()) {
  if (!env.DB) throw new Error("email_inbox_database_not_configured");
  const senderEmail = normalizeEmailAddress(input.envelopeFrom);
  const recipientEmail = normalizeEmailAddress(input.envelopeTo);
  if (!EMAIL_RE.test(senderEmail) || !EMAIL_RE.test(recipientEmail)) throw new Error("email_envelope_address_invalid");

  const mailbox = await env.DB.prepare(
    "SELECT mailbox_id AS mailboxId,email_address AS emailAddress,assignment_mode AS assignmentMode FROM support_email_mailboxes WHERE email_address=? COLLATE NOCASE AND is_active=1 LIMIT 1",
  ).bind(recipientEmail).first<{ mailboxId: string; emailAddress: string; assignmentMode: "automatic" | "manual" }>();
  if (!mailbox) return { matched: false as const, duplicate: false, threadId: null };

  const internetMessageId = safeMessageId(input.messageId);
  if (internetMessageId) {
    const duplicate = await env.DB.prepare(
      "SELECT message_id AS messageId,thread_id AS threadId FROM support_email_messages WHERE mailbox_id=? AND internet_message_id=? LIMIT 1",
    ).bind(mailbox.mailboxId, internetMessageId).first<{ messageId: string; threadId: string }>();
    if (duplicate) return { matched: true as const, duplicate: true, threadId: duplicate.threadId };
  }

  const rawAttachments = input.attachments ?? [];
  if (rawAttachments.length > MAX_ATTACHMENT_COUNT) throw new Error("email_attachment_count_exceeded");
  if (rawAttachments.length && !env.SUPPORT_ATTACHMENTS) throw new Error("email_attachment_storage_not_configured");

  const subject = cleanText(input.subject?.trim() || "(no subject)", 500).replace(/\s+/g, " ").trim();
  const subjectKey = normalizedSubject(subject) || "(no subject)";
  const htmlBody = cleanText(input.html ?? "", MAX_BODY_CHARS);
  const htmlFallback = htmlBody.replace(/<\s*(script|style)[^>]*>[\s\S]*?<\/\s*\1\s*>/gi, " ")
    .replace(/<[^>]+>/g, " ").replace(/&nbsp;|&#160;/gi, " ").replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<").replace(/&gt;/gi, ">").replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'");
  const textBody = cleanText(input.text || htmlFallback, MAX_BODY_CHARS);
  const receivedAtCandidate = input.receivedAt ? Date.parse(input.receivedAt) : NaN;
  const createdAt = Number.isFinite(receivedAtCandidate) ? new Date(receivedAtCandidate).toISOString() : now.toISOString();
  const inReplyTo = safeMessageId(input.inReplyTo);
  const references = uniqueReferences(input.references);
  const priorThread = await findThreadForInbound(env.DB, mailbox.mailboxId, senderEmail, subjectKey, inReplyTo, references);
  const threadId = priorThread?.threadId ?? crypto.randomUUID();
  const messageId = crypto.randomUUID();
  const newlyAssignedAgentPrincipalId = priorThread && !priorThread.assignedAgentPrincipalId && mailbox.assignmentMode === "automatic"
    ? await pickAutomaticAssignee(env.DB)
    : null;
  const assignedAgentPrincipalId = priorThread?.assignedAgentPrincipalId ??
    newlyAssignedAgentPrincipalId ??
    (!priorThread && mailbox.assignmentMode === "automatic" ? await pickAutomaticAssignee(env.DB) : null);
  const senderName = cleanText(input.senderName ?? "", 160) || null;
  const attachments: Array<{ attachmentId: string; objectKey: string; fileName: string; contentType: string; byteSize: number; sha256: string }> = [];
  const uploadedKeys: string[] = [];

  try {
    for (const attachment of rawAttachments) {
      const bytes = attachment.content instanceof Uint8Array ? attachment.content : new Uint8Array(attachment.content);
      if (!bytes.byteLength || bytes.byteLength > MAX_ATTACHMENT_BYTES) throw new Error("email_attachment_size_invalid");
      const fileName = safeFileName(attachment.fileName || "email-attachment");
      const contentType = (attachment.contentType || "application/octet-stream").slice(0, 160);
      const digestInput = new ArrayBuffer(bytes.byteLength);
      new Uint8Array(digestInput).set(bytes);
      const digest = hex(new Uint8Array(await crypto.subtle.digest("SHA-256", digestInput)));
      const attachmentId = crypto.randomUUID();
      const objectKey = "email-attachments/" + mailbox.mailboxId + "/" + attachmentId;
      await env.SUPPORT_ATTACHMENTS!.put(objectKey, bytes, {
        httpMetadata: { contentType: "application/octet-stream", contentDisposition: 'attachment; filename="' + fileName.replace(/["\\]/g, "_") + '"' },
        customMetadata: { attachmentId, mailboxId: mailbox.mailboxId },
      });
      uploadedKeys.push(objectKey);
      attachments.push({ attachmentId, objectKey, fileName, contentType, byteSize: bytes.byteLength, sha256: digest });
    }

    const statements: D1PreparedStatement[] = [];
    if (priorThread && newlyAssignedAgentPrincipalId) {
      statements.push(env.DB.prepare(
        "UPDATE support_email_threads SET assigned_agent_principal_id=?,assigned_by_principal_id=NULL,updated_at=? WHERE thread_id=? AND assigned_agent_principal_id IS NULL",
      ).bind(newlyAssignedAgentPrincipalId, now.toISOString(), threadId));
      statements.push(env.DB.prepare(
        `INSERT INTO support_email_assignment_events
          (event_id,thread_id,actor_principal_id,previous_agent_principal_id,assigned_agent_principal_id,assignment_type,created_at)
         VALUES (?,?,?,NULL,?,'automatic',?)`,
      ).bind(crypto.randomUUID(), threadId, newlyAssignedAgentPrincipalId, newlyAssignedAgentPrincipalId, createdAt));
    }
    if (!priorThread) {
      statements.push(env.DB.prepare(
        `INSERT INTO support_email_threads
          (thread_id,mailbox_id,requester_email,requester_name,subject,normalized_subject,status,
           assigned_agent_principal_id,assigned_by_principal_id,message_count,last_message_at,
           last_message_preview,created_at,updated_at)
         VALUES (?,?,?,?,?,?,'open',?,NULL,0,?,'',?,?)`,
      ).bind(threadId, mailbox.mailboxId, senderEmail, senderName, subject, subjectKey,
        assignedAgentPrincipalId, createdAt, createdAt, createdAt));
      if (assignedAgentPrincipalId) {
        statements.push(env.DB.prepare(
          `INSERT INTO support_email_assignment_events
            (event_id,thread_id,actor_principal_id,previous_agent_principal_id,assigned_agent_principal_id,assignment_type,created_at)
           SELECT ?,?, ?,NULL,?,'automatic',?
            WHERE ?='automatic'`,
        ).bind(crypto.randomUUID(), threadId, assignedAgentPrincipalId, assignedAgentPrincipalId, createdAt, mailbox.assignmentMode));
      }
    }
    statements.push(env.DB.prepare(
      `INSERT INTO support_email_messages
        (message_id,thread_id,mailbox_id,direction,internet_message_id,in_reply_to,references_json,
         sender_email,sender_name,to_json,cc_json,subject,text_body,html_body,send_status,created_at)
       VALUES (?,?,?,'inbound',?,?,?,?,?,?,?,?,?,?,'received',?)`,
    ).bind(messageId, threadId, mailbox.mailboxId, internetMessageId, inReplyTo,
      JSON.stringify(references), senderEmail, senderName,
      JSON.stringify((input.to ?? [recipientEmail]).slice(0, 100)),
      JSON.stringify((input.cc ?? []).slice(0, 100)), subject, textBody, htmlBody, createdAt));
    for (const attachment of attachments) {
      statements.push(env.DB.prepare(
        `INSERT INTO support_email_attachments
          (attachment_id,message_id,object_key,file_name,content_type,byte_size,sha256_hex,scan_status,created_at)
         VALUES (?,?,?,?,?,?,?,'pending',?)`,
      ).bind(attachment.attachmentId, messageId, attachment.objectKey, attachment.fileName,
        attachment.contentType, attachment.byteSize, attachment.sha256, createdAt));
    }
    statements.push(env.DB.prepare(
      `UPDATE support_email_threads
          SET status='open',message_count=message_count+1,last_message_at=?,last_message_preview=?,updated_at=?
        WHERE thread_id=?`,
    ).bind(createdAt, preview(textBody || subject), now.toISOString(), threadId));

    const result = await env.DB.batch(statements);
    if (result.some(item => !item.success)) throw new Error("email_inbox_persist_failed");
  } catch (error) {
    if (env.SUPPORT_ATTACHMENTS && uploadedKeys.length) {
      await Promise.all(uploadedKeys.map(key => env.SUPPORT_ATTACHMENTS!.delete(key).catch(() => undefined)));
    }
    // A concurrent duplicate delivery may have won the unique Message-ID gate.
    if (internetMessageId) {
      const existing = await env.DB.prepare(
        "SELECT thread_id AS threadId FROM support_email_messages WHERE mailbox_id=? AND internet_message_id=? LIMIT 1",
      ).bind(mailbox.mailboxId, internetMessageId).first<{ threadId: string }>();
      if (existing) return { matched: true as const, duplicate: true, threadId: existing.threadId };
    }
    throw error;
  }

  return { matched: true as const, duplicate: false, threadId, messageId, attachments: attachments.length };
}

export async function listAgentEmailMailboxes(database: D1Database) {
  const rows = await database.prepare(
    "SELECT mailbox_id AS mailboxId,email_address AS emailAddress,display_name AS displayName,assignment_mode AS assignmentMode FROM support_email_mailboxes WHERE is_active=1 ORDER BY display_name COLLATE NOCASE",
  ).all<{ mailboxId: string; emailAddress: string; displayName: string; assignmentMode: string }>();
  if (!rows.success) throw new HttpError(503, "email_mailboxes_unavailable", "Email mailboxes could not be loaded.");
  return rows.results;
}

export async function createEmailMailbox(database: D1Database, input: {
  emailAddress?: unknown; displayName?: unknown; assignmentMode?: unknown; actorPrincipalId: string;
}, now = new Date()) {
  const emailAddress = typeof input.emailAddress === "string" ? normalizeEmailAddress(input.emailAddress) : "";
  const displayName = typeof input.displayName === "string"
    ? input.displayName.replace(/[\u0000-\u001f\u007f<>"]/g, " ").replace(/\s+/g, " ").trim()
    : "";
  const assignmentMode = input.assignmentMode === "manual" ? "manual" : input.assignmentMode === "automatic" || input.assignmentMode === undefined ? "automatic" : "";
  if (!EMAIL_RE.test(emailAddress) || emailAddress.length > 254) throw new HttpError(400, "email_mailbox_address_invalid", "Enter a valid email address for this shared mailbox.");
  if (!displayName || displayName.length > 120) throw new HttpError(400, "email_mailbox_name_invalid", "Mailbox name must contain 1 to 120 characters.");
  if (!assignmentMode) throw new HttpError(400, "email_mailbox_assignment_mode_invalid", "Choose automatic or manual assignment.");
  const mailboxId = crypto.randomUUID();
  const at = now.toISOString();
  const result = await database.prepare(
    "INSERT INTO support_email_mailboxes (mailbox_id,email_address,display_name,assignment_mode,is_active,created_by_principal_id,created_at,updated_at) VALUES (?,?,?,?,1,?,?,?)",
  ).bind(mailboxId, emailAddress, displayName, assignmentMode, input.actorPrincipalId, at, at).run();
  if (!result.success || result.meta.changes !== 1) throw new HttpError(409, "email_mailbox_create_failed", "The mailbox could not be created. Check whether this address is already configured.");
  return { mailboxId, emailAddress, displayName, assignmentMode, isActive: true };
}

export async function listAgentEmailThreads(database: D1Database, input: {
  principalId: string; elevated: boolean; mailboxId?: string; folder: string; search?: string; limit?: number;
}) {
  const limit = Math.max(1, Math.min(50, Math.floor(input.limit ?? 30)));
  const search = (input.search ?? "").trim().slice(0, 120);
  if (!["inbox", "assigned", "unassigned", "closed", "sent"].includes(input.folder)) {
    throw new HttpError(400, "email_folder_invalid", "Choose Inbox, Assigned, Unassigned, Closed or Sent.");
  }
  if (!input.elevated && input.folder === "unassigned") {
    throw new HttpError(403, "email_unassigned_forbidden", "Only supervisors and administrators can view the unassigned email queue.");
  }
  const rows = await database.prepare(
    `SELECT t.thread_id AS threadId,t.mailbox_id AS mailboxId,b.display_name AS mailboxName,
            b.email_address AS mailboxAddress,t.requester_email AS requesterEmail,
            t.requester_name AS requesterName,t.subject,t.status,
            t.assigned_agent_principal_id AS assignedAgentPrincipalId,agent.display_name AS assignedAgentName,
            t.message_count AS messageCount,t.last_message_at AS lastMessageAt,
            t.last_message_preview AS lastMessagePreview,
            CASE WHEN reads.last_read_at IS NULL OR reads.last_read_at < t.last_message_at THEN 1 ELSE 0 END AS unread
       FROM support_email_threads t
       JOIN support_email_mailboxes b ON b.mailbox_id=t.mailbox_id
       LEFT JOIN support_principals agent ON agent.principal_id=t.assigned_agent_principal_id
       LEFT JOIN support_email_thread_reads reads ON reads.thread_id=t.thread_id AND reads.principal_id=?
      WHERE (?='' OR t.mailbox_id=?)
        AND (?='' OR t.subject LIKE '%'||?||'%' OR t.requester_email LIKE '%'||?||'%' OR t.requester_name LIKE '%'||?||'%')
        AND (
          (?='closed' AND t.status='closed')
          OR (?='sent' AND t.status<>'archived')
          OR (? NOT IN ('closed','sent') AND t.status='open')
        )
        AND (
          ?=1 OR t.assigned_agent_principal_id=?
          OR (?='sent' AND EXISTS (
            SELECT 1 FROM support_email_messages own
             WHERE own.thread_id=t.thread_id AND own.sender_principal_id=? AND own.send_status='sent'
          ))
        )
        AND (
          (?='inbox' AND EXISTS (
            SELECT 1 FROM support_email_messages inbound
             WHERE inbound.thread_id=t.thread_id AND inbound.direction='inbound'
          ))
          OR (?='assigned' AND t.assigned_agent_principal_id IS NOT NULL)
          OR (?='unassigned' AND t.assigned_agent_principal_id IS NULL)
          OR (?='closed' AND t.status='closed')
          OR (?='sent' AND EXISTS (
            SELECT 1 FROM support_email_messages own
             WHERE own.thread_id=t.thread_id AND own.sender_principal_id=? AND own.send_status='sent'
          ))
        )
      ORDER BY unread DESC,t.last_message_at DESC,t.thread_id DESC
      LIMIT ?`,
  ).bind(
    input.principalId, input.mailboxId ?? "", input.mailboxId ?? "",
    search, search, search, search,
    input.folder, input.folder, input.folder,
    input.elevated ? 1 : 0, input.principalId, input.folder, input.principalId,
    input.folder, input.folder, input.folder, input.folder, input.folder, input.principalId,
    limit,
  ).all<{
    threadId: string; mailboxId: string; mailboxName: string; mailboxAddress: string;
    requesterEmail: string; requesterName: string | null; subject: string; status: string;
    assignedAgentPrincipalId: string | null; assignedAgentName: string | null; messageCount: number;
    lastMessageAt: string; lastMessagePreview: string; unread: number;
  }>();
  if (!rows.success) throw new HttpError(503, "email_threads_unavailable", "The email inbox could not be loaded.");
  return { items: rows.results.map(row => ({ ...row, unread: row.unread === 1 })) };
}

async function assertEmailThreadAccess(database: D1Database, threadId: string, principalId: string, elevated: boolean) {
  const thread = await database.prepare(
    `SELECT t.thread_id AS threadId,t.mailbox_id AS mailboxId,t.requester_email AS requesterEmail,
            t.requester_name AS requesterName,t.subject,t.status,
            t.assigned_agent_principal_id AS assignedAgentPrincipalId,
            EXISTS (SELECT 1 FROM support_email_messages own
              WHERE own.thread_id=t.thread_id AND own.sender_principal_id=? AND own.send_status='sent') AS sentByMe
       FROM support_email_threads t WHERE t.thread_id=? LIMIT 1`,
  ).bind(principalId,threadId).first<{
    threadId: string; mailboxId: string; requesterEmail: string; requesterName: string | null;
    subject: string; status: string; assignedAgentPrincipalId: string | null; sentByMe: number;
  }>();
  if (!thread) throw new HttpError(404, "email_thread_not_found", "The email conversation was not found.");
  if (!elevated && thread.assignedAgentPrincipalId !== principalId && thread.sentByMe !== 1) {
    throw new HttpError(403, "email_thread_forbidden", "This email conversation is not assigned to your account.");
  }
  return thread;
}

export async function getAgentEmailThread(database: D1Database, threadId: string, principalId: string, elevated: boolean) {
  const thread = await assertEmailThreadAccess(database, threadId, principalId, elevated);
  const messages = await database.prepare(
    `SELECT message_id AS messageId,direction,internet_message_id AS internetMessageId,
            sender_email AS senderEmail,sender_name AS senderName,sender_principal_id AS senderPrincipalId,
            to_json AS toJson,cc_json AS ccJson,
            subject,text_body AS textBody,send_status AS sendStatus,created_at AS createdAt
       FROM support_email_messages WHERE thread_id=? ORDER BY created_at ASC,message_id ASC`,
  ).bind(threadId).all<{
    messageId: string; direction: string; internetMessageId: string | null; senderEmail: string;
    senderName: string | null; senderPrincipalId: string | null; toJson: string; ccJson: string; subject: string;
    textBody: string; sendStatus: string; createdAt: string;
  }>();
  if (!messages.success) throw new HttpError(503, "email_messages_unavailable", "Email messages could not be loaded.");
  const messageIds = messages.results.map(item => item.messageId);
  const attachments: Record<string, Array<{ attachmentId: string; fileName: string; contentType: string; byteSize: number; scanStatus: string }>> = {};
  for (const messageId of messageIds) {
    const page = await database.prepare(
      "SELECT attachment_id AS attachmentId,file_name AS fileName,content_type AS contentType,byte_size AS byteSize,scan_status AS scanStatus FROM support_email_attachments WHERE message_id=? ORDER BY created_at",
    ).bind(messageId).all<{ attachmentId: string; fileName: string; contentType: string; byteSize: number; scanStatus: string }>();
    attachments[messageId] = page.success ? page.results : [];
  }
  return {
    thread,
    messages: messages.results.map(message => ({
      ...message,
      to: JSON.parse(message.toJson) as string[],
      cc: JSON.parse(message.ccJson) as string[],
      attachments: attachments[message.messageId] ?? [],
    })),
  };
}

export async function markAgentEmailThreadRead(database: D1Database, threadId: string, principalId: string, elevated: boolean, now = new Date()) {
  await assertEmailThreadAccess(database, threadId, principalId, elevated);
  const result = await database.prepare(
    `INSERT INTO support_email_thread_reads (thread_id,principal_id,last_read_at) VALUES (?,?,?)
     ON CONFLICT(thread_id,principal_id) DO UPDATE SET last_read_at=excluded.last_read_at`,
  ).bind(threadId, principalId, now.toISOString()).run();
  if (!result.success) throw new HttpError(503, "email_read_state_unavailable", "The email conversation could not be marked as read.");
  return { threadId, read: true };
}

export async function assignAgentEmailThread(database: D1Database, input: {
  threadId: string; actorPrincipalId: string; targetAgentPrincipalId: string | null; elevated: boolean;
}, now = new Date()) {
  const thread = await assertEmailThreadAccess(database, input.threadId, input.actorPrincipalId, input.elevated);
  if (!input.elevated && input.targetAgentPrincipalId !== input.actorPrincipalId) {
    throw new HttpError(403, "email_assignment_forbidden", "Agents may claim an unassigned email for themselves.");
  }
  if (input.targetAgentPrincipalId) {
    const target = await database.prepare(
      `SELECT p.principal_id AS principalId FROM support_principals p
        JOIN principal_roles r ON r.principal_id=p.principal_id AND r.revoked_at IS NULL
       WHERE p.principal_id=? AND p.status='active'
         AND r.role IN ('agent','supervisor','admin') LIMIT 1`,
    ).bind(input.targetAgentPrincipalId).first<{ principalId: string }>();
    if (!target) throw new HttpError(400, "email_assignment_target_invalid", "Choose an active support agent.");
  }
  const assignmentType = input.elevated ? (input.targetAgentPrincipalId ? "manual" : "unassign") : "claim";
  const at = now.toISOString();
  const updated = await database.batch([
    database.prepare(
      "UPDATE support_email_threads SET assigned_agent_principal_id=?,assigned_by_principal_id=?,updated_at=? WHERE thread_id=?",
    ).bind(input.targetAgentPrincipalId, input.actorPrincipalId, at, input.threadId),
    database.prepare(
      `INSERT INTO support_email_assignment_events
        (event_id,thread_id,actor_principal_id,previous_agent_principal_id,assigned_agent_principal_id,assignment_type,created_at)
       VALUES (?,?,?,?,?,?,?)`,
    ).bind(crypto.randomUUID(), input.threadId, input.actorPrincipalId, thread.assignedAgentPrincipalId,
      input.targetAgentPrincipalId, assignmentType, at),
  ]);
  if (updated.some(item => !item.success)) throw new HttpError(503, "email_assignment_failed", "The email conversation could not be assigned.");
  return { threadId: input.threadId, assignedAgentPrincipalId: input.targetAgentPrincipalId };
}

export async function readAgentEmailAttachment(env: Env, database: D1Database, threadId: string, attachmentId: string, principalId: string, elevated: boolean) {
  if (!env.SUPPORT_ATTACHMENTS) throw new HttpError(503, "email_attachment_storage_unavailable", "Email attachment storage is unavailable.");
  await assertEmailThreadAccess(database, threadId, principalId, elevated);
  const row = await database.prepare(
    `SELECT a.object_key AS objectKey,a.file_name AS fileName,a.byte_size AS byteSize,
            a.scan_status AS scanStatus,m.thread_id AS threadId
       FROM support_email_attachments a JOIN support_email_messages m ON m.message_id=a.message_id
      WHERE a.attachment_id=? AND m.thread_id=? LIMIT 1`,
  ).bind(attachmentId, threadId).first<{ objectKey: string; fileName: string; byteSize: number; scanStatus: string; threadId: string }>();
  if (!row || row.scanStatus !== "clean") throw new HttpError(423, "email_attachment_scan_pending", "This attachment is unavailable until its security scan completes.");
  const object = await env.SUPPORT_ATTACHMENTS.get(row.objectKey);
  if (!object) throw new HttpError(404, "email_attachment_not_found", "The email attachment could not be found.");
  const safeName = row.fileName.replace(/["\\\r\n]/g, "_");
  return new Response(object.body, { headers: {
    "Content-Type": "application/octet-stream",
    "Content-Disposition": 'attachment; filename="' + safeName + '"',
    "Content-Length": String(row.byteSize),
    "Cache-Control": "private, no-store",
    "X-Content-Type-Options": "nosniff",
  } });
}

/**
 * Uses the same private ClamAV scanner service as support-chat attachments.
 * Email attachments remain unavailable until a matching SHA-256 clean verdict
 * has been persisted.
 */
export async function scanPendingEmailAttachments(env: Env, limit = 10, now = new Date()) {
  if (!env.DB || !env.SUPPORT_ATTACHMENTS || !env.ATTACHMENT_SCANNER) {
    return { examined: 0, clean: 0, rejected: 0, failed: 0, scannerConfigured: false };
  }
  const rows = await env.DB.prepare(
    `SELECT attachment_id AS attachmentId,object_key AS objectKey,sha256_hex AS sha256,
            content_type AS contentType,byte_size AS byteSize,scan_attempts AS scanAttempts
       FROM support_email_attachments
      WHERE scan_status='pending'
        AND (scan_next_attempt_at IS NULL OR scan_next_attempt_at<=?)
        AND (scan_lease_expires_at IS NULL OR scan_lease_expires_at<=?)
      ORDER BY created_at ASC LIMIT ?`,
  ).bind(now.toISOString(), now.toISOString(), Math.max(1, Math.min(20, limit))).all<{
    attachmentId: string; objectKey: string; sha256: string; contentType: string; byteSize: number; scanAttempts: number;
  }>();
  if (!rows.success) throw new Error("email_attachment_scan_queue_unavailable");
  const result = { examined: 0, clean: 0, rejected: 0, failed: 0, scannerConfigured: true };
  for (const row of rows.results) {
    const leaseToken = crypto.randomUUID();
    const leaseExpiresAt = new Date(now.getTime() + 2 * 60 * 1000).toISOString();
    const claim = await env.DB.prepare(
      `UPDATE support_email_attachments
          SET scan_lease_token=?,scan_lease_expires_at=?
        WHERE attachment_id=? AND scan_status='pending'
          AND (scan_lease_token IS NULL OR scan_lease_expires_at<=?)`,
    ).bind(leaseToken, leaseExpiresAt, row.attachmentId, now.toISOString()).run();
    if (!claim.success || claim.meta.changes !== 1) continue;
    result.examined++;
    try {
      if (!Number.isInteger(row.byteSize) || row.byteSize < 1 || row.byteSize > MAX_ATTACHMENT_BYTES) throw new Error("email_attachment_size_invalid");
      const object = await env.SUPPORT_ATTACHMENTS.get(row.objectKey);
      if (!object) throw new Error("email_attachment_object_missing");
      const bytes = await object.arrayBuffer();
      if (bytes.byteLength !== row.byteSize) throw new Error("email_attachment_size_mismatch");
      const digest = hex(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)));
      if (digest !== row.sha256) throw new Error("email_attachment_digest_mismatch");
      const response = await env.ATTACHMENT_SCANNER.fetch("https://attachment-scanner.internal/v1/scan", {
        method: "POST",
        headers: {
          "Content-Type": row.contentType,
          "X-Attachment-Id": row.attachmentId,
          "X-Content-SHA256": row.sha256,
          "X-Content-Length": String(row.byteSize),
        },
        body: bytes,
        signal: AbortSignal.timeout(65_000),
      });
      if (!response.ok) throw new Error("email_attachment_scanner_unavailable");
      const verdict = await response.json() as { verdict?: unknown; sha256?: unknown };
      if ((verdict.verdict !== "clean" && verdict.verdict !== "rejected") || verdict.sha256 !== row.sha256) {
        throw new Error("email_attachment_scanner_invalid_verdict");
      }
      const updated = await env.DB.prepare(
        `UPDATE support_email_attachments
            SET scan_status=?,scan_attempts=scan_attempts+1,scan_next_attempt_at=NULL,scan_last_error=NULL
          WHERE attachment_id=? AND scan_status='pending' AND scan_lease_token=?`,
      ).bind(verdict.verdict, row.attachmentId, leaseToken).run();
      if (updated.success && updated.meta.changes === 1) {
        if (verdict.verdict === "clean") result.clean++;
        else result.rejected++;
      } else result.failed++;
    } catch (error) {
      result.failed++;
      const attempt = row.scanAttempts + 1;
      const delayMs = Math.min(30 * 60 * 1000, 30_000 * (2 ** Math.min(6, attempt - 1)));
      const retryAt = new Date(now.getTime() + delayMs).toISOString();
      const rawError = error instanceof Error ? error.message : "";
      const errorCode = /^[a-z0-9_]{1,80}$/i.test(rawError) ? rawError : "email_attachment_scan_failed";
      await env.DB.prepare(
        `UPDATE support_email_attachments SET scan_attempts=scan_attempts+1,
          scan_next_attempt_at=?,scan_last_error=?,scan_lease_token=NULL,scan_lease_expires_at=NULL
          WHERE attachment_id=? AND scan_status='pending' AND scan_lease_token=?`,
      ).bind(retryAt, errorCode, row.attachmentId, leaseToken).run().catch(() => undefined);
    } finally {
      await env.DB.prepare(
        "UPDATE support_email_attachments SET scan_lease_token=NULL,scan_lease_expires_at=NULL WHERE attachment_id=? AND scan_lease_token=?",
      ).bind(row.attachmentId, leaseToken).run().catch(() => undefined);
    }
  }
  return result;
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, character => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[character] ?? character);
}

function smtp2goBaseUrl(env: Env): string {
  const raw = (env.SMTP2GO_API_BASE_URL ?? "https://api.smtp2go.com/v3").replace(/\/+$/, "");
  let parsed: URL;
  try { parsed = new URL(raw); } catch { throw new HttpError(503, "smtp2go_endpoint_invalid", "SMTP2GO endpoint configuration is invalid."); }
  const allowedHosts = new Set(["api.smtp2go.com", "us-api.smtp2go.com", "eu-api.smtp2go.com", "eu2-api.smtp2go.com", "au-api.smtp2go.com"]);
  if (parsed.protocol !== "https:" || !allowedHosts.has(parsed.hostname) || parsed.username || parsed.password || parsed.pathname !== "/v3") {
    throw new HttpError(503, "smtp2go_endpoint_invalid", "SMTP2GO endpoint must use an official HTTPS v3 API host.");
  }
  return parsed.origin + "/v3";
}

export async function sendAgentEmailReply(env: Env, database: D1Database, input: {
  threadId: string;
  principalId: string;
  elevated: boolean;
  content?: unknown;
  clientMessageId?: unknown;
}, fetcher: typeof fetch = fetch, now = new Date()) {
  if (!env.SMTP2GO_API_KEY) throw new HttpError(503, "smtp2go_not_configured", "Outbound customer email is not configured. Ask an administrator to connect SMTP2GO.");
  const content = typeof input.content === "string" ? cleanText(input.content.trim(), 12_000) : "";
  const clientMessageId = typeof input.clientMessageId === "string" ? input.clientMessageId.trim() : "";
  if (!content) throw new HttpError(400, "email_reply_empty", "Write a message before sending.");
  if (!/^[A-Za-z0-9._:-]{8,128}$/.test(clientMessageId)) {
    throw new HttpError(400, "email_reply_idempotency_required", "A unique client message ID is required.");
  }
  const thread = await assertEmailThreadAccess(database, input.threadId, input.principalId, input.elevated);
  if (thread.status !== "open") throw new HttpError(409, "email_thread_closed", "Reopen this email conversation before replying.");
  const mailbox = await database.prepare(
    "SELECT email_address AS emailAddress,display_name AS displayName FROM support_email_mailboxes WHERE mailbox_id=? AND is_active=1 LIMIT 1",
  ).bind(thread.mailboxId).first<{ emailAddress: string; displayName: string }>();
  if (!mailbox) throw new HttpError(409, "email_mailbox_inactive", "This shared mailbox is no longer active.");

  const existing = await database.prepare(
    "SELECT message_id AS messageId,send_status AS sendStatus,provider_message_id AS providerMessageId FROM support_email_messages WHERE mailbox_id=? AND client_message_id=? LIMIT 1",
  ).bind(thread.mailboxId, clientMessageId).first<{ messageId: string; sendStatus: string; providerMessageId: string | null }>();
  if (existing) {
    if (existing.sendStatus === "sent") return { messageId: existing.messageId, status: "sent", providerMessageId: existing.providerMessageId, duplicate: true };
    throw new HttpError(409, "email_reply_attempt_exists", "This reply attempt already exists. Check its delivery status before creating another reply.");
  }

  const previous = await database.prepare(
    "SELECT internet_message_id AS internetMessageId,references_json AS referencesJson FROM support_email_messages WHERE thread_id=? ORDER BY created_at DESC,message_id DESC LIMIT 1",
  ).bind(input.threadId).first<{ internetMessageId: string | null; referencesJson: string }>();
  const previousReferences = previous?.referencesJson ? JSON.parse(previous.referencesJson) as string[] : [];
  const refs = uniqueReferences([...(previousReferences ?? []), ...(previous?.internetMessageId ? [previous.internetMessageId] : [])]);
  const domain = mailbox.emailAddress.split("@")[1];
  const messageId = crypto.randomUUID();
  const internetMessageId = "<" + messageId + "@" + domain + ">";
  const at = now.toISOString();
  const subject = /^re\s*:/i.test(thread.subject) ? thread.subject : "Re: " + thread.subject;
  const htmlBody = "<div style=\"font-family:Arial,sans-serif;white-space:normal;line-height:1.55\">" +
    escapeHtml(content).replace(/\n/g, "<br>") + "</div>";
  const inserted = await database.batch([
    database.prepare(
      `INSERT INTO support_email_messages
        (message_id,thread_id,mailbox_id,direction,internet_message_id,client_message_id,in_reply_to,
         references_json,sender_email,sender_name,sender_principal_id,to_json,cc_json,subject,text_body,html_body,send_status,created_at)
       VALUES (?,?,?,'outbound',?,?,?,?,?,?,?,?,?,?,?,?,'queued',?)`,
    ).bind(messageId, input.threadId, thread.mailboxId, internetMessageId, clientMessageId,
      previous?.internetMessageId ?? null, JSON.stringify(refs), mailbox.emailAddress, mailbox.displayName,
      input.principalId, JSON.stringify([thread.requesterEmail]), "[]", subject, content, htmlBody, at),
    database.prepare(
      "UPDATE support_email_threads SET message_count=message_count+1,last_message_at=?,last_message_preview=?,updated_at=? WHERE thread_id=?",
    ).bind(at, preview(content), at, input.threadId),
  ]);
  if (inserted.some(result => !result.success)) throw new HttpError(503, "email_reply_persist_failed", "The reply could not be saved before sending.");

  const customHeaders: Array<{ header: string; value: string }> = [
    { header: "Message-ID", value: internetMessageId },
    { header: "X-HelpCenter-Thread-ID", value: input.threadId },
  ];
  if (previous?.internetMessageId) customHeaders.push({ header: "In-Reply-To", value: previous.internetMessageId });
  if (refs.length) customHeaders.push({ header: "References", value: refs.join(" ") });

  let providerMessageId: string | null = null;
  try {
    const response = await fetcher(smtp2goBaseUrl(env) + "/email/send", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
        "X-Smtp2go-Api-Key": env.SMTP2GO_API_KEY,
      },
      body: JSON.stringify({
        sender: mailbox.displayName + " <" + mailbox.emailAddress + ">",
        to: [thread.requesterEmail],
        subject,
        text_body: content,
        html_body: htmlBody,
        custom_headers: customHeaders,
        fastaccept: true,
      }),
      signal: AbortSignal.timeout(20_000),
    });
    const payload = await response.json().catch(() => ({})) as {
      request_id?: string;
      data?: { succeeded?: number; failed?: number; failures?: unknown[]; email_id?: string; error?: string };
      error?: string;
    };
    const succeeded = Number(payload.data?.succeeded ?? 0);
    const failed = Number(payload.data?.failed ?? (payload.data?.failures?.length ?? 0));
    if (!response.ok || succeeded < 1 || failed > 0) {
      const reason = payload.data?.error || payload.error || "SMTP2GO did not accept the reply.";
      throw new Error(reason.slice(0, 300));
    }
    providerMessageId = payload.data?.email_id ?? payload.request_id ?? null;
    const saved = await database.prepare(
      "UPDATE support_email_messages SET send_status='sent',provider_message_id=? WHERE message_id=? AND send_status='queued'",
    ).bind(providerMessageId, messageId).run();
    if (!saved.success || saved.meta.changes !== 1) throw new Error("email_reply_delivery_state_persist_failed");
    return { messageId, internetMessageId, status: "sent", providerMessageId, duplicate: false };
  } catch (error) {
    const message = error instanceof Error ? error.message : "smtp2go_delivery_failed";
    await database.prepare(
      "UPDATE support_email_messages SET send_status='failed' WHERE message_id=? AND send_status='queued'",
    ).bind(messageId).run().catch(() => undefined);
    throw new HttpError(502, "email_reply_delivery_failed",
      "The reply was saved but SMTP2GO could not confirm delivery. Check the conversation before retrying to avoid duplicates.");
  }
}


function normalizeOutboundRecipients(value: unknown, field: string, required: boolean): string[] {
  if (!Array.isArray(value)) throw new HttpError(400, "email_recipients_invalid", `Enter ${field} addresses as a list.`);
  if (value.length > 50) throw new HttpError(400, "email_recipients_exceeded", "A message can have at most 50 recipients across To and Cc.");
  const recipients: string[] = [];
  const seen = new Set<string>();
  for (const item of value) {
    if (typeof item !== "string") throw new HttpError(400, "email_recipient_invalid", "Every recipient must be a valid email address.");
    const address = normalizeEmailAddress(item);
    if (!EMAIL_RE.test(address) || address.length > 254) {
      throw new HttpError(400, "email_recipient_invalid", "Check the " + field + " address: " + address.slice(0, 80));
    }
    if (seen.has(address)) throw new HttpError(400, "email_recipient_duplicate", "A recipient address cannot appear more than once.");
    seen.add(address);
    recipients.push(address);
  }
  if (required && recipients.length === 0) throw new HttpError(400, "email_to_required", "Add at least one To recipient.");
  return recipients;
}

export async function sendAgentNewEmail(env: Env, database: D1Database, input: {
  mailboxId?: unknown; principalId: string; to?: unknown; cc?: unknown; subject?: unknown;
  content?: unknown; clientMessageId?: unknown;
}, fetcher: typeof fetch = fetch, now = new Date()) {
  if (!env.SMTP2GO_API_KEY) {
    throw new HttpError(503, "smtp2go_not_configured", "Outbound customer email is not configured. Ask an administrator to connect SMTP2GO.");
  }
  const mailboxId = typeof input.mailboxId === "string" ? input.mailboxId.trim() : "";
  if (!mailboxId || mailboxId.length > 128) throw new HttpError(400, "email_mailbox_required", "Choose a shared mailbox to send from.");
  const to = normalizeOutboundRecipients(input.to,"To",true);
  const cc = normalizeOutboundRecipients(input.cc ?? [],"Cc",false);
  if (to.some(address=>cc.includes(address))) {
    throw new HttpError(400,"email_recipient_duplicate","An address cannot appear in both To and Cc.");
  }
  const rawSubject = typeof input.subject === "string" ? cleanText(input.subject.trim(),500).replace(/[\r\n]+/g," ").trim() : "";
  if (!rawSubject) throw new HttpError(400,"email_subject_required","Enter an email subject.");
  if (rawSubject.length > 500) throw new HttpError(400,"email_subject_invalid","The subject must be 500 characters or fewer.");
  const content = typeof input.content === "string" ? cleanText(input.content.trim(),12_000) : "";
  if (!content) throw new HttpError(400,"email_compose_empty","Write a message before sending.");
  const clientMessageId = typeof input.clientMessageId === "string" ? input.clientMessageId.trim() : "";
  if (!/^[A-Za-z0-9._:-]{8,128}$/.test(clientMessageId)) {
    throw new HttpError(400,"email_compose_idempotency_required","A unique compose message ID is required.");
  }
  const mailbox = await database.prepare(
    "SELECT email_address AS emailAddress,display_name AS displayName FROM support_email_mailboxes WHERE mailbox_id=? AND is_active=1 LIMIT 1",
  ).bind(mailboxId).first<{emailAddress:string;displayName:string}>();
  if (!mailbox) throw new HttpError(409,"email_mailbox_inactive","This shared mailbox is no longer active.");
  const existing = await database.prepare(
    "SELECT message_id AS messageId,thread_id AS threadId,send_status AS sendStatus,provider_message_id AS providerMessageId FROM support_email_messages WHERE mailbox_id=? AND client_message_id=? LIMIT 1",
  ).bind(mailboxId,clientMessageId).first<{messageId:string;threadId:string;sendStatus:string;providerMessageId:string|null}>();
  if (existing) {
    if (existing.sendStatus === "sent") return {threadId:existing.threadId,messageId:existing.messageId,status:"sent",providerMessageId:existing.providerMessageId,duplicate:true};
    throw new HttpError(409,"email_compose_attempt_exists","This send attempt is already recorded. Check Sent or Assigned before creating another email.");
  }
  const threadId = crypto.randomUUID();
  const messageId = crypto.randomUUID();
  const internetMessageId = "<"+messageId+"@"+mailbox.emailAddress.split("@")[1]+">";
  const at = now.toISOString();
  const htmlBody = "<div style=\"font-family:Arial,sans-serif;white-space:normal;line-height:1.55\">"+
    escapeHtml(content).replace(/\n/g,"<br>")+"</div>";
  try {
    const inserted = await database.batch([
      database.prepare(
        `INSERT INTO support_email_threads
          (thread_id,mailbox_id,requester_email,requester_name,subject,normalized_subject,status,
           assigned_agent_principal_id,assigned_by_principal_id,message_count,last_message_at,
           last_message_preview,created_at,updated_at)
         VALUES (?,?,?,NULL,?,?,'open',?,?,1,?,?,?,?)`,
      ).bind(threadId,mailboxId,to[0],rawSubject,normalizedSubject(rawSubject),input.principalId,input.principalId,
        at,preview(content),at,at),
      database.prepare(
        `INSERT INTO support_email_assignment_events
          (event_id,thread_id,actor_principal_id,previous_agent_principal_id,assigned_agent_principal_id,assignment_type,created_at)
         VALUES (?,?,?,NULL,?,'claim',?)`,
      ).bind(crypto.randomUUID(),threadId,input.principalId,input.principalId,at),
      database.prepare(
        `INSERT INTO support_email_messages
          (message_id,thread_id,mailbox_id,direction,internet_message_id,client_message_id,in_reply_to,
           references_json,sender_email,sender_name,sender_principal_id,to_json,cc_json,subject,text_body,
           html_body,send_status,created_at)
         VALUES (?,?,?,'outbound',?,?,NULL,'[]',?,?,?,?,?,?,?,?,'queued',?)`,
      ).bind(messageId,threadId,mailboxId,internetMessageId,clientMessageId,mailbox.emailAddress,
        mailbox.displayName,input.principalId,JSON.stringify(to),JSON.stringify(cc),rawSubject,content,htmlBody,at),
      database.prepare(
        "INSERT INTO support_email_thread_reads (thread_id,principal_id,last_read_at) VALUES (?,?,?)",
      ).bind(threadId,input.principalId,at),
    ]);
    if (inserted.some(result=>!result.success)) throw new Error("email_compose_persist_failed");
  } catch(error) {
    const raced = await database.prepare(
      "SELECT message_id AS messageId,thread_id AS threadId,send_status AS sendStatus,provider_message_id AS providerMessageId FROM support_email_messages WHERE mailbox_id=? AND client_message_id=? LIMIT 1",
    ).bind(mailboxId,clientMessageId).first<{messageId:string;threadId:string;sendStatus:string;providerMessageId:string|null}>();
    if (raced?.sendStatus === "sent") return {threadId:raced.threadId,messageId:raced.messageId,status:"sent",providerMessageId:raced.providerMessageId,duplicate:true};
    if (raced) throw new HttpError(409,"email_compose_attempt_exists","This send attempt is already recorded. Check Sent or Assigned before creating another email.");
    throw new HttpError(503,"email_compose_persist_failed","The new email could not be saved before sending.");
  }
  const customHeaders = [
    {header:"Message-ID",value:internetMessageId},
    {header:"X-HelpCenter-Thread-ID",value:threadId},
  ];
  let providerMessageId:string|null = null;
  try {
    const response = await fetcher(smtp2goBaseUrl(env)+"/email/send",{
      method:"POST",
      headers:{"Content-Type":"application/json",Accept:"application/json","X-Smtp2go-Api-Key":env.SMTP2GO_API_KEY},
      body:JSON.stringify({
        sender:mailbox.displayName+" <"+mailbox.emailAddress+">",to,...(cc.length?{cc}:{}),
        subject:rawSubject,text_body:content,html_body:htmlBody,custom_headers:customHeaders,fastaccept:true,
      }),
      signal:AbortSignal.timeout(20_000),
    });
    const payload = await response.json().catch(()=>({})) as {
      request_id?:string;data?:{succeeded?:number;failed?:number;failures?:unknown[];email_id?:string;error?:string};error?:string;
    };
    const succeeded=Number(payload.data?.succeeded??0);
    const failed=Number(payload.data?.failed??(payload.data?.failures?.length??0));
    if (!response.ok || succeeded<1 || failed>0) {
      throw new Error((payload.data?.error||payload.error||"SMTP2GO did not accept the new email.").slice(0,300));
    }
    providerMessageId=payload.data?.email_id??payload.request_id??null;
    const saved=await database.prepare(
      "UPDATE support_email_messages SET send_status='sent',provider_message_id=? WHERE message_id=? AND send_status='queued'",
    ).bind(providerMessageId,messageId).run();
    if (!saved.success || saved.meta.changes!==1) throw new Error("email_compose_delivery_state_persist_failed");
    return {threadId,messageId,internetMessageId,status:"sent",providerMessageId,duplicate:false};
  } catch(error) {
    await database.prepare(
      "UPDATE support_email_messages SET send_status='failed' WHERE message_id=? AND send_status='queued'",
    ).bind(messageId).run().catch(()=>undefined);
    throw new HttpError(502,"email_compose_delivery_failed",
      "The email was saved but SMTP2GO could not confirm it was sent. Check Assigned before creating another email.");
  }
}
