import type { Env } from "../env";
import { HttpError } from "../http/errors";

const ATTACHMENT_ID = /^[A-Za-z0-9._:-]{1,128}$/;

export interface GuestStagedAttachment {
  attachmentId: string;
  fileName: string;
  contentType: string;
  byteSize: number;
  scanStatus: string;
}

export function parseGuestAttachmentIds(value: unknown): string[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value) || value.length > 5 ||
      value.some(id => typeof id !== "string" || !ATTACHMENT_ID.test(id)) ||
      new Set(value).size !== value.length) {
    throw new HttpError(400,"invalid_attachment_ids","Choose up to five valid attachments.");
  }
  return value as string[];
}

function inClause(ids: string[]): string {
  return ids.map(() => "?").join(",");
}

export async function listGuestStagedAttachments(
  database: D1Database,
  conversationId: string,
  uploaderPrincipalId: string | null,
  now = new Date(),
): Promise<GuestStagedAttachment[]> {
  const rows = await database.prepare(
    "SELECT attachment_id AS attachmentId,original_filename AS fileName,content_type AS contentType," +
    "byte_size AS byteSize,scan_status AS scanStatus FROM support_attachments " +
    "WHERE conversation_id=? AND uploaded_by_principal_id IS ? AND status='staged' AND expires_at>? " +
    "ORDER BY created_at ASC,attachment_id ASC LIMIT 5",
  ).bind(conversationId,uploaderPrincipalId,now.toISOString()).all<GuestStagedAttachment>();
  if (!rows.success) throw new HttpError(503,"guest_attachment_list_unavailable","Staged attachments could not be loaded.");
  return rows.results;
}

export async function deleteGuestStagedAttachment(
  env: Env,
  database: D1Database,
  input: { conversationId: string; uploaderPrincipalId: string | null; attachmentId: string },
  now = new Date(),
): Promise<{ deleted: boolean }> {
  if (!ATTACHMENT_ID.test(input.attachmentId)) {
    throw new HttpError(400,"invalid_attachment_reference","The attachment reference is invalid.");
  }
  if (!env.SUPPORT_ATTACHMENTS) {
    throw new HttpError(503,"attachment_storage_unavailable","Attachment storage is not configured.");
  }
  const row = await database.prepare(
    "SELECT object_key AS objectKey FROM support_attachments " +
    "WHERE attachment_id=? AND conversation_id=? AND uploaded_by_principal_id IS ? " +
    "AND status='staged' AND expires_at>?",
  ).bind(input.attachmentId,input.conversationId,input.uploaderPrincipalId,now.toISOString())
    .first<{objectKey:string}>();
  if (!row) throw new HttpError(404,"staged_attachment_not_found","The staged attachment was not found.");
  const claimed = await database.prepare(
    "UPDATE support_attachments SET status='orphaned' WHERE attachment_id=? AND conversation_id=? " +
    "AND uploaded_by_principal_id IS ? AND status='staged' AND expires_at>?",
  ).bind(input.attachmentId,input.conversationId,input.uploaderPrincipalId,now.toISOString()).run();
  if (!claimed.success || claimed.meta.changes !== 1) {
    throw new HttpError(409,"staged_attachment_changed","The attachment changed before it could be removed.");
  }
  try {
    await env.SUPPORT_ATTACHMENTS.delete(row.objectKey);
    const removed = await database.prepare(
      "UPDATE support_attachments SET status='deleted',deleted_at=? WHERE attachment_id=? AND status='orphaned'",
    ).bind(now.toISOString(),input.attachmentId).run();
    if (!removed.success || removed.meta.changes !== 1) throw new Error("attachment_delete_finalize_failed");
  } catch {
    throw new HttpError(503,"attachment_delete_failed","The staged attachment could not be removed. Please retry.");
  }
  return {deleted:true};
}

/** Validate before writing the message. Already-linked rows are accepted only when they belong to this exact retry. */
export async function validateGuestMessageAttachments(
  database: D1Database,
  input: {
    attachmentIds: string[];
    conversationId: string;
    uploaderPrincipalId: string;
    clientMessageId: string;
  },
  now = new Date(),
): Promise<void> {
  if (!input.attachmentIds.length) return;
  const existing = await database.prepare(
    "SELECT message_id AS messageId FROM support_messages WHERE conversation_id=? AND client_message_id=? LIMIT 1",
  ).bind(input.conversationId,input.clientMessageId).first<{messageId:string}>();
  const rows = await database.prepare(
    "SELECT attachment_id FROM support_attachments WHERE attachment_id IN ("+inClause(input.attachmentIds)+") " +
    "AND conversation_id=? AND uploaded_by_principal_id=? AND (" +
    "(status='staged' AND expires_at>?) OR (status='attached' AND message_id=?))",
  ).bind(...input.attachmentIds,input.conversationId,input.uploaderPrincipalId,now.toISOString(),existing?.messageId??"")
    .all<{attachment_id:string}>();
  if (!rows.success || rows.results.length !== input.attachmentIds.length) {
    throw new HttpError(409,"attachment_not_available","One or more attachments are expired, already used, or do not belong to this support conversation.");
  }
}

export async function linkGuestMessageAttachments(
  database: D1Database,
  input: {
    attachmentIds: string[];
    conversationId: string;
    uploaderPrincipalId: string;
    messageId: string;
    ticketId: string | null;
  },
  now = new Date(),
): Promise<void> {
  if (!input.attachmentIds.length) return;
  const placeholders = inClause(input.attachmentIds);
  const update = await database.prepare(
    "UPDATE support_attachments SET message_id=?,ticket_id=?,status='attached',attached_at=?,expires_at=NULL " +
    "WHERE attachment_id IN ("+placeholders+") AND conversation_id=? AND uploaded_by_principal_id=? " +
    "AND status='staged' AND expires_at>?",
  ).bind(input.messageId,input.ticketId,now.toISOString(),...input.attachmentIds,
    input.conversationId,input.uploaderPrincipalId,now.toISOString()).run();
  if (!update.success) throw new HttpError(503,"attachment_link_failed","The message was saved, but its attachments could not be linked. Retry the same message.");
  const confirmed = await database.prepare(
    "SELECT attachment_id FROM support_attachments WHERE attachment_id IN ("+placeholders+") " +
    "AND conversation_id=? AND uploaded_by_principal_id=? AND status='attached' AND message_id=? AND ticket_id IS ?",
  ).bind(...input.attachmentIds,input.conversationId,input.uploaderPrincipalId,input.messageId,input.ticketId)
    .all<{attachment_id:string}>();
  if (!confirmed.success || confirmed.results.length !== input.attachmentIds.length) {
    throw new HttpError(503,"attachment_link_failed","The message was saved, but its attachments could not be confirmed. Retry the same message.");
  }
}

export async function validateGuestAiAttachmentTransfer(
  database: D1Database,
  input: {
    attachmentIds: string[];
    sourceConversationId: string;
    targetConversationId: string;
    uploaderPrincipalId: string;
    firstMessageClientId: string;
  },
  now = new Date(),
): Promise<void> {
  if (!input.attachmentIds.length) return;
  const existing = await database.prepare(
    "SELECT message_id AS messageId FROM support_messages WHERE conversation_id=? AND client_message_id=? LIMIT 1",
  ).bind(input.targetConversationId,input.firstMessageClientId).first<{messageId:string}>();
  const rows = await database.prepare(
    "SELECT attachment_id FROM support_attachments WHERE attachment_id IN ("+inClause(input.attachmentIds)+") AND (" +
    "(conversation_id=? AND uploaded_by_principal_id IS NULL AND status='staged' AND expires_at>?) OR " +
    "(conversation_id=? AND uploaded_by_principal_id=? AND status='attached' AND message_id=?))",
  ).bind(...input.attachmentIds,input.sourceConversationId,now.toISOString(),
    input.targetConversationId,input.uploaderPrincipalId,existing?.messageId??"")
    .all<{attachment_id:string}>();
  if (!rows.success || rows.results.length !== input.attachmentIds.length) {
    throw new HttpError(409,"attachment_not_available","One or more staged files no longer belong to this AI conversation.");
  }
}

export async function transferGuestAiAttachments(
  database: D1Database,
  input: {
    attachmentIds: string[];
    sourceConversationId: string;
    targetConversationId: string;
    uploaderPrincipalId: string;
    messageId: string;
  },
  now = new Date(),
): Promise<void> {
  if (!input.attachmentIds.length) return;
  const placeholders = inClause(input.attachmentIds);
  const update = await database.prepare(
    "UPDATE support_attachments SET conversation_id=?,uploaded_by_principal_id=?,message_id=?,ticket_id=NULL," +
    "status='attached',attached_at=?,expires_at=NULL WHERE attachment_id IN ("+placeholders+") " +
    "AND conversation_id=? AND uploaded_by_principal_id IS NULL AND status='staged' AND expires_at>?",
  ).bind(input.targetConversationId,input.uploaderPrincipalId,input.messageId,now.toISOString(),
    ...input.attachmentIds,input.sourceConversationId,now.toISOString()).run();
  if (!update.success) throw new HttpError(503,"attachment_transfer_failed","The handoff was saved, but the staged attachments could not be transferred.");
  const confirmed = await database.prepare(
    "SELECT attachment_id FROM support_attachments WHERE attachment_id IN ("+placeholders+") " +
    "AND conversation_id=? AND uploaded_by_principal_id=? AND status='attached' AND message_id=?",
  ).bind(...input.attachmentIds,input.targetConversationId,input.uploaderPrincipalId,input.messageId)
    .all<{attachment_id:string}>();
  if (!confirmed.success || confirmed.results.length !== input.attachmentIds.length) {
    throw new HttpError(503,"attachment_transfer_failed","The handoff was saved, but its attachments could not be confirmed. Retry the same support request.");
  }
}
