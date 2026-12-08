import { HttpError } from "../http/errors";
import { normalizeEmail, type SupportRole } from "../identity/types";
import { hashStaffPassword, validateStaffPassword } from "../auth/passwords";

type StaffRole = Extract<SupportRole, "agent" | "supervisor" | "admin">;
const STAFF_ROLES: readonly StaffRole[] = ["agent", "supervisor", "admin"];

async function sha256(value: string): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value)));
  return Array.from(digest, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function makeToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");
}

export async function createStaffInvitation(
  database: D1Database,
  input: { email: string; displayName: string; role: StaffRole; actorPrincipalId: string },
  nowSeconds = Math.floor(Date.now() / 1000),
): Promise<{ invitationId: string; email: string; displayName: string; role: StaffRole; token: string; expiresAt: number }> {
  let email: string | null;
  try { email = normalizeEmail(input.email); } catch {
    throw new HttpError(400, "invalid_invitation_email", "Enter a valid staff email address.");
  }
  const displayName = input.displayName.trim().replace(/\s+/g, " ");
  if (!email || displayName.length < 2 || displayName.length > 160 || !STAFF_ROLES.includes(input.role)) {
    throw new HttpError(400, "invalid_invitation", "Provide a valid email, display name and staff role.");
  }

  const existing = await database.prepare(
    `SELECT p.principal_id FROM support_principals p
      JOIN principal_roles r ON r.principal_id=p.principal_id AND r.revoked_at IS NULL
     WHERE p.email_normalized=? AND p.status='active' AND r.role IN ('agent','supervisor','admin') LIMIT 1`,
  ).bind(email).first<{ principal_id: string }>();
  if (existing) throw new HttpError(409, "staff_email_already_active", "An active staff account already uses this email.");

  const pending = await database.prepare(
    `SELECT invitation_id FROM support_staff_invitations
      WHERE email_normalized=? AND accepted_at IS NULL AND revoked_at IS NULL AND expires_at>? LIMIT 1`,
  ).bind(email, nowSeconds).first<{ invitation_id: string }>();
  if (pending) throw new HttpError(409, "staff_invitation_pending", "An unexpired invitation already exists for this email.");

  const token = makeToken();
  const tokenHash = await sha256(token);
  const invitationId = crypto.randomUUID();
  const createdAt = new Date(nowSeconds * 1000).toISOString();
  const expiresAt = nowSeconds + 72 * 60 * 60;
  const result = await database.batch([
    database.prepare(`UPDATE support_staff_invitations SET revoked_at=? WHERE email_normalized=? AND accepted_at IS NULL AND revoked_at IS NULL AND expires_at<=?`).bind(nowSeconds,email,nowSeconds),
    database.prepare(`INSERT INTO support_staff_invitations
      (invitation_id,email_normalized,display_name,role,token_hash,created_by_principal_id,created_at,expires_at)
      VALUES (?,?,?,?,?,?,?,?)`).bind(invitationId,email,displayName,input.role,tokenHash,input.actorPrincipalId,createdAt,expiresAt),
    database.prepare(`INSERT INTO support_audit_events
      (audit_event_id,actor_principal_id,target_type,target_id,action,details_json,created_at)
      VALUES (?,?,?,?,?,?,?)`).bind(crypto.randomUUID(),input.actorPrincipalId,"staff_invitation",invitationId,"admin.staff_invitation_created",JSON.stringify({email,role:input.role,expiresAt}),createdAt),
  ]);
  if (result.some((item) => !item.success)) throw new HttpError(503, "staff_invitation_create_failed", "The staff invitation could not be created.");
  return { invitationId, email, displayName, role: input.role, token, expiresAt };
}

export async function listStaffInvitations(database: D1Database, nowSeconds = Math.floor(Date.now() / 1000)) {
  const result = await database.prepare(`SELECT invitation_id AS invitationId,email_normalized AS email,
    display_name AS displayName,role,created_at AS createdAt,expires_at AS expiresAt,
    accepted_at AS acceptedAt,revoked_at AS revokedAt,
    CASE WHEN accepted_at IS NOT NULL THEN 'accepted'
         WHEN revoked_at IS NOT NULL THEN 'revoked'
         WHEN expires_at<=? THEN 'expired' ELSE 'pending' END AS status
    FROM support_staff_invitations ORDER BY created_at DESC LIMIT 200`).bind(nowSeconds).all();
  if (!result.success) throw new HttpError(503, "staff_invitation_list_failed", "Staff invitations could not be loaded.");
  return result.results;
}

export async function revokeStaffInvitation(
  database: D1Database, invitationId: string, actorPrincipalId: string,
  nowSeconds = Math.floor(Date.now() / 1000),
): Promise<void> {
  if (!/^[A-Za-z0-9-]{20,64}$/.test(invitationId)) throw new HttpError(404, "staff_invitation_not_found", "The invitation was not found.");
  const revokedAt = nowSeconds;
  const result = await database.prepare(`UPDATE support_staff_invitations SET revoked_at=?
    WHERE invitation_id=? AND accepted_at IS NULL AND revoked_at IS NULL AND expires_at>?`)
    .bind(revokedAt, invitationId, nowSeconds).run();
  if (!result.success) throw new HttpError(503, "staff_invitation_revoke_failed", "The invitation could not be revoked.");
  if (result.meta.changes !== 1) throw new HttpError(409, "staff_invitation_not_revocable", "The invitation is already used, expired, revoked or unavailable.");
  await database.prepare(`INSERT INTO support_audit_events
    (audit_event_id,actor_principal_id,target_type,target_id,action,details_json,created_at)
    VALUES (?,?,?,?,?,?,?)`).bind(crypto.randomUUID(),actorPrincipalId,"staff_invitation",invitationId,"admin.staff_invitation_revoked","{}",new Date(nowSeconds*1000).toISOString()).run();
}

export async function acceptStaffInvitation(
  database: D1Database,
  input: { token: string; assertion: { iss: string; sub: string; nonce: string; exp: number; email?: string | null; email_verified?: boolean; name?: string | null } },
  nowSeconds = Math.floor(Date.now() / 1000),
): Promise<{ principalId: string; sessionToken: string; expiresAt: number; role: StaffRole }> {
  let email: string | null;
  try { email = normalizeEmail(input.assertion.email); } catch { email = null; }
  if (!email || input.assertion.email_verified !== true || !/^[A-Za-z0-9_-]{40,64}$/.test(input.token)) {
    throw new HttpError(401, "invalid_staff_invitation", "The invitation is invalid, expired or does not match this verified account.");
  }
  const tokenHash = await sha256(input.token);
  const claimId = crypto.randomUUID();
  const principalId = crypto.randomUUID();
  const sessionId = crypto.randomUUID();
  const sessionToken = makeToken();
  const sessionHash = await sha256(sessionToken);
  const createdAt = new Date(nowSeconds * 1000).toISOString();
  const sessionExpiresAt = nowSeconds + 3600;
  try {
    const results = await database.batch([
      database.prepare(`UPDATE support_staff_invitations SET accepted_at=?,claim_id=?
        WHERE token_hash=? AND email_normalized=? AND accepted_at IS NULL
          AND revoked_at IS NULL AND expires_at>?`)
        .bind(nowSeconds,claimId,tokenHash,email,nowSeconds),
      database.prepare(`INSERT INTO support_principals
        (principal_id,principal_type,status,display_name,email_normalized,created_at,updated_at)
        SELECT ?,CASE WHEN role='admin' THEN 'admin' ELSE 'agent' END,'active',
          display_name,email_normalized,?,?
        FROM support_staff_invitations WHERE claim_id=? AND accepted_at=?`)
        .bind(principalId,createdAt,createdAt,claimId,nowSeconds),
      database.prepare(`INSERT INTO external_identities
        (identity_id,principal_id,provider,external_subject,created_at)
        SELECT ?,?,'wordpress',?,? FROM support_staff_invitations
        WHERE claim_id=? AND accepted_at=?`)
        .bind(crypto.randomUUID(),principalId,input.assertion.sub,createdAt,claimId,nowSeconds),
      database.prepare(`INSERT INTO principal_roles
        (assignment_id,principal_id,role,granted_by_principal_id,granted_at)
        SELECT ?,?,role,created_by_principal_id,? FROM support_staff_invitations
        WHERE claim_id=? AND accepted_at=?`)
        .bind(crypto.randomUUID(),principalId,createdAt,claimId,nowSeconds),
      database.prepare(`INSERT INTO wp_assertion_nonces (issuer,nonce,expires_at,consumed_at)
        SELECT ?,?,?,? WHERE EXISTS (SELECT 1 FROM support_staff_invitations WHERE claim_id=? AND accepted_at=?)`)
        .bind(input.assertion.iss,input.assertion.nonce,input.assertion.exp,nowSeconds,claimId,nowSeconds),
      database.prepare(`INSERT INTO support_sessions
        (session_id,token_hash,principal_id,issued_at,expires_at,revoked_at,last_seen_at)
        SELECT ?,?,?,?, ?,NULL,? WHERE EXISTS
          (SELECT 1 FROM support_staff_invitations WHERE claim_id=? AND accepted_at=?)`)
        .bind(sessionId,sessionHash,principalId,nowSeconds,sessionExpiresAt,nowSeconds,claimId,nowSeconds),
      database.prepare(`INSERT INTO support_audit_events
        (audit_event_id,actor_principal_id,target_type,target_id,action,details_json,created_at)
        SELECT ?,?, 'principal',?,'staff.invitation_accepted',
          json_object('email',email_normalized,'role',role,'invitation_id',invitation_id),?
        FROM support_staff_invitations WHERE claim_id=? AND accepted_at=?`)
        .bind(crypto.randomUUID(),principalId,principalId,createdAt,claimId,nowSeconds),
    ]);
    if (results.some((item) => !item.success) || results.some((item) => item.meta.changes !== 1)) {
      throw new Error("Invitation activation transaction did not complete.");
    }
    const roleRow = await database.prepare("SELECT role FROM principal_roles WHERE principal_id=? AND revoked_at IS NULL ORDER BY granted_at DESC LIMIT 1")
      .bind(principalId).first<{ role: StaffRole }>();
    if (!roleRow) throw new Error("Activated staff role could not be verified.");
    return { principalId, sessionToken, expiresAt: sessionExpiresAt, role: roleRow.role };
  } catch {
    throw new HttpError(401, "invalid_staff_invitation", "The invitation is invalid, expired, already used or does not match this verified account.");
  }
}


/** Activates a one-time staff invitation and provisions a local password login. */
export async function acceptStaffInvitationWithPassword(
  database: D1Database,
  input: { token: string; password: string },
  nowSeconds = Math.floor(Date.now() / 1000),
): Promise<{ principalId: string; sessionToken: string; expiresAt: number; role: StaffRole }> {
  if (!/^[A-Za-z0-9_-]{40,64}$/.test(input.token)) {
    throw new HttpError(401, "invalid_staff_invitation", "The invitation is invalid, expired or already used.");
  }
  const tokenHash = await sha256(input.token);
  const invitation = await database.prepare(`SELECT invitation_id FROM support_staff_invitations
    WHERE token_hash=? AND accepted_at IS NULL AND revoked_at IS NULL AND expires_at>? LIMIT 1`)
    .bind(tokenHash,nowSeconds).first<{ invitation_id: string }>();
  if (!invitation) throw new HttpError(401, "invalid_staff_invitation", "The invitation is invalid, expired or already used.");
  validateStaffPassword(input.password);
  const password = await hashStaffPassword(input.password);
  const claimId = crypto.randomUUID();
  const principalId = crypto.randomUUID();
  const sessionId = crypto.randomUUID();
  const sessionToken = makeToken();
  const sessionHash = await sha256(sessionToken);
  const createdAt = new Date(nowSeconds * 1000).toISOString();
  const expiresAt = nowSeconds + 3600;
  try {
    const results = await database.batch([
      database.prepare(`UPDATE support_staff_invitations SET accepted_at=?,claim_id=?
        WHERE token_hash=? AND accepted_at IS NULL AND revoked_at IS NULL AND expires_at>?`)
        .bind(nowSeconds,claimId,tokenHash,nowSeconds),
      database.prepare(`INSERT INTO support_principals
        (principal_id,principal_type,status,display_name,email_normalized,created_at,updated_at)
        SELECT ?,CASE WHEN role='admin' THEN 'admin' ELSE 'agent' END,'active',
          display_name,email_normalized,?,?
        FROM support_staff_invitations WHERE claim_id=? AND accepted_at=?`)
        .bind(principalId,createdAt,createdAt,claimId,nowSeconds),
      database.prepare(`INSERT INTO principal_roles
        (assignment_id,principal_id,role,granted_by_principal_id,granted_at)
        SELECT ?,?,role,created_by_principal_id,? FROM support_staff_invitations
        WHERE claim_id=? AND accepted_at=?`)
        .bind(crypto.randomUUID(),principalId,createdAt,claimId,nowSeconds),
      database.prepare(`INSERT INTO support_staff_credentials
        (principal_id,password_salt,password_hash,password_iterations,created_at,updated_at)
        SELECT ?,?,?,?, ?,? WHERE EXISTS
          (SELECT 1 FROM support_staff_invitations WHERE claim_id=? AND accepted_at=?)`)
        .bind(principalId,password.salt,password.hash,password.iterations,createdAt,createdAt,claimId,nowSeconds),
      database.prepare(`INSERT INTO support_sessions
        (session_id,token_hash,principal_id,issued_at,expires_at,revoked_at,last_seen_at)
        SELECT ?,?,?,?, ?,NULL,? WHERE EXISTS
          (SELECT 1 FROM support_staff_invitations WHERE claim_id=? AND accepted_at=?)`)
        .bind(sessionId,sessionHash,principalId,nowSeconds,expiresAt,nowSeconds,claimId,nowSeconds),
      database.prepare(`INSERT INTO support_audit_events
        (audit_event_id,actor_principal_id,target_type,target_id,action,details_json,created_at)
        SELECT ?,?, 'principal',?,'staff.password_invitation_accepted',
          json_object('email',email_normalized,'role',role,'invitation_id',invitation_id),?
        FROM support_staff_invitations WHERE claim_id=? AND accepted_at=?`)
        .bind(crypto.randomUUID(),principalId,principalId,createdAt,claimId,nowSeconds),
    ]);
    if (results.some((item) => !item.success) || results.some((item) => item.meta.changes !== 1)) {
      throw new Error("Staff password activation transaction did not complete.");
    }
    const roleRow = await database.prepare("SELECT role FROM principal_roles WHERE principal_id=? AND revoked_at IS NULL LIMIT 1")
      .bind(principalId).first<{ role: StaffRole }>();
    if (!roleRow) throw new Error("Activated staff role could not be verified.");
    return { principalId, sessionToken, expiresAt, role: roleRow.role };
  } catch {
    throw new HttpError(401, "invalid_staff_invitation", "The invitation is invalid, expired, already used or unavailable.");
  }
}
