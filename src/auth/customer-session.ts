import { HttpError } from "../http/errors";
import type { WordPressAssertion } from "./assertion";
import { normalizeEmail } from "../identity/types";
import { issueSessionFromAssertion } from "./sessions";

export interface CustomerSessionResult {
  principalId: string;
  sessionToken: string;
  expiresAt: number;
  created: boolean;
}

async function sha256(value: string): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value)));
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
}

function randomToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");
}

/**
 * Creates a customer principal for any authenticated WordPress account on first
 * customer-portal login, or issues a session for an existing linked identity.
 * The signed WordPress user ID is the identity proof; email verification is not
 * required for customer access. Staff identities remain invitation-controlled.
 */
async function issueCustomerSession(database: D1Database, principalId: string, assertion: WordPressAssertion, ttlSeconds: number, nowSeconds: number): Promise<CustomerSessionResult> {
  const sessionId = crypto.randomUUID();
  const sessionToken = randomToken();
  const tokenHash = await sha256(sessionToken);
  const expiresAt = nowSeconds + ttlSeconds;
  try {
    const results = await database.batch([
      database.prepare("INSERT INTO wp_assertion_nonces (issuer,nonce,expires_at,consumed_at) VALUES (?,?,?,?)")
        .bind(assertion.iss, assertion.nonce, assertion.exp, nowSeconds),
      database.prepare("INSERT INTO support_sessions (session_id,token_hash,principal_id,issued_at,expires_at,revoked_at,last_seen_at) VALUES (?,?,?,?,?,NULL,?)")
        .bind(sessionId, tokenHash, principalId, nowSeconds, expiresAt, nowSeconds),
    ]);
    if (results.some(result => !result.success || result.meta?.changes !== 1)) throw new Error("Customer session batch did not complete.");
  } catch (error) {
    const message = error instanceof Error ? error.message.toLowerCase() : "";
    if (/unique|constraint|primary key/.test(message)) {
      throw new HttpError(401, "identity_assertion_replayed", "The identity assertion has already been used.");
    }
    throw new HttpError(503, "customer_identity_exchange_failed", "A HelpCenter customer session could not be created.");
  }
  return { principalId, sessionToken, expiresAt, created: false };
}

export async function exchangeCustomerIdentity(
  database: D1Database,
  assertion: WordPressAssertion,
  ttlSeconds = 3600,
  nowSeconds = Math.floor(Date.now() / 1000),
): Promise<CustomerSessionResult> {
  if (!Number.isSafeInteger(ttlSeconds) || ttlSeconds < 300 || ttlSeconds > 86400) {
    throw new HttpError(503, "invalid_session_configuration", "The support session configuration is invalid.");
  }

  // Customer and staff identities are intentionally separate. A WordPress user
  // can hold both roles; reusing the staff principal for the customer portal makes
  // the customer role gate reject an otherwise valid WordPress login.
  const customerIdentity = await database.prepare(
    `SELECT p.principal_id, p.status
       FROM support_principals p
       JOIN external_identities x ON x.principal_id = p.principal_id
      WHERE x.provider='wordpress_customer' AND x.external_subject=? LIMIT 1`,
  ).bind(assertion.sub).first<{principal_id:string;status:string}>();
  if (customerIdentity) {
    if (customerIdentity.status !== "active") throw new HttpError(403, "support_identity_not_active", "This support account is not active.");
    return issueCustomerSession(database, customerIdentity.principal_id, assertion, ttlSeconds, nowSeconds);
  }

  // Backward compatibility for customer accounts created before the separate
  // provider namespace was introduced. Do not reuse staff/admin principals.
  const legacyIdentity = await database.prepare(
    `SELECT p.principal_id, p.principal_type, p.status
       FROM support_principals p
       JOIN external_identities x ON x.principal_id = p.principal_id
      WHERE x.provider='wordpress' AND x.external_subject=? LIMIT 1`,
  ).bind(assertion.sub).first<{principal_id:string;principal_type:string;status:string}>();
  if (legacyIdentity?.principal_type === "customer") {
    if (legacyIdentity.status !== "active") throw new HttpError(403, "support_identity_not_active", "This support account is not active.");
    const issued = await issueSessionFromAssertion(database, assertion, ttlSeconds, nowSeconds);
    return { principalId: issued.principalId, sessionToken: issued.token, expiresAt: issued.expiresAt, created: false };
  }

  let email: string | null;
  try { email = normalizeEmail(assertion.email); } catch { email = null; }
  if (!email) {
    throw new HttpError(403, "wordpress_email_required", "Add a valid email address to your WordPress profile before opening HelpCenter.");
  }

  // Do not accidentally create a customer principal for a person who was invited
  // as staff but has not yet completed the single-use invitation activation flow.
  const pendingStaffInvitation = await database.prepare(
    `SELECT invitation_id FROM support_staff_invitations
      WHERE email_normalized=? AND accepted_at IS NULL AND revoked_at IS NULL AND expires_at>?
      LIMIT 1`,
  ).bind(email, nowSeconds).first<{ invitation_id: string }>();
  if (pendingStaffInvitation) {
    throw new HttpError(409, "staff_invitation_pending", "This email has a pending staff invitation. Activate that invitation before opening a customer account.");
  }

  const principalId = crypto.randomUUID();
  const sessionId = crypto.randomUUID();
  const sessionToken = randomToken();
  const tokenHash = await sha256(sessionToken);
  const createdAt = new Date(nowSeconds * 1000).toISOString();
  const expiresAt = nowSeconds + ttlSeconds;

  try {
    const results = await database.batch([
      database.prepare(`INSERT INTO support_principals
        (principal_id,principal_type,status,display_name,email_normalized,created_at,updated_at)
        VALUES (?,'customer','active',?,?,?,?)`)
        .bind(principalId, assertion.name?.trim().slice(0,160) || null, email, createdAt, createdAt),
      database.prepare(`INSERT INTO external_identities
        (identity_id,principal_id,provider,external_subject,created_at)
        VALUES (?,?,'wordpress_customer',?,?)`)
        .bind(crypto.randomUUID(), principalId, assertion.sub, createdAt),
      database.prepare(`INSERT INTO principal_roles
        (assignment_id,principal_id,role,granted_by_principal_id,granted_at)
        VALUES (?,?,'customer',NULL,?)`)
        .bind(crypto.randomUUID(), principalId, createdAt),
      database.prepare(`INSERT INTO wp_assertion_nonces
        (issuer,nonce,expires_at,consumed_at) VALUES (?,?,?,?)`)
        .bind(assertion.iss, assertion.nonce, assertion.exp, nowSeconds),
      database.prepare(`INSERT INTO support_sessions
        (session_id,token_hash,principal_id,issued_at,expires_at,revoked_at,last_seen_at)
        VALUES (?,?,?,?,?,NULL,?)`)
        .bind(sessionId, tokenHash, principalId, nowSeconds, expiresAt, nowSeconds),
    ]);
    if (results.some(result => !result.success || result.meta?.changes !== 1)) {
      throw new Error("Customer identity exchange transaction did not complete.");
    }
  } catch (error) {
    const message = error instanceof Error ? error.message.toLowerCase() : "";
    if (/unique|constraint|primary key/.test(message)) {
      const linked = await database.prepare(
        `SELECT principal_id FROM external_identities
          WHERE provider='wordpress_customer' AND external_subject=? LIMIT 1`,
      ).bind(assertion.sub).first<{principal_id:string}>();
      if (linked) {
        return issueCustomerSession(database, linked.principal_id, assertion, ttlSeconds, nowSeconds);
      }
      throw new HttpError(401, "identity_assertion_replayed", "The identity assertion has already been used.");
    }
    if (error instanceof HttpError) throw error;
    throw new HttpError(503, "customer_identity_exchange_failed", "A HelpCenter customer session could not be created.");
  }

  return { principalId, sessionToken, expiresAt, created: true };
}
