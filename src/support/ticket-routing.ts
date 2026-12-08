import { HttpError } from "../http/errors";
import { listSupervisorAgentPresence } from "./agent-presence";
import { assignSupportTicket, type TicketAssignment } from "./operations";

export interface TicketRoutingResult {
  status: "assigned" | "unassigned";
  assignedAgentPrincipalId: string | null;
  assignment: TicketAssignment | null;
}

/** Routes a newly-created, still-unassigned ticket to the least-loaded available agent. */
export async function routeWaitingSupportTicket(
  database: D1Database,
  ticketId: string,
  now = new Date(),
): Promise<TicketRoutingResult> {
  const ticket = await database.prepare(
    "SELECT assigned_agent_principal_id AS assignedAgentPrincipalId, status FROM support_tickets WHERE ticket_id=? AND organization_id IS NULL LIMIT 1",
  ).bind(ticketId).first<{assignedAgentPrincipalId:string|null;status:string}>();
  if (!ticket || ["closed","archived","converted"].includes(ticket.status)) {
    return { status: "unassigned", assignedAgentPrincipalId: null, assignment: null };
  }
  if (ticket.assignedAgentPrincipalId) {
    return { status: "assigned", assignedAgentPrincipalId: ticket.assignedAgentPrincipalId, assignment: null };
  }

  const staff = await listSupervisorAgentPresence(database, now);
  const candidates = staff.filter(agent => agent.effectiveAvailable && agent.openTickets < agent.maxActiveTickets)
    .sort((a,b) => a.openTickets - b.openTickets
      || (a.openTickets / a.maxActiveTickets) - (b.openTickets / b.maxActiveTickets)
      || String(b.lastSeenAt ?? "").localeCompare(String(a.lastSeenAt ?? ""))
      || a.principalId.localeCompare(b.principalId));

  for (const candidate of candidates) {
    try {
      const assignment = await assignSupportTicket(database, {
        ticketId,
        agentPrincipalId: candidate.principalId,
        actorPrincipalId: null,
        assignmentType: "automatic",
        onlyIfUnassigned: true,
        requireEffectiveAvailability: true,
        assignedAt: now.toISOString(),
      });
      return { status: "assigned", assignedAgentPrincipalId: assignment.agentPrincipalId, assignment };
    } catch (error) {
      const current = await database.prepare(
        "SELECT assigned_agent_principal_id AS assignedAgentPrincipalId, status FROM support_tickets WHERE ticket_id=? AND organization_id IS NULL LIMIT 1",
      ).bind(ticketId).first<{assignedAgentPrincipalId:string|null;status:string}>();
      // A supervisor/manual assignment that wins the race is authoritative.
      if (current?.assignedAgentPrincipalId) {
        return { status: "assigned", assignedAgentPrincipalId: current.assignedAgentPrincipalId, assignment: null };
      }
      if (current && !["closed","archived","converted"].includes(current.status) &&
          error instanceof Error && "status" in error && (error as {status?:number}).status === 409) continue;
      throw error;
    }
  }
  return { status: "unassigned", assignedAgentPrincipalId: null, assignment: null };
}


export interface TicketQueueDispatchResult {
  scanned: number;
  assigned: number;
  remaining: number;
}

/**
 * Dispatches the oldest/highest-priority unassigned queue items after an
 * agent becomes available or an administrator raises ticket capacity.
 * Each assignment uses the same conditional D1 write and capacity guard as a
 * direct claim, so simultaneous dispatchers cannot overfill an agent.
 */
export async function dispatchWaitingSupportTickets(
  database: D1Database,
  now = new Date(),
  limit = 40,
): Promise<TicketQueueDispatchResult> {
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
    throw new HttpError(400, "invalid_queue_dispatch_limit", "Queue dispatch limit must be between 1 and 100.");
  }
  const queued = await database.prepare(
    `SELECT ticket_id AS ticketId
       FROM support_tickets
      WHERE organization_id IS NULL
        AND assigned_agent_principal_id IS NULL
        AND status IN ('queued','pending_email')
      ORDER BY CASE priority
        WHEN 'urgent' THEN 0 WHEN 'high' THEN 1 WHEN 'normal' THEN 2 ELSE 3 END,
        created_at ASC, ticket_id ASC
      LIMIT ?`,
  ).bind(limit).all<{ ticketId: string }>();
  if (!queued.success) {
    throw new HttpError(503, "ticket_queue_unavailable", "The unassigned ticket queue could not be loaded.");
  }

  let assigned = 0;
  for (const item of queued.results) {
    const outcome = await routeWaitingSupportTicket(database, item.ticketId, now);
    if (outcome.status === "assigned") assigned++;
  }
  return {
    scanned: queued.results.length,
    assigned,
    remaining: queued.results.length - assigned,
  };
}


/**
 * Dispatch tenant-owned queue items only to active staff who belong to the
 * same active organization. The legacy dispatcher above is restricted to
 * organization_id IS NULL and can never consume these rows.
 */
export async function dispatchWaitingOrganizationSupportTickets(
  database: D1Database,
  now = new Date(),
  limit = 40,
): Promise<TicketQueueDispatchResult> {
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
    throw new HttpError(400, "invalid_queue_dispatch_limit", "Queue dispatch limit must be between 1 and 100.");
  }
  const queued = await database.prepare(`
    SELECT t.ticket_id AS ticketId, t.organization_id AS organizationId
      FROM support_tickets t
      JOIN support_organizations o ON o.organization_id=t.organization_id
     WHERE t.organization_id IS NOT NULL AND o.status='active'
       AND t.assigned_agent_principal_id IS NULL
       AND t.status IN ('queued','pending_email')
     ORDER BY CASE t.priority
       WHEN 'urgent' THEN 0 WHEN 'high' THEN 1 WHEN 'normal' THEN 2 ELSE 3 END,
       t.created_at ASC, t.ticket_id ASC
     LIMIT ?
  `).bind(limit).all<{ ticketId: string; organizationId: string }>();
  if (!queued.success) {
    throw new HttpError(503, "organization_ticket_queue_unavailable", "The organization ticket queue could not be loaded.");
  }
  if (!queued.results.length) return { scanned: 0, assigned: 0, remaining: 0 };

  const staff = await listSupervisorAgentPresence(database, now);
  const membershipCache = new Map<string, Set<string>>();
  let assigned = 0;
  for (const ticket of queued.results) {
    if (!ticket.organizationId) continue;
    let members = membershipCache.get(ticket.organizationId);
    if (!members) {
      const result = await database.prepare(`
        SELECT m.principal_id AS principalId
          FROM support_organization_memberships m
          JOIN support_organizations o ON o.organization_id=m.organization_id
          JOIN support_principals p ON p.principal_id=m.principal_id
         WHERE m.organization_id=? AND m.status='active'
           AND m.role IN ('owner','admin','agent')
           AND o.status='active' AND p.status='active'
           AND p.principal_type IN ('agent','admin')
           AND EXISTS (
             SELECT 1 FROM principal_roles r
              WHERE r.principal_id=p.principal_id AND r.revoked_at IS NULL
                AND r.role IN ('agent','supervisor','admin')
           )
      `).bind(ticket.organizationId).all<{ principalId: string }>();
      if (!result.success) {
        throw new HttpError(503, "organization_staff_unavailable", "Organization staff could not be loaded for ticket routing.");
      }
      members = new Set(result.results.map(row => row.principalId));
      membershipCache.set(ticket.organizationId, members);
    }

    const candidates = staff
      .filter(agent => members!.has(agent.principalId) && agent.effectiveAvailable && agent.openTickets < agent.maxActiveTickets)
      .sort((a,b) => a.openTickets - b.openTickets
        || (a.openTickets / a.maxActiveTickets) - (b.openTickets / b.maxActiveTickets)
        || String(b.lastSeenAt ?? "").localeCompare(String(a.lastSeenAt ?? ""))
        || a.principalId.localeCompare(b.principalId));

    for (const candidate of candidates) {
      try {
        await assignSupportTicket(database, {
          ticketId: ticket.ticketId,
          organizationId: ticket.organizationId,
          agentPrincipalId: candidate.principalId,
          actorPrincipalId: null,
          assignmentType: "automatic",
          onlyIfUnassigned: true,
          requireEffectiveAvailability: true,
          assignedAt: now.toISOString(),
        });
        assigned++;
        break;
      } catch (error) {
        const current = await database.prepare(
          "SELECT assigned_agent_principal_id AS assignedAgentPrincipalId, status FROM support_tickets WHERE ticket_id=? AND organization_id=? LIMIT 1",
        ).bind(ticket.ticketId, ticket.organizationId).first<{ assignedAgentPrincipalId: string | null; status: string }>();
        if (!current || current.assignedAgentPrincipalId || ["closed","archived","converted"].includes(current.status)) break;
        if (error instanceof HttpError && error.status === 409) continue;
        throw error;
      }
    }
  }
  return { scanned: queued.results.length, assigned, remaining: queued.results.length - assigned };
}
