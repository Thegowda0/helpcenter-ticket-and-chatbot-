import { HttpError } from "../http/errors";
import type { SupportRole } from "../identity/types";

const STAFF_ROLES: readonly SupportRole[] = ["agent", "supervisor", "admin"];

export async function listAdminAgents(database: D1Database) {
  const result = await database.prepare(`
    SELECT p.principal_id AS principalId,
      COALESCE(NULLIF(p.display_name, ''), 'Unnamed agent') AS displayName,
      p.email_normalized AS email, p.status AS status,
      (SELECT pr.role FROM principal_roles pr
        WHERE pr.principal_id = p.principal_id AND pr.revoked_at IS NULL
          AND pr.role IN ('agent', 'supervisor', 'admin')
        ORDER BY CASE pr.role WHEN 'admin' THEN 1 WHEN 'supervisor' THEN 2 ELSE 3 END
        LIMIT 1) AS role,
      COALESCE((SELECT s.max_active_tickets FROM support_agent_ticket_settings s
        WHERE s.principal_id = p.principal_id), 1) AS maxActiveTickets,
      p.created_at AS createdAt, p.updated_at AS updatedAt
    FROM support_principals p
    WHERE p.principal_type IN ('agent', 'admin')
      AND EXISTS (SELECT 1 FROM principal_roles pr
        WHERE pr.principal_id = p.principal_id AND pr.revoked_at IS NULL
          AND pr.role IN ('agent', 'supervisor', 'admin'))
    ORDER BY p.status ASC, displayName COLLATE NOCASE ASC LIMIT 300
  `).all();
  if (!result.success) throw new HttpError(503, "agent_list_unavailable", "Agent accounts could not be loaded.");
  return result.results;
}

export async function updateAdminAgent(
  database: D1Database,
  input: {
    targetPrincipalId: string;
    actorPrincipalId: string;
    role: SupportRole;
    status: "active" | "suspended";
    maxActiveTickets?: number;
  },
): Promise<void> {
  if (!STAFF_ROLES.includes(input.role) ||
      !["active", "suspended"].includes(input.status) ||
      !/^[A-Za-z0-9._:-]{1,128}$/.test(input.targetPrincipalId)) {
    throw new HttpError(400, "invalid_agent_update", "Choose a valid staff role and account status.");
  }
  if (input.maxActiveTickets !== undefined &&
      (!Number.isInteger(input.maxActiveTickets) || input.maxActiveTickets < 1 || input.maxActiveTickets > 100)) {
    throw new HttpError(400, "invalid_agent_ticket_capacity", "Maximum active tickets must be a whole number between 1 and 100.");
  }
  if (input.targetPrincipalId === input.actorPrincipalId && input.status !== "active") {
    throw new HttpError(409, "cannot_suspend_self", "You cannot suspend your own administrator account.");
  }

  const target = await database.prepare(`
    SELECT p.principal_id AS principalId, p.status,
      (SELECT pr.role FROM principal_roles pr
        WHERE pr.principal_id = p.principal_id AND pr.revoked_at IS NULL
          AND pr.role IN ('agent', 'supervisor', 'admin')
        ORDER BY CASE pr.role WHEN 'admin' THEN 1 WHEN 'supervisor' THEN 2 ELSE 3 END
        LIMIT 1) AS role
    FROM support_principals p
    WHERE p.principal_id = ? AND p.principal_type IN ('agent', 'admin') LIMIT 1
  `).bind(input.targetPrincipalId).first<{ principalId: string; status: string; role: string | null }>();
  if (!target || !target.role) throw new HttpError(404, "agent_not_found", "The support agent was not found.");

  const now = new Date().toISOString();
  const auditId = crypto.randomUUID();
  const removingActiveAdmin = target.role === "admin" && target.status === "active" &&
    (input.role !== "admin" || input.status !== "active");
  const gate = removingActiveAdmin ? " AND changes()=1" : "";
  const adminRemovalGuard = removingActiveAdmin
    ? " AND (SELECT COUNT(*) FROM support_principals p JOIN principal_roles pr ON pr.principal_id=p.principal_id AND pr.revoked_at IS NULL AND pr.role='admin' WHERE p.status='active' AND p.principal_type IN ('agent','admin')) > 1"
    : "";
  const statements: D1PreparedStatement[] = [
    database.prepare(
      "UPDATE principal_roles SET revoked_at=? WHERE principal_id=? AND revoked_at IS NULL AND role IN ('agent','supervisor','admin')" + adminRemovalGuard,
    ).bind(now, input.targetPrincipalId),
    database.prepare(
      "UPDATE support_principals SET status=?,updated_at=? WHERE principal_id=? AND principal_type IN ('agent','admin')" + gate,
    ).bind(input.status, now, input.targetPrincipalId),
    database.prepare(
      "INSERT INTO principal_roles (assignment_id,principal_id,role,granted_by_principal_id,granted_at,revoked_at) SELECT ?,?,?,?,?,NULL WHERE EXISTS (SELECT 1 FROM support_principals WHERE principal_id=?)" + gate,
    ).bind(crypto.randomUUID(), input.targetPrincipalId, input.role, input.actorPrincipalId, now, input.targetPrincipalId),
    database.prepare(
      "INSERT INTO support_audit_events (audit_event_id,actor_principal_id,target_type,target_id,action,details_json,created_at) SELECT ?,?,'principal',?,'admin.agent_updated',?,? WHERE EXISTS (SELECT 1 FROM support_principals WHERE principal_id=?)" + gate,
    ).bind(auditId, input.actorPrincipalId, input.targetPrincipalId,
      JSON.stringify({ role: input.role, status: input.status, ...(input.maxActiveTickets === undefined ? {} : { maxActiveTickets: input.maxActiveTickets }) }),
      now, input.targetPrincipalId),
  ];

  if (input.maxActiveTickets !== undefined) {
    statements.push(database.prepare(`
      INSERT INTO support_agent_ticket_settings
        (principal_id,max_active_tickets,updated_by_principal_id,updated_at)
      SELECT ?,?,?,?
       WHERE EXISTS (SELECT 1 FROM support_audit_events WHERE audit_event_id=?)
      ON CONFLICT(principal_id) DO UPDATE SET
        max_active_tickets=excluded.max_active_tickets,
        updated_by_principal_id=excluded.updated_by_principal_id,
        updated_at=excluded.updated_at
    `).bind(input.targetPrincipalId, input.maxActiveTickets, input.actorPrincipalId, now, auditId));
  }

  if (input.status === "suspended") {
    statements.push(database.prepare(
      "UPDATE support_sessions SET revoked_at=? WHERE principal_id=? AND revoked_at IS NULL" + gate,
    ).bind(Math.floor(Date.now() / 1000), input.targetPrincipalId));
  }

  const results = await database.batch(statements);
  if (removingActiveAdmin && Number(results[0]?.meta?.changes ?? 0) !== 1) {
    throw new HttpError(409, "last_admin_protected", "At least one active administrator must remain.");
  }
  if (results.some(result => !result.success)) {
    throw new HttpError(503, "agent_update_failed", "The agent account could not be updated.");
  }
}
