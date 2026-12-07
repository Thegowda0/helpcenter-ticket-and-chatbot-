import { HttpError } from "../http/errors";

export interface AgentTicketCapacity {
  principalId: string;
  openTickets: number;
  maxActiveTickets: number;
  remaining: number;
}

/**
 * Capacity applies to assigned, non-terminal tickets only. Active live chats
 * retain their separate concurrency limit and are not counted as tickets.
 * Agents without an explicit setting inherit the legacy default of one.
 */
export async function readAgentTicketCapacity(
  database: D1Database,
  principalId: string,
): Promise<AgentTicketCapacity> {
  const row = await database.prepare(
    `SELECT
       (SELECT COUNT(*) FROM support_tickets
         WHERE assigned_agent_principal_id = ?
           AND status NOT IN ('closed','archived','converted')) AS openTickets,
       COALESCE((SELECT max_active_tickets FROM support_agent_ticket_settings
         WHERE principal_id = ?), 1) AS maxActiveTickets`,
  ).bind(principalId, principalId).first<{ openTickets: number; maxActiveTickets: number }>();
  if (!row) throw new HttpError(503, "agent_ticket_capacity_unavailable", "Agent ticket capacity could not be checked.");
  const openTickets = Number(row.openTickets || 0);
  const maxActiveTickets = Number(row.maxActiveTickets || 1);
  return {
    principalId,
    openTickets,
    maxActiveTickets,
    remaining: Math.max(0, maxActiveTickets - openTickets),
  };
}

export function assertAgentTicketCapacity(capacity: AgentTicketCapacity): void {
  if (capacity.openTickets >= capacity.maxActiveTickets) {
    throw new HttpError(
      409,
      "agent_ticket_capacity_reached",
      `This agent has reached the configured active-ticket limit (${capacity.maxActiveTickets}). Transfer or close an existing ticket before assigning another.`,
    );
  }
}
