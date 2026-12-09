import { HttpError } from "../http/errors";

export type AgentPerformanceWindow = 7 | 30 | 90;

export async function getAgentPerformance(
  database: D1Database,
  input: { days?: number; now?: Date } = {},
) {
  const days = input.days ?? 7;
  if (days !== 7 && days !== 30 && days !== 90) {
    throw new HttpError(400, "invalid_agent_performance_window", "Choose a 7, 30 or 90 day reporting window.");
  }

  const end = input.now ?? new Date();
  const since = new Date(end.getTime() - days * 86_400_000).toISOString();
  const until = end.toISOString();

  const result = await database.prepare(`
    WITH staff AS (
      SELECT p.principal_id AS principalId,
             COALESCE(NULLIF(p.display_name, ''), 'Unnamed agent') AS displayName,
             (SELECT pr.role
                FROM principal_roles pr
               WHERE pr.principal_id = p.principal_id
                 AND pr.revoked_at IS NULL
                 AND pr.role IN ('agent', 'supervisor', 'admin')
               ORDER BY CASE pr.role WHEN 'admin' THEN 1 WHEN 'supervisor' THEN 2 ELSE 3 END
               LIMIT 1) AS role
        FROM support_principals p
       WHERE p.status = 'active'
         AND p.principal_type IN ('agent', 'admin')
         AND EXISTS (
           SELECT 1 FROM principal_roles pr
            WHERE pr.principal_id = p.principal_id
              AND pr.revoked_at IS NULL
              AND pr.role IN ('agent', 'supervisor', 'admin')
         )
    ),
    open_tickets AS (
      SELECT assigned_agent_principal_id AS principalId, COUNT(*) AS openTickets
        FROM support_tickets
       WHERE assigned_agent_principal_id IS NOT NULL
         AND status NOT IN ('closed', 'archived', 'converted')
       GROUP BY assigned_agent_principal_id
    ),
    public_replies AS (
      SELECT sender_principal_id AS principalId, COUNT(*) AS publicReplies
        FROM support_messages
       WHERE sender_type = 'agent'
         AND visibility = 'public'
         AND message_kind = 'message'
         AND deleted_at IS NULL
         AND created_at >= ? AND created_at <= ?
       GROUP BY sender_principal_id
    ),
    first_responses AS (
      SELECT m.sender_principal_id AS principalId,
             COUNT(*) AS firstResponses,
             ROUND(AVG((julianday(m.created_at) - julianday(t.created_at)) * 1440.0), 1) AS averageFirstResponseMinutes
        FROM support_messages m
        JOIN support_tickets t ON t.ticket_id = m.ticket_id
       WHERE m.ticket_id IS NOT NULL
         AND m.sender_type = 'agent'
         AND m.visibility = 'public'
         AND m.message_kind = 'message'
         AND m.deleted_at IS NULL
         AND m.created_at >= ? AND m.created_at <= ?
         AND m.message_id = (
           SELECT first_message.message_id
             FROM support_messages first_message
            WHERE first_message.ticket_id = m.ticket_id
              AND first_message.sender_type = 'agent'
              AND first_message.visibility = 'public'
              AND first_message.message_kind = 'message'
              AND first_message.deleted_at IS NULL
            ORDER BY first_message.created_at ASC, first_message.conversation_sequence ASC
            LIMIT 1
         )
       GROUP BY m.sender_principal_id
    ),
    closed_tickets AS (
      SELECT closed_by_principal_id AS principalId, COUNT(*) AS ticketsClosed
        FROM support_tickets
       WHERE closed_by_principal_id IS NOT NULL
         AND closed_at >= ? AND closed_at <= ?
         AND status IN ('closed', 'archived')
       GROUP BY closed_by_principal_id
    ),
    sla_breaches AS (
      SELECT assigned_agent_principal_id AS principalId, COUNT(*) AS slaBreaches
        FROM support_ticket_sla_breaches
       WHERE assigned_agent_principal_id IS NOT NULL
         AND breached_at >= ? AND breached_at <= ?
       GROUP BY assigned_agent_principal_id
    ),
    live_chats AS (
      SELECT assigned_agent_principal_id AS principalId,
             SUM(CASE WHEN accepted_at >= ? AND accepted_at <= ? THEN 1 ELSE 0 END) AS chatsAccepted,
             SUM(CASE WHEN ended_at >= ? AND ended_at <= ? AND status = 'ended' THEN 1 ELSE 0 END) AS chatsEnded
        FROM support_live_chat_requests
       WHERE assigned_agent_principal_id IS NOT NULL
       GROUP BY assigned_agent_principal_id
    )
    SELECT staff.principalId, staff.displayName, staff.role,
           COALESCE(open_tickets.openTickets, 0) AS openTickets,
           COALESCE(public_replies.publicReplies, 0) AS publicReplies,
           COALESCE(first_responses.firstResponses, 0) AS firstResponses,
           first_responses.averageFirstResponseMinutes AS averageFirstResponseMinutes,
           COALESCE(closed_tickets.ticketsClosed, 0) AS ticketsClosed,
           COALESCE(live_chats.chatsAccepted, 0) AS chatsAccepted,
           COALESCE(live_chats.chatsEnded, 0) AS chatsEnded,
           COALESCE(sla_breaches.slaBreaches, 0) AS slaBreaches
      FROM staff
      LEFT JOIN open_tickets ON open_tickets.principalId = staff.principalId
      LEFT JOIN public_replies ON public_replies.principalId = staff.principalId
      LEFT JOIN first_responses ON first_responses.principalId = staff.principalId
      LEFT JOIN closed_tickets ON closed_tickets.principalId = staff.principalId
      LEFT JOIN live_chats ON live_chats.principalId = staff.principalId
      LEFT JOIN sla_breaches ON sla_breaches.principalId = staff.principalId
     ORDER BY staff.displayName COLLATE NOCASE ASC, staff.principalId ASC
  `).bind(
    since, until,
    since, until,
    since, until,
    since, until,
    since, until,
    since, until,
  ).all<{
    principalId: string;
    displayName: string;
    role: string;
    openTickets: number;
    publicReplies: number;
    firstResponses: number;
    averageFirstResponseMinutes: number | null;
    ticketsClosed: number;
    chatsAccepted: number;
    chatsEnded: number;
    slaBreaches: number;
  }>();

  if (!result.success) {
    throw new HttpError(503, "agent_performance_unavailable", "Agent performance metrics could not be loaded.");
  }

  return {
    windowDays: days,
    since,
    until,
    generatedAt: end.toISOString(),
    items: result.results.map((row) => ({
      ...row,
      openTickets: Number(row.openTickets) || 0,
      publicReplies: Number(row.publicReplies) || 0,
      firstResponses: Number(row.firstResponses) || 0,
      averageFirstResponseMinutes: row.averageFirstResponseMinutes === null
        ? null
        : Number(row.averageFirstResponseMinutes),
      ticketsClosed: Number(row.ticketsClosed) || 0,
      chatsAccepted: Number(row.chatsAccepted) || 0,
      chatsEnded: Number(row.chatsEnded) || 0,
      slaBreaches: Number(row.slaBreaches) || 0,
    })),
  };
}
