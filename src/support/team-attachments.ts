import type { Env } from "../env";
import { HttpError } from "../http/errors";

export const TEAM_ATTACHMENT_MAX_BYTES = 10 * 1024 * 1024;
const MAX_SCAN_BATCH = 20;
const MAX_ATTACHMENTS_PER_MESSAGE = 5;
const SCAN_LEASE_MS = 2 * 60 * 1000;

const TYPES: Record<string, { mime: string; extension: string; signature: (bytes: Uint8Array) => boolean }> = {
  "image/jpeg": { mime: "image/jpeg", extension: "jpg", signature: bytes => bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff },
  "image/png": { mime: "image/png", extension: "png", signature: bytes => bytes.length >= 8 && [137,80,78,71,13,10,26,10].every((value,index) => bytes[index] === value) },
  "image/gif": { mime: "image/gif", extension: "gif", signature: bytes => bytes.length >= 6 && new TextDecoder().decode(bytes.slice(0,6)).startsWith("GIF8") },
  "image/webp": { mime: "image/webp", extension: "webp", signature: bytes => bytes.length >= 12 && new TextDecoder().decode(bytes.slice(0,4)) === "RIFF" && new TextDecoder().decode(bytes.slice(8,12)) === "WEBP" },
  "application/pdf": { mime: "application/pdf", extension: "pdf", signature: bytes => bytes.length >= 5 && new TextDecoder().decode(bytes.slice(0,5)) === "%PDF-" },
  "text/plain": { mime: "text/plain", extension: "txt", signature: bytes => {
    try { new TextDecoder("utf-8", { fatal: true }).decode(bytes); return !bytes.includes(0); } catch { return false; }
  } },
};

interface TeamAttachmentRow {
  attachmentId: string;
  fileName: string;
  contentType: string;
  byteSize: number;
  scanStatus: "pending" | "clean" | "rejected" | "error";
  status: "staged" | "attached" | "deleted" | "orphaned";
  messageId: string | null;
  createdAt: string;
}

function safeFileName(value: string, mime: string): string {
  const type = TYPES[mime];
  const base = value.normalize("NFKC").replace(/[\/\\]/g,"_")
    .replace(/[\u0000-\u001f\u007f]/g,"")
    .replace(/[^A-Za-z0-9._ -]/g,"_").trim().slice(0,100);
  const stem = base.replace(/\.[^.]*$/,"").trim() || "attachment";
  return stem + "." + type.extension;
}

function hex(bytes: Uint8Array): string {
  return [...bytes].map(value => value.toString(16).padStart(2,"0")).join("");
}

async function assertTeamMembership(database: D1Database, conversationId: string, principalId: string): Promise<void> {
  const row = await database.prepare(
    `SELECT 1 AS active
       FROM support_team_conversations c
       JOIN support_team_members m ON m.conversation_id=c.conversation_id
      WHERE c.conversation_id=? AND c.status='active'
        AND m.principal_id=? AND m.left_at IS NULL
        AND EXISTS (SELECT 1 FROM support_principals p
          WHERE p.principal_id=m.principal_id AND p.status='active'
            AND p.principal_type IN ('agent','admin'))
      LIMIT 1`,
  ).bind(conversationId,principalId).first<{active:number}>();
  if (!row) throw new HttpError(404,"team_conversation_not_found","The Team conversation was not found.");
}

export interface UploadedTeamAttachment {
  attachmentId: string;
  fileName: string;
  contentType: string;
  byteSize: number;
  scanStatus: "pending";
  status: "staged";
}

export async function uploadTeamAttachment(env: Env, input: {
  database: D1Database;
  conversationId: string;
  principalId: string;
  file: File;
}, now = new Date()): Promise<UploadedTeamAttachment> {
  if (!env.SUPPORT_ATTACHMENTS) throw new HttpError(503,"attachment_storage_unavailable","Team attachment storage is not configured.");
  await assertTeamMembership(input.database,input.conversationId,input.principalId);
  const file = input.file;
  if (!file || file.size < 1 || file.size > TEAM_ATTACHMENT_MAX_BYTES) {
    throw new HttpError(413,"team_attachment_size_invalid","Team files must be between 1 byte and 10 MB.");
  }
  const type = TYPES[file.type];
  if (!type) throw new HttpError(415,"team_attachment_type_unsupported","Upload a PDF, JPG, PNG, GIF, WebP or TXT file.");
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (!type.signature(bytes)) throw new HttpError(415,"team_attachment_content_mismatch","The file content does not match its declared type.");
  const attachmentId = crypto.randomUUID();
  const objectKey = "team-attachments/" + input.conversationId + "/" + attachmentId;
  const fileName = safeFileName(file.name,type.mime);
  const createdAt = now.toISOString();
  const expiresAt = new Date(now.getTime() + 24 * 60 * 60 * 1000).toISOString();
  const digest = hex(new Uint8Array(await crypto.subtle.digest("SHA-256",bytes)));
  const inserted = await input.database.prepare(
    `INSERT INTO support_team_attachments
      (attachment_id,conversation_id,uploaded_by_principal_id,object_key,file_name,content_type,
       byte_size,sha256_hex,scan_status,scan_attempts,status,expires_at,created_at)
     VALUES (?,?,?,?,?,?,?,?,'pending',0,'staged',?,?)`,
  ).bind(attachmentId,input.conversationId,input.principalId,objectKey,fileName,type.mime,
    bytes.byteLength,digest,expiresAt,createdAt).run();
  if (!inserted.success || inserted.meta.changes !== 1) {
    throw new HttpError(503,"team_attachment_record_failed","The Team file could not be registered.");
  }
  try {
    await env.SUPPORT_ATTACHMENTS.put(objectKey,bytes,{
      httpMetadata:{
        contentType:"application/octet-stream",
        contentDisposition:'attachment; filename="' + fileName.replace(/["\\]/g,"_") + '"',
      },
      customMetadata:{attachmentId,conversationId:input.conversationId,uploadedBy:input.principalId},
    });
  } catch {
    await input.database.prepare(
      "UPDATE support_team_attachments SET status='orphaned',scan_status='error',scan_last_error='r2_upload_failed' WHERE attachment_id=? AND status='staged'",
    ).bind(attachmentId).run();
    throw new HttpError(503,"team_attachment_upload_failed","The Team file could not be stored. Please retry.");
  }
  return {attachmentId,fileName,contentType:type.mime,byteSize:bytes.byteLength,scanStatus:"pending",status:"staged"};
}

export function normalizeTeamAttachmentIds(value: unknown): string[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value) || value.length > MAX_ATTACHMENTS_PER_MESSAGE) {
    throw new HttpError(400,"team_attachment_count_invalid","A Team message can include up to five files.");
  }
  const ids = value.filter((id): id is string => typeof id === "string").map(id => id.trim());
  if (ids.length !== value.length || ids.some(id => !/^[A-Za-z0-9-]{20,64}$/.test(id)) || new Set(ids).size !== ids.length) {
    throw new HttpError(400,"team_attachment_ids_invalid","One or more Team file references are invalid.");
  }
  return ids;
}

export async function listTeamMessageAttachments(database: D1Database, messageIds: string[], principalId: string) {
  if (!messageIds.length) return new Map<string, TeamAttachmentRow[]>();
  const rows = await database.prepare(
    `SELECT a.attachment_id AS attachmentId,a.file_name AS fileName,a.content_type AS contentType,
            a.byte_size AS byteSize,a.scan_status AS scanStatus,a.status,a.message_id AS messageId,
            a.created_at AS createdAt
       FROM support_team_attachments a
      WHERE a.message_id IN (SELECT value FROM json_each(?))
        AND a.status='attached'
        AND EXISTS (SELECT 1 FROM support_team_members m
          WHERE m.conversation_id=a.conversation_id AND m.principal_id=? AND m.left_at IS NULL)
      ORDER BY a.created_at,a.attachment_id`,
  ).bind(JSON.stringify(messageIds),principalId).all<TeamAttachmentRow>();
  if (!rows.success) throw new HttpError(503,"team_attachments_unavailable","Team attachments could not be loaded.");
  const grouped = new Map<string,TeamAttachmentRow[]>();
  for (const row of rows.results) {
    if (!row.messageId) continue;
    const items = grouped.get(row.messageId) ?? [];
    items.push(row);
    grouped.set(row.messageId,items);
  }
  return grouped;
}

export async function readTeamAttachment(env: Env, database: D1Database, attachmentId: string, principalId: string) {
  if (!env.SUPPORT_ATTACHMENTS) throw new HttpError(503,"attachment_storage_unavailable","Team attachment storage is not configured.");
  const row = await database.prepare(
    `SELECT a.object_key AS objectKey,a.file_name AS fileName,a.byte_size AS byteSize,
            a.scan_status AS scanStatus,a.status,a.conversation_id AS conversationId
       FROM support_team_attachments a
      WHERE a.attachment_id=?
        AND EXISTS (SELECT 1 FROM support_team_members m
          JOIN support_team_conversations c ON c.conversation_id=m.conversation_id
          WHERE m.conversation_id=a.conversation_id AND m.principal_id=?
            AND m.left_at IS NULL AND c.status='active')
      LIMIT 1`,
  ).bind(attachmentId,principalId).first<{
    objectKey:string;fileName:string;byteSize:number;scanStatus:string;status:string;conversationId:string;
  }>();
  if (!row || row.status !== "attached") throw new HttpError(404,"team_attachment_not_found","The Team attachment was not found.");
  if (row.scanStatus === "rejected") throw new HttpError(423,"team_attachment_scan_rejected","This file was blocked by the security scanner.");
  if (row.scanStatus !== "clean") throw new HttpError(423,"team_attachment_scan_pending","This file is unavailable until its security scan completes.");
  const object = await env.SUPPORT_ATTACHMENTS.get(row.objectKey);
  if (!object) throw new HttpError(404,"team_attachment_object_missing","The Team attachment file is no longer available.");
  const safeName = row.fileName.replace(/["\\\r\n]/g,"_");
  return new Response(object.body,{headers:{
    "Content-Type":"application/octet-stream",
    "Content-Disposition":'attachment; filename="' + safeName + '"',
    "Content-Length":String(row.byteSize),
    "Cache-Control":"private, no-store",
    "X-Content-Type-Options":"nosniff",
  }});
}

export async function scanPendingTeamAttachments(env: Env, limit = 10, now = new Date()) {
  if (!env.DB || !env.SUPPORT_ATTACHMENTS || !env.ATTACHMENT_SCANNER) {
    return {examined:0,clean:0,rejected:0,failed:0,scannerConfigured:false};
  }
  const nowIso = now.toISOString();
  const rows = await env.DB.prepare(
    `SELECT attachment_id AS attachmentId,object_key AS objectKey,sha256_hex AS sha256,
            content_type AS contentType,byte_size AS byteSize,scan_attempts AS scanAttempts
       FROM support_team_attachments
      WHERE scan_status='pending' AND status IN ('staged','attached')
        AND (scan_next_attempt_at IS NULL OR scan_next_attempt_at<=?)
        AND (scan_lease_expires_at IS NULL OR scan_lease_expires_at<=?)
      ORDER BY created_at,attachment_id LIMIT ?`,
  ).bind(nowIso,nowIso,Math.max(1,Math.min(MAX_SCAN_BATCH,limit))).all<{
    attachmentId:string;objectKey:string;sha256:string;contentType:string;byteSize:number;scanAttempts:number;
  }>();
  if (!rows.success) throw new Error("team_attachment_scan_queue_unavailable");
  const result = {examined:0,clean:0,rejected:0,failed:0,scannerConfigured:true};
  for (const row of rows.results) {
    const leaseToken = crypto.randomUUID();
    const leaseExpiresAt = new Date(now.getTime()+SCAN_LEASE_MS).toISOString();
    const claim = await env.DB.prepare(
      `UPDATE support_team_attachments SET scan_lease_token=?,scan_lease_expires_at=?
        WHERE attachment_id=? AND scan_status='pending' AND status IN ('staged','attached')
          AND (scan_lease_token IS NULL OR scan_lease_expires_at<=?)`,
    ).bind(leaseToken,leaseExpiresAt,row.attachmentId,nowIso).run();
    if (!claim.success || claim.meta.changes !== 1) continue;
    result.examined++;
    try {
      if (!Number.isInteger(row.byteSize) || row.byteSize < 1 || row.byteSize > TEAM_ATTACHMENT_MAX_BYTES) {
        throw new Error("team_attachment_size_invalid");
      }
      const object = await env.SUPPORT_ATTACHMENTS.get(row.objectKey);
      if (!object) throw new Error("team_attachment_object_missing");
      const bytes = await object.arrayBuffer();
      if (bytes.byteLength !== row.byteSize) throw new Error("team_attachment_size_mismatch");
      const digest = hex(new Uint8Array(await crypto.subtle.digest("SHA-256",bytes)));
      if (digest !== row.sha256) throw new Error("team_attachment_digest_mismatch");
      const response = await env.ATTACHMENT_SCANNER.fetch("https://attachment-scanner.internal/v1/scan",{
        method:"POST",
        headers:{
          "Content-Type":row.contentType,
          "X-Attachment-Id":row.attachmentId,
          "X-Content-SHA256":row.sha256,
          "X-Content-Length":String(row.byteSize),
        },
        body:bytes,
        signal:AbortSignal.timeout(65_000),
      });
      if (!response.ok) throw new Error("team_attachment_scanner_unavailable");
      const verdict = await response.json() as {verdict?:unknown;sha256?:unknown};
      if ((verdict.verdict !== "clean" && verdict.verdict !== "rejected") || verdict.sha256 !== row.sha256) {
        throw new Error("team_attachment_scanner_invalid_verdict");
      }
      const at = new Date().toISOString();
      const updated = await env.DB.prepare(
        `UPDATE support_team_attachments
            SET scan_status=?,scan_attempts=scan_attempts+1,scan_next_attempt_at=NULL,
                scan_last_error=NULL,scan_lease_token=NULL,scan_lease_expires_at=NULL
          WHERE attachment_id=? AND scan_status='pending' AND status IN ('staged','attached')
            AND scan_lease_token=? AND scan_lease_expires_at>?`,
      ).bind(verdict.verdict,row.attachmentId,leaseToken,at).run();
      if (!updated.success || updated.meta.changes !== 1) {
        throw new Error("team_attachment_scan_result_conflict");
      }
      await env.DB.prepare(
        `INSERT INTO support_team_attachment_scan_events
          (event_id,attachment_id,attempt_number,outcome,error_code,scanner_sha256,created_at)
         VALUES (?,?,?,?,NULL,?,?)`,
      ).bind(crypto.randomUUID(),row.attachmentId,row.scanAttempts+1,verdict.verdict,row.sha256,at).run();
      if (verdict.verdict === "clean") result.clean++;
      else result.rejected++;
    } catch (error) {
      result.failed++;
      const attempt = row.scanAttempts+1;
      const retryAt = new Date(now.getTime()+Math.min(30*60*1000,30_000*(2**Math.min(6,attempt-1)))).toISOString();
      const raw = error instanceof Error ? error.message : "";
      const errorCode = /^[a-z0-9_]{1,80}$/i.test(raw) ? raw : "team_attachment_scan_failed";
      const failedAt = new Date().toISOString();
      const updated = await env.DB.prepare(
        `UPDATE support_team_attachments
            SET scan_attempts=scan_attempts+1,scan_next_attempt_at=?,scan_last_error=?,
                scan_lease_token=NULL,scan_lease_expires_at=NULL
          WHERE attachment_id=? AND scan_status='pending' AND scan_lease_token=?`,
      ).bind(retryAt,errorCode,row.attachmentId,leaseToken).run().catch(() => null);
      if (updated?.success && updated.meta.changes === 1) {
        await env.DB.prepare(
          `INSERT INTO support_team_attachment_scan_events
            (event_id,attachment_id,attempt_number,outcome,error_code,scanner_sha256,created_at)
           VALUES (?,?,?,'failed',?,NULL,?)`,
        ).bind(crypto.randomUUID(),row.attachmentId,attempt,errorCode,failedAt).run().catch(() => undefined);
      }
      await env.DB.prepare(
        "UPDATE support_team_attachments SET scan_lease_token=NULL,scan_lease_expires_at=NULL WHERE attachment_id=? AND scan_lease_token=?",
      ).bind(row.attachmentId,leaseToken).run().catch(() => undefined);
    }
  }
  return result;
}

export async function purgeExpiredStagedTeamAttachments(env: Env, now = new Date(), limit = 100) {
  if (!env.DB || !env.SUPPORT_ATTACHMENTS) return {examined:0,deleted:0,failed:0};
  const iso = now.toISOString();
  const rows = await env.DB.prepare(
    `SELECT attachment_id AS attachmentId,object_key AS objectKey
       FROM support_team_attachments
      WHERE (status='staged' AND expires_at IS NOT NULL AND expires_at<=?)
         OR status IN ('orphaned','deleted')
      ORDER BY COALESCE(expires_at,deleted_at,created_at),attachment_id LIMIT ?`,
  ).bind(iso,Math.max(1,Math.min(500,limit))).all<{attachmentId:string;objectKey:string}>();
  if (!rows.success) throw new HttpError(503,"team_attachment_cleanup_unavailable","Expired Team files could not be listed.");
  const result = {examined:rows.results.length,deleted:0,failed:0};
  for (const row of rows.results) {
    try {
      const claimed = await env.DB.prepare(
        `UPDATE support_team_attachments SET status='orphaned'
          WHERE attachment_id=? AND (
            (status='staged' AND expires_at IS NOT NULL AND expires_at<=?)
            OR status IN ('orphaned','deleted')
          )`,
      ).bind(row.attachmentId,iso).run();
      if (!claimed.success) throw new Error("team_attachment_cleanup_claim_failed");
      if (claimed.meta.changes !== 1) continue;
      await env.SUPPORT_ATTACHMENTS.delete(row.objectKey);
      const finished = await env.DB.prepare(
        "UPDATE support_team_attachments SET status='deleted',deleted_at=? WHERE attachment_id=? AND status='orphaned'",
      ).bind(iso,row.attachmentId).run();
      if (!finished.success || finished.meta.changes !== 1) throw new Error("team_attachment_cleanup_finalize_failed");
      result.deleted++;
    } catch {
      result.failed++;
    }
  }
  return result;
}
