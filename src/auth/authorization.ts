import { HttpError } from "../http/errors";
import type { SupportRole } from "../identity/types";
import type { AuthenticatedSession } from "./sessions";

export interface AuthorizationContext {
  principalId: string;
  principalType: "customer" | "agent" | "admin" | "service";
  roles: SupportRole[];
}

const VALID_ROLES: readonly SupportRole[] = ["customer", "agent", "supervisor", "admin"];

/** Roles are always read from D1; assertion claims and client-supplied roles are never consulted. */
export async function loadAuthorizationContext(
  database: D1Database,
  session: AuthenticatedSession,
): Promise<AuthorizationContext> {
  const rows = await database.prepare(
    `SELECT role FROM principal_roles
      WHERE principal_id = ? AND revoked_at IS NULL
      ORDER BY role ASC`,
  ).bind(session.principal_id).all<{ role: string }>();

  if (!rows.success) {
    throw new HttpError(503, "authorization_unavailable", "Permissions could not be verified.");
  }

  const roles = rows.results
    .map((row) => row.role)
    .filter((role): role is SupportRole => VALID_ROLES.includes(role as SupportRole));

  return {
    principalId: session.principal_id,
    principalType: session.principal_type,
    roles,
  };
}

export function requireAnyRole(
  context: AuthorizationContext,
  allowedRoles: readonly SupportRole[],
): void {
  if (!allowedRoles.length || !allowedRoles.every((role) => VALID_ROLES.includes(role))) {
    throw new Error("Authorization policy must contain at least one valid role.");
  }
  if (!context.roles.some((role) => allowedRoles.includes(role))) {
    throw new HttpError(403, "insufficient_permissions", "You do not have permission to perform this action.");
  }
}

export function requirePrincipalType(
  context: AuthorizationContext,
  allowedTypes: readonly AuthorizationContext["principalType"][],
): void {
  if (!allowedTypes.includes(context.principalType)) {
    throw new HttpError(403, "principal_type_not_allowed", "This account type cannot access this resource.");
  }
}
