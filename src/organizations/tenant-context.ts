import { HttpError } from "../http/errors";

export type OrganizationRole = "owner" | "admin" | "agent" | "customer";

export interface ActiveOrganizationContext {
  organizationId: string;
  role: OrganizationRole;
}

/**
 * Resolve the organization selected by this authenticated session and verify
 * current membership on every request. A stored session selection is not an
 * authorization grant: suspended memberships and organizations fail closed.
 */
export async function requireActiveOrganizationContext(
  database: D1Database,
  input: { sessionId: string; principalId: string; activeOrganizationId: string | null },
): Promise<ActiveOrganizationContext> {
  if (!input.activeOrganizationId) {
    throw new HttpError(409, "active_organization_required", "Select an active organization before accessing organization data.");
  }
  const membership = await database.prepare(`SELECT m.role
    FROM support_sessions s
    JOIN support_organization_memberships m
      ON m.organization_id=s.active_organization_id AND m.principal_id=s.principal_id
    JOIN support_organizations o ON o.organization_id=m.organization_id
    JOIN support_principals p ON p.principal_id=m.principal_id
    WHERE s.session_id=? AND s.principal_id=? AND s.active_organization_id=?
      AND s.revoked_at IS NULL AND s.expires_at>?
      AND m.status='active' AND o.status='active' AND p.status='active'
      AND (
        (m.role='customer' AND p.principal_type='customer')
        OR (
          m.role IN ('owner','admin','agent')
          AND p.principal_type IN ('agent','admin')
          AND EXISTS (
            SELECT 1 FROM principal_roles r
             WHERE r.principal_id=p.principal_id AND r.revoked_at IS NULL
               AND r.role IN ('agent','supervisor','admin')
          )
        )
      )
    LIMIT 1`)
    .bind(input.sessionId, input.principalId, input.activeOrganizationId, Math.floor(Date.now()/1000))
    .first<{ role: OrganizationRole }>();
  if (!membership) {
    throw new HttpError(403, "active_organization_membership_required", "You are not an active member of the selected organization.");
  }
  return { organizationId: input.activeOrganizationId, role: membership.role };
}

/** Ensure an organization-owned record is only addressed within the active tenant. */
export async function requireOrganizationTicket(
  database: D1Database,
  organizationId: string,
  ticketId: string,
): Promise<void> {
  const ticket = await database.prepare(
    "SELECT 1 AS found FROM support_tickets WHERE ticket_id=? AND organization_id=? LIMIT 1",
  ).bind(ticketId, organizationId).first<{ found: number }>();
  if (!ticket) throw new HttpError(404, "ticket_not_found", "The ticket was not found.");
}

/** Ensure a conversation belongs to the active tenant, including AI-only conversations. */
export async function requireOrganizationConversation(
  database: D1Database,
  organizationId: string,
  conversationId: string,
): Promise<void> {
  const conversation = await database.prepare(`SELECT 1 AS found
    FROM support_conversations c
    WHERE c.conversation_id=? AND c.organization_id=?
      AND NOT EXISTS (
        SELECT 1 FROM support_tickets t
        WHERE (t.human_conversation_id=c.conversation_id OR t.origin_ai_conversation_id=c.conversation_id)
          AND (t.organization_id IS NULL OR t.organization_id<>?)
      )
    LIMIT 1`).bind(conversationId, organizationId, organizationId).first<{ found: number }>();
  if (!conversation) throw new HttpError(404, "conversation_not_found", "The conversation was not found.");
}

/** Legacy URLs may address only records that have not been assigned to a tenant. */
export async function requireLegacyConversation(database: D1Database, conversationId: string): Promise<void> {
  const row = await database.prepare("SELECT 1 AS found FROM support_conversations WHERE conversation_id=? AND organization_id IS NULL LIMIT 1")
    .bind(conversationId).first<{ found: number }>();
  if (!row) throw new HttpError(404, "conversation_not_found", "The conversation was not found.");
}

/** Keep tenant-owned tickets out of legacy unscoped mutation and detail endpoints. */
export async function requireLegacyTicket(database: D1Database, ticketId: string): Promise<void> {
  const row = await database.prepare("SELECT 1 AS found FROM support_tickets WHERE ticket_id=? AND organization_id IS NULL LIMIT 1")
    .bind(ticketId).first<{ found: number }>();
  if (!row) throw new HttpError(404, "ticket_not_found", "The ticket was not found.");
}


/** Ensure an assignment target is active staff inside the same active tenant. */
export async function requireOrganizationAssignableStaff(
  database: D1Database,
  organizationId: string,
  principalId: string,
): Promise<void> {
  const staff = await database.prepare(`SELECT p.principal_id
    FROM support_organization_memberships m
    JOIN support_organizations o ON o.organization_id=m.organization_id
    JOIN support_principals p ON p.principal_id=m.principal_id
    WHERE m.organization_id=? AND m.principal_id=?
      AND m.role IN ('owner','admin','agent') AND m.status='active'
      AND o.status='active' AND p.status='active'
      AND p.principal_type IN ('agent','admin')
      AND EXISTS (
        SELECT 1 FROM principal_roles r
        WHERE r.principal_id=p.principal_id AND r.revoked_at IS NULL
          AND r.role IN ('agent','supervisor','admin')
      )
    LIMIT 1`).bind(organizationId, principalId).first<{ principal_id: string }>();
  if (!staff) {
    throw new HttpError(400, "organization_assignment_target_invalid", "The selected assignee is not active staff in this organization.");
  }
}
