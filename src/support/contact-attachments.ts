import type { Env } from "../env";
import { HttpError } from "../http/errors";

export const CONTACT_ATTACHMENT_MAX_BYTES = 5 * 1024 * 1024;
const TOKEN_RE = /^[a-f0-9]{64}$/i;
const UPLOAD_SESSION_LIMIT = 8;

export interface ContactAttachment {
  attachmentId: string;
  fileName: string;
  contentType: string;
  byteSize: number;
  createdAt: string;
}

function toHex(bytes: Uint8Array): string {
  return Array.from(bytes, byte => byte.toString(16).padStart(2, "0")).join("");
}

async function sha256(value: string | Uint8Array): Promise<string> {
  const bytes = typeof value === "string" ? new TextEncoder().encode(value) : value;
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return toHex(new Uint8Array(await crypto.subtle.digest("SHA-256", copy.buffer)));
}

function randomToken(): string {
  return toHex(crypto.getRandomValues(new Uint8Array(32)));
}

function safeFilename(value: string, extension: string): string {
  const normalized = value.normalize("NFKC")
    .replace(/[\/\\]/g, "_")
    .replace(/[\u0000-\u001f\u007f]/g, "")
    .replace(/[^A-Za-z0-9._ -]/g, "_")
    .trim()
    .slice(0, 100);
  const stem = normalized.replace(/\.[^.]*$/, "").trim() || "attachment";
  return stem + "." + extension;
}

function validateFile(fileName: string, bytes: Uint8Array): { extension: string; mime: string } {
  const extension = fileName.split(".").pop()?.trim().toLowerCase() ?? "";
  if ((extension === "jpg" || extension === "jpeg") &&
      bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return { extension: "jpg", mime: "image/jpeg" };
  }
  if (extension === "png" && bytes.length >= 8 &&
      [137, 80, 78, 71, 13, 10, 26, 10].every((v, i) => bytes[i] === v)) {
    return { extension: "png", mime: "image/png" };
  }
  if (extension === "pdf" && bytes.length >= 5 &&
      new TextDecoder().decode(bytes.slice(0, 5)) === "%PDF-") {
    return { extension: "pdf", mime: "application/pdf" };
  }
  throw new HttpError(415, "contact_attachment_type_invalid",
    "Only JPG, PNG and PDF files with matching file contents are accepted.");
}

export async function createContactUploadSession(
  database: D1Database,
  clientIp: string,
  now = new Date(),
): Promise<{ uploadToken: string; expiresAt: string }> {
  const ip = typeof clientIp === "string" && clientIp.trim() ? clientIp.trim().slice(0, 128) : "unknown";
  const ipHash = await sha256(ip);
  const since = new Date(now.getTime() - 60 * 60 * 1000).toISOString();
  const recent = await database.prepare(
    "SELECT COUNT(*) AS total FROM support_contact_upload_sessions WHERE client_ip_hash=? AND created_at>=?",
  ).bind(ipHash, since).first<{ total: number }>();
  if (Number(recent?.total ?? 0) >= UPLOAD_SESSION_LIMIT) {
    throw new HttpError(429, "contact_upload_rate_limited",
      "Too many attachment sessions were started from this network. Please try again later.");
  }

  const uploadToken = randomToken();
  const tokenHash = await sha256(uploadToken);
  const sessionId = crypto.randomUUID();
  const expiresAt = new Date(now.getTime() + 60 * 60 * 1000).toISOString();
  const inserted = await database.prepare(
    "INSERT INTO support_contact_upload_sessions (session_id,token_hash,client_ip_hash,status,created_at,expires_at) VALUES (?,?,?,'active',?,?)",
  ).bind(sessionId, tokenHash, ipHash, now.toISOString(), expiresAt).run();
  if (!inserted.success || inserted.meta.changes !== 1) {
    throw new HttpError(503, "contact_upload_session_failed",
      "A secure attachment session could not be created. Please retry.");
  }
  return { uploadToken, expiresAt };
}

export async function uploadContactAttachment(
  env: Env,
  database: D1Database,
  uploadToken: string,
  file: File,
  now = new Date(),
): Promise<ContactAttachment> {
  if (!env.SUPPORT_ATTACHMENTS) {
    throw new HttpError(503, "attachment_storage_unavailable", "Private attachment storage is not configured.");
  }
  if (!env.ATTACHMENT_SCANNER) {
    throw new HttpError(503, "attachment_scanner_unavailable",
      "Secure file scanning is not configured. Please use Live Chat to share this file.");
  }
  if (!TOKEN_RE.test(uploadToken)) {
    throw new HttpError(401, "contact_upload_token_invalid",
      "The attachment session is invalid or expired. Choose the file again.");
  }
  if (!file || file.size < 1 || file.size > CONTACT_ATTACHMENT_MAX_BYTES) {
    throw new HttpError(413, "contact_attachment_size_invalid", "Attachments must be between 1 byte and 5 MB.");
  }

  const tokenHash = await sha256(uploadToken);
  const session = await database.prepare(
    "SELECT session_id AS sessionId,expires_at AS expiresAt FROM support_contact_upload_sessions WHERE token_hash=? AND status='active' AND expires_at>? LIMIT 1",
  ).bind(tokenHash, now.toISOString()).first<{ sessionId: string; expiresAt: string }>();
  if (!session) {
    throw new HttpError(401, "contact_upload_session_expired",
      "The attachment session is invalid or expired. Choose the file again.");
  }

  const prior = await database.prepare(
    "SELECT attachment_id FROM support_contact_attachments WHERE session_id=? AND status!='deleted' LIMIT 1",
  ).bind(session.sessionId).first<{ attachment_id: string }>();
  if (prior) {
    throw new HttpError(409, "contact_attachment_already_uploaded",
      "This form already has an uploaded attachment. Remove it before choosing another file.");
  }

  const bytes = new Uint8Array(await file.arrayBuffer());
  const type = validateFile(file.name, bytes);
  const fileName = safeFilename(file.name, type.extension);
  const digest = await sha256(bytes);
  const attachmentId = crypto.randomUUID();

  let scanResponse: Response;
  try {
    scanResponse = await env.ATTACHMENT_SCANNER.fetch("https://attachment-scanner.internal/v1/scan", {
      method: "POST",
      headers: {
        "Content-Type": type.mime,
        "X-Attachment-Id": attachmentId,
        "X-Content-SHA256": digest,
        "X-Content-Length": String(bytes.byteLength),
      },
      body: bytes,
      signal: AbortSignal.timeout(65_000),
    });
  } catch {
    throw new HttpError(503, "contact_attachment_scan_unavailable",
      "The file could not be security-checked. Please retry or use Live Chat.");
  }
  if (!scanResponse.ok) {
    throw new HttpError(503, "contact_attachment_scan_unavailable",
      "The file could not be security-checked. Please retry or use Live Chat.");
  }
  let scan: { verdict?: unknown; sha256?: unknown };
  try {
    scan = await scanResponse.json() as { verdict?: unknown; sha256?: unknown };
  } catch {
    throw new HttpError(503, "contact_attachment_scan_invalid",
      "The security scanner returned an invalid result. Please retry.");
  }
  if (scan.sha256 !== digest || (scan.verdict !== "clean" && scan.verdict !== "rejected")) {
    throw new HttpError(503, "contact_attachment_scan_invalid",
      "The security scanner returned an invalid result. Please retry.");
  }
  if (scan.verdict !== "clean") {
    throw new HttpError(422, "contact_attachment_rejected",
      "This file did not pass the security scan. Choose a different file.");
  }

  const objectKey = "contact-attachments/" + attachmentId;
  const inserted = await database.prepare(
    "INSERT INTO support_contact_attachments " +
    "(attachment_id,session_id,storage_provider,object_key,original_filename,content_type,byte_size,sha256_hex,scan_status,status,expires_at,created_at) " +
    "VALUES (?,?,'r2',?,?,?,?,?,'clean','staged',?,?)",
  ).bind(attachmentId, session.sessionId, objectKey, fileName, type.mime, bytes.byteLength,
    digest, session.expiresAt, now.toISOString()).run();
  if (!inserted.success || inserted.meta.changes !== 1) {
    throw new HttpError(503, "contact_attachment_record_failed", "The scanned file could not be registered. Please retry.");
  }
  try {
    await env.SUPPORT_ATTACHMENTS.put(objectKey, bytes, {
      httpMetadata: {
        contentType: type.mime,
        contentDisposition: 'attachment; filename="' + fileName.replace(/["\\\r\n]/g, "_") + '"',
      },
      customMetadata: { attachmentId, sessionId: session.sessionId, scanStatus: "clean" },
    });
  } catch {
    await database.prepare(
      "UPDATE support_contact_attachments SET status='orphaned' WHERE attachment_id=? AND status='staged'",
    ).bind(attachmentId).run().catch(() => undefined);
    throw new HttpError(503, "contact_attachment_save_failed",
      "The scanned file could not be stored. Please retry.");
  }

  return {
    attachmentId,
    fileName,
    contentType: type.mime,
    byteSize: bytes.byteLength,
    createdAt: now.toISOString(),
  };
}

export async function attachContactAttachment(
  database: D1Database,
  uploadToken: string,
  attachmentId: string,
  inquiryId: string,
  now = new Date(),
): Promise<void> {
  if (!TOKEN_RE.test(uploadToken) ||
      !/^[A-Za-z0-9-]{36}$/.test(attachmentId) ||
      !/^[A-Za-z0-9-]{36}$/.test(inquiryId)) {
    throw new HttpError(400, "contact_attachment_link_invalid",
      "The attachment could not be linked to this message.");
  }
  const tokenHash = await sha256(uploadToken);
  const current = await database.prepare(
    "SELECT a.status,a.inquiry_id AS inquiryId,a.scan_status AS scanStatus,s.session_id AS sessionId " +
    "FROM support_contact_attachments a JOIN support_contact_upload_sessions s ON s.session_id=a.session_id " +
    "WHERE a.attachment_id=? AND s.token_hash=? LIMIT 1",
  ).bind(attachmentId, tokenHash).first<{
    status: string; inquiryId: string | null; scanStatus: string; sessionId: string;
  }>();
  if (current?.status === "attached" && current.inquiryId === inquiryId && current.scanStatus === "clean") return;
  if (!current || current.status !== "staged" || current.scanStatus !== "clean") {
    throw new HttpError(409, "contact_attachment_not_available",
      "The uploaded attachment is no longer available. Please choose it again.");
  }

  const updated = await database.prepare(
    "UPDATE support_contact_attachments SET inquiry_id=?,status='attached',expires_at=NULL " +
    "WHERE attachment_id=? AND session_id=? AND status='staged' AND scan_status='clean' " +
    "AND EXISTS (SELECT 1 FROM support_contact_upload_sessions WHERE session_id=? AND token_hash=? AND status='active' AND expires_at>?)",
  ).bind(inquiryId, attachmentId, current.sessionId, current.sessionId, tokenHash, now.toISOString()).run();

  if (updated.success && updated.meta.changes === 1) {
    await database.prepare(
      "UPDATE support_contact_upload_sessions SET status='consumed',consumed_at=? WHERE session_id=? AND status='active'",
    ).bind(now.toISOString(), current.sessionId).run();
    return;
  }

  const raced = await database.prepare(
    "SELECT inquiry_id AS inquiryId,status,scan_status AS scanStatus FROM support_contact_attachments WHERE attachment_id=? LIMIT 1",
  ).bind(attachmentId).first<{ inquiryId: string | null; status: string; scanStatus: string }>();
  if (raced?.status === "attached" && raced.inquiryId === inquiryId && raced.scanStatus === "clean") return;
  throw new HttpError(409, "contact_attachment_link_conflict",
    "The attachment was already used by another submission or its session expired.");
}

export async function readContactAttachment(
  env: Env,
  database: D1Database,
  inquiryId: string,
  attachmentId: string,
): Promise<Response> {
  if (!env.SUPPORT_ATTACHMENTS) {
    throw new HttpError(503, "attachment_storage_unavailable", "Private attachment storage is not configured.");
  }
  const row = await database.prepare(
    "SELECT object_key AS objectKey,original_filename AS fileName,byte_size AS byteSize,scan_status AS scanStatus,status " +
    "FROM support_contact_attachments WHERE attachment_id=? AND inquiry_id=? LIMIT 1",
  ).bind(attachmentId, inquiryId).first<{
    objectKey: string; fileName: string; byteSize: number; scanStatus: string; status: string;
  }>();
  if (!row || row.status !== "attached" || row.scanStatus !== "clean") {
    throw new HttpError(404, "contact_attachment_not_found", "The attachment was not found.");
  }
  const object = await env.SUPPORT_ATTACHMENTS.get(row.objectKey);
  if (!object) throw new HttpError(404, "contact_attachment_object_missing", "The attachment file is no longer available.");
  const safeName = row.fileName.replace(/["\\\r\n]/g, "_");
  return new Response(object.body, { headers: {
    "Content-Type": "application/octet-stream",
    "Content-Disposition": 'attachment; filename="' + safeName + '"',
    "Content-Length": String(row.byteSize),
    "Cache-Control": "private, no-store",
    "X-Content-Type-Options": "nosniff",
  }});
}

export async function purgeExpiredContactAttachments(env: Env, now = new Date(), limit = 100) {
  if (!env.DB || !env.SUPPORT_ATTACHMENTS) return { examined: 0, deleted: 0, failed: 0 };
  const rows = await env.DB.prepare(
    "SELECT attachment_id AS attachmentId,object_key AS objectKey FROM support_contact_attachments " +
    "WHERE (status='staged' AND expires_at IS NOT NULL AND expires_at<=?) OR status='orphaned' " +
    "ORDER BY expires_at LIMIT ?",
  ).bind(now.toISOString(), Math.max(1, Math.min(500, limit))).all<{
    attachmentId: string; objectKey: string;
  }>();
  if (!rows.success) {
    throw new HttpError(503, "contact_attachment_cleanup_unavailable",
      "Expired Contact attachments could not be listed.");
  }
  const result = { examined: rows.results.length, deleted: 0, failed: 0 };
  for (const row of rows.results) {
    try {
      await env.SUPPORT_ATTACHMENTS.delete(row.objectKey);
      const saved = await env.DB.prepare(
        "UPDATE support_contact_attachments SET status='deleted',deleted_at=? WHERE attachment_id=? " +
        "AND (status='orphaned' OR (status='staged' AND expires_at<=?))",
      ).bind(now.toISOString(), row.attachmentId, now.toISOString()).run();
      if (saved.success && saved.meta.changes > 0) result.deleted++;
    } catch {
      result.failed++;
    }
  }
  await env.DB.prepare(
    "UPDATE support_contact_upload_sessions SET status='expired' WHERE status='active' AND expires_at<=?",
  ).bind(now.toISOString()).run();
  await env.DB.prepare(
    "DELETE FROM support_contact_upload_sessions WHERE status IN ('expired','consumed') AND NOT EXISTS (SELECT 1 FROM support_contact_attachments a WHERE a.session_id=support_contact_upload_sessions.session_id)",
  ).run();
  return result;
}
