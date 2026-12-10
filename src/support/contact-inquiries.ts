import { HttpError } from "../http/errors";

const ID = /^[A-Za-z0-9._:-]{16,128}$/;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const STATUSES = ["new", "in_progress", "resolved", "spam"] as const;

export type ContactInquiryStatus = typeof STATUSES[number];

export interface ContactInquiry {
  inquiryId: string;
  referenceCode: string;
  name: string;
  email: string;
  subject: string;
  message: string;
  attachments?: Array<{ attachmentId: string; fileName: string; contentType: string; byteSize: number; createdAt: string }>;
  status: ContactInquiryStatus;
  version: number;
  createdAt: string;
  updatedAt: string;
}

export interface CreateContactInquiryResult {
  inquiry: Pick<ContactInquiry, "inquiryId" | "referenceCode" | "status" | "createdAt">;
  created: boolean;
}

function field(value: unknown, name: string, min: number, max: number): string {
  if (typeof value !== "string") {
    throw new HttpError(400, "contact_input_invalid", "Enter a valid " + name + ".");
  }
  const normalized = value.trim();
  if (normalized.length < min || normalized.length > max) {
    throw new HttpError(400, "contact_input_invalid", name + " must be between " + min + " and " + max + " characters.");
  }
  return normalized;
}

async function sha256(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
}

async function readByIdempotencyKey(
  database: D1Database,
  key: string,
  requestHash: string,
): Promise<ContactInquiry | null> {
  const prior = await database.prepare(`SELECT inquiry_id AS inquiryId,reference_code AS referenceCode,
      name,email,subject,message,status,version,created_at AS createdAt,updated_at AS updatedAt,
      request_hash AS requestHash
    FROM support_contact_inquiries WHERE idempotency_key=? LIMIT 1`)
    .bind(key).first<ContactInquiry & { requestHash: string }>();
  if (!prior) return null;
  if (prior.requestHash !== requestHash) {
    throw new HttpError(409, "contact_idempotency_conflict", "This submission key was already used for different content.");
  }
  return prior;
}

export async function createContactInquiry(
  database: D1Database,
  input: { name?: unknown; email?: unknown; subject?: unknown; message?: unknown; idempotencyKey?: unknown; attachmentId?: unknown },
  now = new Date().toISOString(),
): Promise<CreateContactInquiryResult> {
  const name = field(input.name, "name", 2, 100);
  const email = field(input.email, "email address", 3, 254);
  if (!EMAIL.test(email)) throw new HttpError(400, "contact_email_invalid", "Enter a valid email address.");
  const subject = field(input.subject, "subject", 3, 180);
  const message = field(input.message, "message", 10, 12000);
  if (typeof input.idempotencyKey !== "string" || !ID.test(input.idempotencyKey)) {
    throw new HttpError(400, "contact_idempotency_required", "A valid submission key is required.");
  }
  const idempotencyKey = input.idempotencyKey;
  const requestHash = await sha256(JSON.stringify({
    name, email: email.toLowerCase(), subject, message,
    attachmentId: typeof input.attachmentId === "string" ? input.attachmentId : "",
  }));
  const existing = await readByIdempotencyKey(database, idempotencyKey, requestHash);
  if (existing) {
    return {
      inquiry: {
        inquiryId: existing.inquiryId,
        referenceCode: existing.referenceCode,
        status: existing.status,
        createdAt: existing.createdAt,
      },
      created: false,
    };
  }

  const since = new Date(Date.parse(now) - 60 * 60 * 1000).toISOString();
  const recent = await database.prepare(`SELECT COUNT(*) AS total FROM support_contact_inquiries
    WHERE lower(email)=lower(?) AND created_at>=?`)
    .bind(email, since).first<{ total: number }>();
  if (Number(recent?.total || 0) >= 5) {
    throw new HttpError(429, "contact_rate_limited", "Too many messages have been submitted from this email address. Please try again later.");
  }

  const inquiryId = crypto.randomUUID();
  const datePart = now.slice(2, 10).replace(/-/g, "");
  const referenceCode = "HC-" + datePart + "-" + crypto.randomUUID().replace(/-/g, "").slice(0, 6).toUpperCase();
  let inserted: { success: boolean; meta: { changes: number } };
  try {
    inserted = await database.prepare(`INSERT INTO support_contact_inquiries
      (inquiry_id,reference_code,idempotency_key,request_hash,name,email,subject,message,status,version,created_at,updated_at)
      VALUES (?,?,?,?,?,?,?,?, 'new',1,?,?)`)
      .bind(inquiryId,referenceCode,idempotencyKey,requestHash,name,email,subject,message,now,now).run();
  } catch {
    // Two retries can pass the initial lookup together. Re-read the unique
    // idempotency key so the losing request returns the committed result.
    const raced = await readByIdempotencyKey(database, idempotencyKey, requestHash);
    if (raced) {
      return {
        inquiry: {
          inquiryId: raced.inquiryId,
          referenceCode: raced.referenceCode,
          status: raced.status,
          createdAt: raced.createdAt,
        },
        created: false,
      };
    }
    throw new HttpError(503, "contact_save_failed", "Your message could not be saved. Please try again.");
  }
  if (!inserted.success || inserted.meta.changes !== 1) {
    throw new HttpError(503, "contact_save_failed", "Your message could not be saved. Please try again.");
  }
  return {
    inquiry: { inquiryId, referenceCode, status: "new", createdAt: now },
    created: true,
  };
}

export async function listContactInquiries(
  database: D1Database,
  options: { status?: string; search?: string; limit?: number } = {},
): Promise<{ items: ContactInquiry[]; total: number }> {
  const status = options.status ?? "all";
  if (status !== "all" && !STATUSES.includes(status as ContactInquiryStatus)) {
    throw new HttpError(400, "contact_status_invalid", "Choose a valid inquiry status.");
  }
  const search = (options.search ?? "").trim();
  if (search.length > 180) throw new HttpError(400, "contact_search_invalid", "Search must be 180 characters or fewer.");
  const limit = options.limit ?? 100;
  if (!Number.isInteger(limit) || limit < 1 || limit > 200) {
    throw new HttpError(400, "contact_limit_invalid", "Inquiry page size must be between 1 and 200.");
  }
  const result = await database.prepare(`SELECT inquiry_id AS inquiryId,reference_code AS referenceCode,
      name,email,subject,message,status,version,created_at AS createdAt,updated_at AS updatedAt
    FROM support_contact_inquiries
    WHERE (?='all' OR status=?)
      AND (?='' OR instr(lower(name),lower(?))>0 OR instr(lower(email),lower(?))>0
        OR instr(lower(reference_code),lower(?))>0 OR instr(lower(subject),lower(?))>0
        OR instr(lower(message),lower(?))>0)
    ORDER BY CASE status WHEN 'new' THEN 0 WHEN 'in_progress' THEN 1 WHEN 'resolved' THEN 2 ELSE 3 END,
      created_at DESC
    LIMIT ?`).bind(status,status,search,search,search,search,search,search,limit).all<ContactInquiry>();
  if (!result.success) throw new HttpError(503, "contact_list_unavailable", "Contact inquiries could not be loaded.");
  const count = await database.prepare(`SELECT COUNT(*) AS total FROM support_contact_inquiries
    WHERE (?='all' OR status=?)
      AND (?='' OR instr(lower(name),lower(?))>0 OR instr(lower(email),lower(?))>0
        OR instr(lower(reference_code),lower(?))>0 OR instr(lower(subject),lower(?))>0
        OR instr(lower(message),lower(?))>0)`)
    .bind(status,status,search,search,search,search,search,search).first<{ total: number }>();
  const inquiryIds = result.results.map(item => item.inquiryId);
  const attachmentsByInquiry = new Map<string, NonNullable<ContactInquiry["attachments"]>>();
  if (inquiryIds.length) {
    const placeholders = inquiryIds.map(() => "?").join(",");
    const attachments = await database.prepare(
      `SELECT inquiry_id AS inquiryId,attachment_id AS attachmentId,original_filename AS fileName,
              content_type AS contentType,byte_size AS byteSize,created_at AS createdAt
         FROM support_contact_attachments
        WHERE inquiry_id IN (${placeholders}) AND status='attached' AND scan_status='clean'
        ORDER BY created_at ASC`,
    ).bind(...inquiryIds).all<{
      inquiryId: string; attachmentId: string; fileName: string; contentType: string; byteSize: number; createdAt: string;
    }>();
    if (!attachments.success) throw new HttpError(503, "contact_attachments_unavailable", "Contact attachments could not be loaded.");
    for (const attachment of attachments.results) {
      const list = attachmentsByInquiry.get(attachment.inquiryId) ?? [];
      list.push({
        attachmentId: attachment.attachmentId,
        fileName: attachment.fileName,
        contentType: attachment.contentType,
        byteSize: attachment.byteSize,
        createdAt: attachment.createdAt,
      });
      attachmentsByInquiry.set(attachment.inquiryId, list);
    }
  }
  return {
    items: result.results.map(item => ({ ...item, attachments: attachmentsByInquiry.get(item.inquiryId) ?? [] })),
    total: Number(count?.total || 0),
  };
}

export async function updateContactInquiryStatus(
  database: D1Database,
  inquiryId: string,
  input: { status?: unknown; expectedVersion?: unknown },
  now = new Date().toISOString(),
): Promise<ContactInquiry> {
  if (!/^[A-Za-z0-9-]{36}$/.test(inquiryId)) {
    throw new HttpError(400, "contact_inquiry_id_invalid", "Choose a valid contact inquiry.");
  }
  if (typeof input.status !== "string" || !STATUSES.includes(input.status as ContactInquiryStatus)) {
    throw new HttpError(400, "contact_status_invalid", "Choose a valid inquiry status.");
  }
  if (!Number.isInteger(input.expectedVersion) || Number(input.expectedVersion) < 1) {
    throw new HttpError(400, "contact_version_required", "Reload the inquiry before updating its status.");
  }
  const current = await database.prepare("SELECT inquiry_id FROM support_contact_inquiries WHERE inquiry_id=? LIMIT 1")
    .bind(inquiryId).first<{ inquiry_id: string }>();
  if (!current) throw new HttpError(404, "contact_inquiry_not_found", "The contact inquiry could not be found.");
  const updated = await database.prepare(`UPDATE support_contact_inquiries SET status=?,version=version+1,updated_at=?
    WHERE inquiry_id=? AND version=?`)
    .bind(input.status,now,inquiryId,input.expectedVersion).run();
  if (!updated.success || updated.meta.changes !== 1) {
    throw new HttpError(409, "contact_inquiry_version_conflict", "This inquiry changed in another session. Reload and try again.");
  }
  const saved = await database.prepare(`SELECT inquiry_id AS inquiryId,reference_code AS referenceCode,
      name,email,subject,message,status,version,created_at AS createdAt,updated_at AS updatedAt
    FROM support_contact_inquiries WHERE inquiry_id=? LIMIT 1`).bind(inquiryId).first<ContactInquiry>();
  if (!saved) throw new HttpError(503, "contact_inquiry_save_failed", "The updated inquiry could not be loaded.");
  return saved;
}
