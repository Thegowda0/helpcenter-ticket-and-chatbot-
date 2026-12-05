import { dbFirst, dbRun } from "../db/client";
import type { D1Value } from "../db/client";
import type { SupportPrincipal, SupportRole, WordPressIdentity } from "./types";
import { normalizeWordPressUserId } from "./types";

export async function findPrincipalByWordPressUserId(
  database: D1Database,
  wordpressUserId: string | number,
): Promise<SupportPrincipal | null> {
  const subject = normalizeWordPressUserId(wordpressUserId);
  return dbFirst<SupportPrincipal>(
    database,
    `SELECT p.principal_id, p.principal_type, p.status, p.display_name,
            p.email_normalized, p.created_at, p.updated_at
       FROM support_principals p
       JOIN external_identities x ON x.principal_id = p.principal_id
      WHERE x.provider = 'wordpress' AND x.external_subject = ?
      LIMIT 1`,
    [subject],
  );
}

/** Links an already-created principal to a verified WP identity; never reassigns a conflict. */
export async function linkWordPressIdentity(
  database: D1Database,
  principalId: string,
  wordpressUserId: string | number,
): Promise<WordPressIdentity> {
  const subject = normalizeWordPressUserId(wordpressUserId);
  const identityId = crypto.randomUUID();
  const createdAt = new Date().toISOString();

  await dbRun(
    database,
    `INSERT INTO external_identities
       (identity_id, principal_id, provider, external_subject, created_at)
     VALUES (?, ?, 'wordpress', ?, ?)
     ON CONFLICT (provider, external_subject) DO NOTHING`,
    [identityId, principalId, subject, createdAt],
  );

  const identity = await dbFirst<WordPressIdentity>(
    database,
    `SELECT identity_id, principal_id, provider, external_subject, created_at
       FROM external_identities
      WHERE provider = 'wordpress' AND external_subject = ?
      LIMIT 1`,
    [subject],
  );

  if (!identity || identity.principal_id !== principalId) {
    throw new Error("WordPress identity is already linked to another support principal or principal does not exist.");
  }
  return identity;
}

export async function grantSupportRole(
  database: D1Database,
  principalId: string,
  role: SupportRole,
  grantedByPrincipalId: string,
): Promise<void> {
  const allowed: readonly SupportRole[] = ["customer", "agent", "supervisor", "admin"];
  if (!allowed.includes(role)) throw new Error("Unsupported support role.");

  await dbRun(
    database,
    `INSERT INTO principal_roles
       (assignment_id, principal_id, role, granted_by_principal_id, granted_at)
     VALUES (?, ?, ?, ?, ?)
     ON CONFLICT DO NOTHING`,
    [crypto.randomUUID(), principalId, role, grantedByPrincipalId, new Date().toISOString()] as D1Value[],
  );
}
