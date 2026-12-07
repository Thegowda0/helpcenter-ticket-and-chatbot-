import { HttpError } from "../http/errors";
import { normalizeEmail } from "../identity/types";

export interface OrganizationSummary {
  organizationId: string;
  slug: string;
  name: string;
  status: "active" | "suspended" | "closed";
  createdAt: string;
  memberCount: number;
}

export function normalizeOrganizationSlug(value: unknown): string {
  if (typeof value !== "string") throw new HttpError(400, "organization_slug_invalid", "Use a valid organization URL slug.");
  const slug = value.trim().toLowerCase();
  if (!/^[a-z0-9](?:[a-z0-9]|-(?=[a-z0-9])){1,61}[a-z0-9]$/.test(slug)) {
    throw new HttpError(400, "organization_slug_invalid", "The organization slug must be 3–63 characters and use lowercase letters, numbers and single hyphens.");
  }
  return slug;
}

function normalizeOrganizationName(value: unknown): string {
  if (typeof value !== "string") throw new HttpError(400, "organization_name_invalid", "Enter an organization name.");
  const name = value.trim().replace(/\s+/g, " ");
  if (name.length < 2 || name.length > 160) {
    throw new HttpError(400, "organization_name_invalid", "The organization name must contain 2–160 characters.");
  }
  return name;
}

/** Creates an organization and its initial owner membership atomically. */
export async function createOrganization(
  database: D1Database,
  input: { slug: unknown; name: unknown; ownerPrincipalId: string; actorPrincipalId: string },
  now = new Date(),
): Promise<OrganizationSummary> {
  const slug = normalizeOrganizationSlug(input.slug);
  const name = normalizeOrganizationName(input.name);
  const organizationId = crypto.randomUUID();
  const createdAt = now.toISOString();
  try {
    const results = await database.batch([
      database.prepare(`INSERT INTO support_organizations
        (organization_id,slug,name,status,created_by_principal_id,created_at,updated_at)
        VALUES (?,?,?,'active',?,?,?)`)
        .bind(organizationId, slug, name, input.actorPrincipalId, createdAt, createdAt),
      database.prepare(`INSERT INTO support_organization_memberships
        (organization_id,principal_id,role,status,invited_by_principal_id,joined_at,created_at,updated_at)
        VALUES (?,?,'owner','active',?,?,?,?)`)
        .bind(organizationId, input.ownerPrincipalId, input.actorPrincipalId, createdAt, createdAt, createdAt),
      database.prepare(`INSERT INTO support_organization_audit_events
        (event_id,organization_id,actor_principal_id,event_type,target_principal_id,metadata_json,created_at)
        VALUES (?,?,?,'organization.created',?,'{}',?)`)
        .bind(crypto.randomUUID(), organizationId, input.actorPrincipalId, input.ownerPrincipalId, createdAt),
    ]);
    if (results.some(result => !result.success || result.meta?.changes !== 1)) {
      throw new Error("Organization creation batch did not complete.");
    }
  } catch (error) {
    const message = error instanceof Error ? error.message.toLowerCase() : "";
    if (/unique|constraint/.test(message)) {
      throw new HttpError(409, "organization_slug_conflict", "An organization with this slug already exists, or the owner membership is already present.");
    }
    if (error instanceof HttpError) throw error;
    throw new HttpError(503, "organization_create_failed", "The organization could not be created.");
  }
  return { organizationId, slug, name, status: "active", createdAt, memberCount: 1 };
}

export async function listOrganizations(database: D1Database, limit = 100): Promise<OrganizationSummary[]> {
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 200) {
    throw new HttpError(400, "organization_limit_invalid", "Organization page size must be between 1 and 200.");
  }
  const result = await database.prepare(`SELECT o.organization_id AS organizationId,
      o.slug,o.name,o.status,o.created_at AS createdAt,
      (SELECT COUNT(*) FROM support_organization_memberships m
        WHERE m.organization_id=o.organization_id AND m.status='active') AS memberCount
    FROM support_organizations o
    ORDER BY o.created_at DESC,o.organization_id ASC LIMIT ?`)
    .bind(limit).all<OrganizationSummary>();
  if (!result.success) throw new HttpError(503, "organization_list_failed", "Organizations could not be loaded.");
  return result.results;
}

export function normalizeOrganizationInvitationEmail(value: unknown): string {
  if (typeof value !== "string") throw new HttpError(400, "organization_invitation_email_invalid", "Enter a valid invitation email address.");
  try {
    const email = normalizeEmail(value);
    if (!email) throw new Error("missing email");
    return email;
  } catch {
    throw new HttpError(400, "organization_invitation_email_invalid", "Enter a valid invitation email address.");
  }
}
