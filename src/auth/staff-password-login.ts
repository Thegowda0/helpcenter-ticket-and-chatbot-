import { HttpError } from "../http/errors";
import { normalizeEmail } from "../identity/types";
import { createSecureToken, sha256Hex, verifyStaffPassword } from "./passwords";

interface CredentialRow {
  principal_id: string;
  principal_type: "agent" | "admin";
  password_salt: string;
  password_hash: string;
  password_iterations: number;
}

export async function authenticateStaffPassword(
  database: D1Database,
  input: { email: string; password: string; clientAddress: string | null },
  options: { nowSeconds?: number; sessionTtlSeconds?: number } = {},
): Promise<{ principalId: string; principalType: "agent" | "admin"; roles: string[]; token: string; expiresAt: number }> {
  const now = options.nowSeconds ?? Math.floor(Date.now() / 1000);
  const ttl = options.sessionTtlSeconds ?? 3600;
  if (!Number.isSafeInteger(ttl) || ttl < 300 || ttl > 86400) {
    throw new HttpError(503, "invalid_session_configuration", "The support session configuration is invalid.");
  }
  let email: string | null;
  try { email = normalizeEmail(input.email); } catch { email = null; }
  if (!email || typeof input.password !== "string" || input.password.length > 128) {
    throw new HttpError(401, "invalid_staff_credentials", "The email or password is incorrect.");
  }

  const throttleKey = await sha256Hex(email + "|" + (input.clientAddress || "unknown"));
  const nowIso = new Date(now * 1000).toISOString();
  const windowStart = now - 900;
  const throttleWrite = await database.prepare(`INSERT INTO support_staff_login_throttles
    (throttle_key,window_started_at,attempts,updated_at) VALUES (?,?,1,?)
    ON CONFLICT(throttle_key) DO UPDATE SET
      attempts=CASE WHEN support_staff_login_throttles.window_started_at<=? THEN 1 ELSE support_staff_login_throttles.attempts+1 END,
      window_started_at=CASE WHEN support_staff_login_throttles.window_started_at<=? THEN excluded.window_started_at ELSE support_staff_login_throttles.window_started_at END,
      updated_at=excluded.updated_at`)
    .bind(throttleKey,now,nowIso,windowStart,windowStart).run();
  if (!throttleWrite.success) throw new HttpError(503, "login_throttle_unavailable", "Sign-in is temporarily unavailable.");
  const throttle = await database.prepare("SELECT attempts,window_started_at FROM support_staff_login_throttles WHERE throttle_key=?")
    .bind(throttleKey).first<{ attempts: number; window_started_at: number }>();
  if (!throttle || throttle.attempts > 8) {
    throw new HttpError(429, "staff_login_rate_limited", "Too many sign-in attempts. Wait 15 minutes and try again.");
  }

  const credential = await database.prepare(`SELECT p.principal_id,p.principal_type,c.password_salt,c.password_hash,c.password_iterations
    FROM support_principals p
    JOIN support_staff_credentials c ON c.principal_id=p.principal_id
    JOIN principal_roles r ON r.principal_id=p.principal_id AND r.revoked_at IS NULL
    WHERE p.email_normalized=? AND p.status='active'
      AND p.principal_type IN ('agent','admin')
      AND r.role IN ('agent','supervisor','admin')
    LIMIT 1`).bind(email).first<CredentialRow>();
  const salt = credential?.password_salt ?? "AAAAAAAAAAAAAAAAAAAAAA";
  const hash = credential?.password_hash ?? "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
  const iterations = credential?.password_iterations ?? 310000;
  const valid = await verifyStaffPassword(input.password,salt,hash,iterations);
  if (!credential || !valid) {
    throw new HttpError(401, "invalid_staff_credentials", "The email or password is incorrect.");
  }

  const roleRows = await database.prepare("SELECT role FROM principal_roles WHERE principal_id=? AND revoked_at IS NULL ORDER BY role")
    .bind(credential.principal_id).all<{ role: string }>();
  if (!roleRows.success || !roleRows.results.some(row => ["agent","supervisor","admin"].includes(row.role))) {
    throw new HttpError(403, "staff_identity_not_active", "This account does not have an active staff role.");
  }

  const token = createSecureToken();
  const tokenHash = await sha256Hex(token);
  const expiresAt = now + ttl;
  const inserted = await database.prepare(`INSERT INTO support_sessions
    (session_id,token_hash,principal_id,issued_at,expires_at,revoked_at,last_seen_at)
    VALUES (?,?,?,?,?,NULL,?)`)
    .bind(crypto.randomUUID(),tokenHash,credential.principal_id,now,expiresAt,now).run();
  if (!inserted.success || inserted.meta.changes !== 1) {
    throw new HttpError(503, "staff_session_create_failed", "A secure staff session could not be created.");
  }
  await database.prepare("DELETE FROM support_staff_login_throttles WHERE throttle_key=?").bind(throttleKey).run();
  return { principalId: credential.principal_id, principalType: credential.principal_type,
    roles: roleRows.results.map(row => row.role), token, expiresAt };
}
