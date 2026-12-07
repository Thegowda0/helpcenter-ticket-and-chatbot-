import { listSupervisorAgentPresence, readAgentPresence } from "./agent-presence";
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
    "SELECT assigned_agent_principal_id AS assignedAgentPrincipalId, status FROM support_tickets WHERE ticket_id=? LIMIT 1",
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
      || a.activeLiveChats - b.activeLiveChats
      || (Date.parse(a.lastSeenAt ?? "") || 0) - (Date.parse(b.lastSeenAt ?? "") || 0)
      || a.principalId.localeCompare(b.principalId));

  for (const candidate of candidates) {
    // Re-check manual availability, schedule, cooldown and forced logout immediately
    // before attempting the conditional assignment.
    const presence = await readAgentPresence(database, candidate.principalId, now);
    if (!presence.effectiveAvailable) continue;
    try {
      const assignment = await assignSupportTicket(database, {
        ticketId,
        agentPrincipalId: candidate.principalId,
        actorPrincipalId: null,
        assignmentType: "automatic",
        onlyIfUnassigned: true,
        assignedAt: now.toISOString(),
      });
      return { status: "assigned", assignedAgentPrincipalId: assignment.agentPrincipalId, assignment };
    } catch (error) {
      const current = await database.prepare(
        "SELECT assigned_agent_principal_id AS assignedAgentPrincipalId, status FROM support_tickets WHERE ticket_id=? LIMIT 1",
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
