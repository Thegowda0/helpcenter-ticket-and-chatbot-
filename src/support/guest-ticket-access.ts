import type { Env } from "../env";
import { HttpError } from "../http/errors";

export interface GuestTicketOwner {
  visitorKeyHash: string;
  visitorSessionHash: string;
}

interface GuestTicketRow {
  ticketId: string;
  ticketNumber: string;
  status: string;
  humanConversationId: string;
  guestName: string;
  guestEmail: string;
  principalId: string;
  emailVerifiedAt: string | null;
  otpHash: string | null;
  otpExpiresAt: string | null;
  otpSentAt: string | null;
  otpAttempts: number;
  otpSendCount: number;
  otpWindowStartedAt: string | null;
}

export interface GuestTicketOtpResult {
  sent: boolean;
  alreadyVerified: boolean;
  emailMasked: string;
  expiresAt: string | null;
}

function maskEmail(email: string): string {
  const [local, domain] = email.split("@");
  if (!local || !domain) return "your email address";
  const visible = local.length > 1 ? local.slice(0, 1) : "";
  return visible + "••••@" + domain;
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, character => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[character] ?? character);
}

async function sha256(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
}

function constantTimeEqual(left: string, right: string): boolean {
  if (left.length !== right.length) return false;
  let difference = 0;
  for (let index = 0; index < left.length; index++) {
    difference |= left.charCodeAt(index) ^ right.charCodeAt(index);
  }
  return difference === 0;
}

async function findGuestTicket(
  database: D1Database,
  ticketId: string,
  owner: GuestTicketOwner,
): Promise<GuestTicketRow | null> {
  return database.prepare(
    "SELECT t.ticket_id AS ticketId,t.ticket_number AS ticketNumber,t.status," +
    "t.human_conversation_id AS humanConversationId,t.guest_name AS guestName,t.guest_email AS guestEmail," +
    "g.principal_id AS principalId,a.email_verified_at AS emailVerifiedAt," +
    "a.otp_hash AS otpHash,a.otp_expires_at AS otpExpiresAt,a.otp_sent_at AS otpSentAt," +
    "COALESCE(a.otp_attempts,0) AS otpAttempts,COALESCE(a.otp_send_count,0) AS otpSendCount," +
    "a.otp_window_started_at AS otpWindowStartedAt " +
    "FROM support_tickets t JOIN support_guest_identities g " +
    "ON g.principal_id=t.customer_principal_id AND g.visitor_key_hash=t.guest_key_hash " +
    "LEFT JOIN support_guest_ticket_access a ON a.ticket_id=t.ticket_id AND a.guest_principal_id=g.principal_id " +
    "AND a.visitor_key_hash=g.visitor_key_hash AND a.visitor_session_hash=g.visitor_session_hash " +
    "WHERE t.ticket_id=? AND g.visitor_key_hash=? AND g.visitor_session_hash=? LIMIT 1",
  ).bind(ticketId, owner.visitorKeyHash, owner.visitorSessionHash).first<GuestTicketRow>();
}

function makeOtp(): string {
  const values = crypto.getRandomValues(new Uint32Array(1));
  return String(values[0] % 1_000_000).padStart(6, "0");
}

/** Send a short-lived code. Only a hashed code is stored in D1. */
export async function sendGuestTicketOtp(
  database: D1Database,
  env: Env,
  ticketId: string,
  owner: GuestTicketOwner,
  now = new Date(),
): Promise<GuestTicketOtpResult> {
  if (!env.SUPPORT_EMAIL || !env.SUPPORT_EMAIL_FROM ||
      !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(env.SUPPORT_EMAIL_FROM)) {
    throw new HttpError(503, "guest_ticket_email_not_configured", "Secure ticket email delivery is not configured yet. Please contact support.");
  }

  let ticket = await findGuestTicket(database, ticketId, owner);
  if (!ticket) throw new HttpError(404, "guest_ticket_not_found", "The support ticket was not found.");
  const accessRow = await database.prepare(
    "INSERT OR IGNORE INTO support_guest_ticket_access " +
    "(ticket_id,guest_principal_id,visitor_key_hash,visitor_session_hash,guest_email,created_at,updated_at) " +
    "SELECT t.ticket_id,g.principal_id,g.visitor_key_hash,g.visitor_session_hash,g.guest_email,?,? " +
    "FROM support_tickets t JOIN support_guest_identities g ON g.principal_id=t.customer_principal_id " +
    "AND g.visitor_key_hash=t.guest_key_hash WHERE t.ticket_id=? AND g.visitor_key_hash=? AND g.visitor_session_hash=?",
  ).bind(now.toISOString(),now.toISOString(),ticketId,owner.visitorKeyHash,owner.visitorSessionHash).run();
  if (!accessRow.success) throw new HttpError(503,"guest_ticket_access_unavailable","Secure ticket access could not be prepared.");
  ticket = await findGuestTicket(database,ticketId,owner);
  if (!ticket) throw new HttpError(404,"guest_ticket_not_found","The support ticket was not found.");
  if (ticket.emailVerifiedAt) {
    return {
      sent: false,
      alreadyVerified: true,
      emailMasked: maskEmail(ticket.guestEmail),
      expiresAt: null,
    };
  }

  const nowIso = now.toISOString();
  const sentAt = ticket.otpSentAt ? Date.parse(ticket.otpSentAt) : 0;
  if (sentAt && Number.isFinite(sentAt) && now.getTime() - sentAt < 60_000) {
    throw new HttpError(429, "guest_ticket_otp_cooldown", "Please wait one minute before requesting another email code.");
  }
  const windowStart = ticket.otpWindowStartedAt ? Date.parse(ticket.otpWindowStartedAt) : 0;
  const withinWindow = windowStart && Number.isFinite(windowStart) && now.getTime() - windowStart < 60 * 60 * 1000;
  const sendCount = withinWindow ? ticket.otpSendCount : 0;
  if (sendCount >= 5) {
    throw new HttpError(429, "guest_ticket_otp_rate_limited", "You have requested too many email codes. Please try again in an hour.");
  }

  const code = makeOtp();
  const codeHash = await sha256(ticket.ticketId + ":" + owner.visitorSessionHash + ":" + code);
  const expiresAt = new Date(now.getTime() + 10 * 60 * 1000).toISOString();
  const update = await database.prepare(
    "UPDATE support_guest_ticket_access SET otp_hash=?,otp_expires_at=?,otp_sent_at=?,otp_attempts=0," +
    "otp_send_count=?,otp_window_started_at=?,updated_at=? " +
    "WHERE ticket_id=? AND visitor_key_hash=? AND visitor_session_hash=? AND email_verified_at IS NULL " +
    "AND COALESCE(otp_send_count,0)=? AND otp_sent_at IS ?",
  ).bind(
    codeHash, expiresAt, nowIso, sendCount + 1,
    withinWindow ? ticket.otpWindowStartedAt : nowIso, nowIso,
    ticketId, owner.visitorKeyHash, owner.visitorSessionHash,
    ticket.otpSendCount, ticket.otpSentAt,
  ).run();
  if (!update.success || (update.meta.changes ?? 0) !== 1) {
    throw new HttpError(409, "guest_ticket_otp_state_changed", "The ticket access request changed. Please try again.");
  }

  const safeName = escapeHtml(ticket.guestName || "Customer");
  const safeNumber = escapeHtml(ticket.ticketNumber);
  const safeCode = escapeHtml(code);
  const text = [
    "Hello " + (ticket.guestName || "Customer") + ",",
    "",
    "Use this one-time code to verify access to your HelpCenter support ticket " + ticket.ticketNumber + ":",
    "",
    code,
    "",
    "The code expires in 10 minutes and can be used only once. Do not share it with anyone.",
    "",
    "If you did not request ticket access, you can ignore this email.",
  ].join("\n");
  const html = "<!doctype html><html><body style=\"margin:0;padding:24px;background:#f5f7fb;font-family:Arial,sans-serif;color:#24364b\">" +
    "<main style=\"max-width:520px;margin:0 auto;padding:28px;background:#fff;border:1px solid #e4eaf1;border-radius:16px\">" +
    "<h1 style=\"margin:0 0 12px;font-size:22px\">Verify your support ticket</h1>" +
    "<p>Hello " + safeName + ",</p><p>Use this one-time code to verify access to ticket <strong>" + safeNumber + "</strong>.</p>" +
    "<p style=\"padding:18px;text-align:center;background:#f1f5f9;border-radius:12px;font-size:32px;font-weight:700;letter-spacing:8px\">" + safeCode + "</p>" +
    "<p>This code expires in 10 minutes and can be used only once. Do not share it with anyone.</p>" +
    "<p style=\"color:#718096;font-size:12px\">If you did not request ticket access, you can ignore this email.</p></main></body></html>";

  try {
    await env.SUPPORT_EMAIL.send({
      from: env.SUPPORT_EMAIL_FROM,
      to: ticket.guestEmail,
      subject: "Verify access to HelpCenter ticket " + ticket.ticketNumber,
      text,
      html,
    });
  } catch {
    await database.prepare(
      "UPDATE support_guest_ticket_access SET otp_hash=NULL,otp_expires_at=NULL,otp_sent_at=NULL,updated_at=? " +
      "WHERE ticket_id=? AND visitor_key_hash=? AND visitor_session_hash=? AND otp_hash=?",
    ).bind(nowIso, ticketId, owner.visitorKeyHash, owner.visitorSessionHash, codeHash).run();
    throw new HttpError(503, "guest_ticket_otp_delivery_failed", "The email code could not be sent. Please try again shortly.");
  }

  return {
    sent: true,
    alreadyVerified: false,
    emailMasked: maskEmail(ticket.guestEmail),
    expiresAt,
  };
}

/** Verify a single-use code, allowing at most five attempts. */
export async function verifyGuestTicketOtp(
  database: D1Database,
  ticketId: string,
  owner: GuestTicketOwner,
  rawCode: unknown,
  now = new Date(),
): Promise<{ verified: true; ticketNumber: string; ticketId: string; humanConversationId: string }> {
  if (typeof rawCode !== "string" || !/^\d{6}$/.test(rawCode)) {
    throw new HttpError(400, "guest_ticket_otp_invalid", "Enter the six-digit code sent to your email.");
  }
  const ticket = await findGuestTicket(database, ticketId, owner);
  if (!ticket) throw new HttpError(404, "guest_ticket_not_found", "The support ticket was not found.");
  if (ticket.emailVerifiedAt) {
    return {
      verified: true,
      ticketId: ticket.ticketId,
      ticketNumber: ticket.ticketNumber,
      humanConversationId: ticket.humanConversationId,
    };
  }
  if (!ticket.otpHash || !ticket.otpExpiresAt || Date.parse(ticket.otpExpiresAt) <= now.getTime()) {
    throw new HttpError(400, "guest_ticket_otp_expired", "This email code has expired. Request a new code.");
  }
  if (ticket.otpAttempts >= 5) {
    throw new HttpError(429, "guest_ticket_otp_attempts_exceeded", "Too many incorrect codes. Request a new code.");
  }

  const candidateHash = await sha256(ticket.ticketId + ":" + owner.visitorSessionHash + ":" + rawCode);
  if (!constantTimeEqual(candidateHash, ticket.otpHash)) {
    await database.prepare(
      "UPDATE support_guest_ticket_access SET otp_attempts=otp_attempts+1,updated_at=? " +
      "WHERE ticket_id=? AND visitor_key_hash=? AND visitor_session_hash=? AND otp_hash=? AND otp_attempts<5",
    ).bind(now.toISOString(), ticketId, owner.visitorKeyHash, owner.visitorSessionHash, ticket.otpHash).run();
    throw new HttpError(400, "guest_ticket_otp_invalid", "The email code is incorrect. Please check it and try again.");
  }

  const verifiedAt = now.toISOString();
  const update = await database.prepare(
    "UPDATE support_guest_ticket_access SET email_verified_at=?,otp_hash=NULL,otp_expires_at=NULL," +
    "otp_attempts=0,updated_at=? WHERE ticket_id=? AND visitor_key_hash=? AND visitor_session_hash=? " +
    "AND otp_hash=? AND otp_expires_at>? AND otp_attempts<5 AND email_verified_at IS NULL",
  ).bind(
    verifiedAt, verifiedAt, ticketId, owner.visitorKeyHash, owner.visitorSessionHash,
    ticket.otpHash, verifiedAt,
  ).run();
  if (!update.success || (update.meta.changes ?? 0) !== 1) {
    throw new HttpError(409, "guest_ticket_otp_state_changed", "The verification code has already been used or has expired.");
  }
  return {
    verified: true,
    ticketId: ticket.ticketId,
    ticketNumber: ticket.ticketNumber,
    humanConversationId: ticket.humanConversationId,
  };
}

export async function requireVerifiedGuestTicket(
  database: D1Database,
  ticketId: string,
  owner: GuestTicketOwner,
): Promise<GuestTicketRow> {
  const ticket = await findGuestTicket(database, ticketId, owner);
  if (!ticket) throw new HttpError(404, "guest_ticket_not_found", "The support ticket was not found.");
  if (!ticket.emailVerifiedAt) {
    throw new HttpError(428, "guest_ticket_email_verification_required", "Verify the email address linked to this ticket before opening its messages.");
  }
  if (!ticket.humanConversationId) {
    throw new HttpError(503, "guest_ticket_conversation_unavailable", "The ticket conversation could not be loaded.");
  }
  return ticket;
}
