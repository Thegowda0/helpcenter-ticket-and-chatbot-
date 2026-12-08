import { HttpError } from "../http/errors";
import { normalizeEmail, type SupportRole } from "../identity/types";
import type { WordPressAssertion } from "./assertion";

export interface IssuedSupportSession {
  sessionId: string;
  token: string;
  expiresAt: number;
  principalId: string;
}

export interface AuthenticatedSession {
  session_id: string;
  principal_id: string;
  principal_type: "customer" | "agent" | "admin" | "service";
  status: "pending" | "active" | "suspended" | "closed";
  expires_at: number;
  roles: SupportRole[];
}

function unauthorized(): HttpError {
  return new HttpError(401, "invalid_support_session", "The support session is invalid or expired.");
}

async function sha256(value: string): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value)));
  return Array.from(digest, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function randomToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");
}

/**
 * Consumes a verified assertion and creates its session in one D1 batch.
 * A unique (issuer, nonce) constraint makes concurrent replay attempts fail closed.
 */
export async function issueSessionFromAssertion(
  database: D1Database,
  assertion: WordPressAssertion,
  ttlSeconds = 3600,
  nowSeconds = Math.floor(Date.now() / 1000),
): Promise<IssuedSupportSession> {
  if (!Number.isSafeInteger(ttlSeconds) || ttlSeconds < 300 || ttlSeconds > 86400) {
    throw new HttpError(503, "invalid_session_configuration", "The support session configuration is invalid.");
  }

  const existing = await database.prepare(
    `SELECT p.principal_id, p.status
       FROM support_principals p
       JOIN external_identities x ON x.principal_id = p.principal_id
      WHERE x.provider = 'wordpress' AND x.external_subject = ? LIMIT 1`,
  ).bind(assertion.sub).first<{ principal_id: string; status: string }>();

  if (!existing || existing.status !== "active") {
    throw new HttpError(403, "support_identity_not_active", "The support identity is not active.");
  }

  const token = randomToken();
  const tokenHash = await sha256(token);
  const sessionId = crypto.randomUUID();
  const expiresAt = nowSeconds + ttlSeconds;

  try {
    const results = await database.batch([
      database.prepare(
        "INSERT INTO wp_assertion_nonces (issuer, nonce, expires_at, consumed_at) VALUES (?, ?, ?, ?)",
      ).bind(assertion.iss, assertion.nonce, assertion.exp, nowSeconds),
      database.prepare(
        `INSERT INTO support_sessions
          (session_id, token_hash, principal_id, issued_at, expires_at, revoked_at, last_seen_at)
         VALUES (?, ?, ?, ?, ?, NULL, ?)`,
      ).bind(sessionId, tokenHash, existing.principal_id, nowSeconds, expiresAt, nowSeconds),
    ]);
    if (results.some((result) => !result.success)) throw new Error("D1 authentication batch failed");
  } catch (error) {
    const message = error instanceof Error ? error.message.toLowerCase() : "";
    if (/unique|constraint|primary key/.test(message)) {
      throw new HttpError(401, "identity_assertion_replayed", "The identity assertion has already been used.");
    }
    throw new HttpError(503, "identity_session_unavailable", "A support session could not be created.");
  }

  return { sessionId, token, expiresAt, principalId: existing.principal_id };
}

export async function authenticateSupportSession(
  database: D1Database,
  token: string,
  nowSeconds = Math.floor(Date.now() / 1000),
): Promise<AuthenticatedSession> {
  if (!/^[A-Za-z0-9_-]{40,64}$/.test(token)) throw unauthorized();
  const tokenHash = await sha256(token);
  // Resolve the session and its active authorization roles in one D1 read.
  // The previous implementation performed a second sequential query in the
  // route layer, adding a database round-trip to every authenticated API call.
  const session = await database.prepare(
    `SELECT s.session_id, s.principal_id, s.expires_at,
            p.principal_type, p.status,
            COALESCE((
              SELECT json_group_array(role)
                FROM (
                  SELECT r.role
                    FROM principal_roles r
                   WHERE r.principal_id = p.principal_id
                     AND r.revoked_at IS NULL
                     AND r.role IN ('customer', 'agent', 'supervisor', 'admin')
                   ORDER BY r.role ASC
                )
            ), '[]') AS roles_json
       FROM support_sessions s
       JOIN support_principals p ON p.principal_id = s.principal_id
      WHERE s.token_hash = ? AND s.revoked_at IS NULL AND s.expires_at > ?
      LIMIT 1`,
  ).bind(tokenHash, nowSeconds).first<Omit<AuthenticatedSession, "roles"> & { roles_json: string }>();

  if (!session || session.status !== "active") throw unauthorized();
  let roles: SupportRole[];
  try {
    const parsed: unknown = JSON.parse(session.roles_json);
    if (!Array.isArray(parsed)) throw new Error("Invalid role payload");
    roles = parsed.filter((role): role is SupportRole =>
      role === "customer" || role === "agent" || role === "supervisor" || role === "admin");
  } catch {
    throw new HttpError(503, "authorization_unavailable", "Permissions could not be verified.");
  }
  return {
    session_id: session.session_id,
    principal_id: session.principal_id,
    principal_type: session.principal_type,
    status: session.status,
    expires_at: session.expires_at,
    roles,
  };
}

export async function revokeSupportSession(
  database: D1Database,
  sessionId: string,
  nowSeconds = Math.floor(Date.now() / 1000),
): Promise<void> {
  const result = await database.prepare(
    "UPDATE support_sessions SET revoked_at = ? WHERE session_id = ? AND revoked_at IS NULL",
  ).bind(nowSeconds, sessionId).run();
  if (!result.success) throw new HttpError(503, "session_revocation_failed", "The support session could not be revoked.");
}

export async function revokeSupportSessionAndDevicePush(
  database: D1Database,
  session: Pick<AuthenticatedSession, "session_id" | "principal_id">,
  endpoint?: string,
  nowSeconds = Math.floor(Date.now() / 1000),
): Promise<{ pushRevoked: boolean }> {
  if (endpoint !== undefined && (typeof endpoint !== "string" || endpoint.length > 2048)) {
    throw new HttpError(400, "invalid_push_endpoint", "The browser push endpoint is invalid.");
  }
  const revokedAt = new Date(nowSeconds * 1000).toISOString();
  const statements = [];
  if (endpoint) {
    statements.push(database.prepare(
      "UPDATE support_push_subscriptions SET revoked_at = ?, updated_at = ? WHERE principal_id = ? AND endpoint = ? AND revoked_at IS NULL",
    ).bind(revokedAt, revokedAt, session.principal_id, endpoint));
  }
  statements.push(database.prepare(
    "UPDATE support_sessions SET revoked_at = ? WHERE session_id = ? AND revoked_at IS NULL",
  ).bind(nowSeconds, session.session_id));
  const results = await database.batch(statements);
  if (results.some(result => !result.success)) {
    throw new HttpError(503, "session_revocation_failed", "The support session and device could not be securely signed out.");
  }
  return { pushRevoked: Boolean(endpoint && (results[0]?.meta?.changes ?? 0) > 0) };
}

export async function normalizeAssertionProfile(assertion: WordPressAssertion): Promise<{
  email: string | null;
  displayName: string | null;
}> {
  try {
    return {
      email: normalizeEmail(assertion.email),
      displayName: assertion.name?.trim().slice(0, 160) || null,
    };
  } catch {
    throw new HttpError(401, "invalid_identity_assertion", "The identity assertion is invalid or expired.");
  }
}
