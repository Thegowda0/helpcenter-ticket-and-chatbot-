import { HttpError } from "../http/errors";
import { normalizeEmail, type SupportRole } from "../identity/types";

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
