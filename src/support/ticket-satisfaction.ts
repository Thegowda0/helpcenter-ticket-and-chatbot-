import { HttpError } from "../http/errors";

export interface TicketSatisfactionInput {
  ticketId: string;
  customerPrincipalId: string;
  actorPrincipalId: string;
  rating: number;
  comment?: string;
  now?: Date;
}

export async function submitTicketSatisfaction(
  database: D1Database,
  input: TicketSatisfactionInput,
) {
  if (!Number.isInteger(input.rating) || input.rating < 1 || input.rating > 5) {
    throw new HttpError(400, "ticket_satisfaction_rating_invalid", "Choose a rating from 1 to 5.");
  }
  const comment = (input.comment ?? "").trim();
  if (comment.length > 2000) {
    throw new HttpError(400, "ticket_satisfaction_comment_invalid", "Feedback comments must be 2,000 characters or fewer.");
  }
  const ticket = await database.prepare(`
    SELECT ticket_id AS ticketId, customer_principal_id AS customerPrincipalId, status
      FROM support_tickets WHERE ticket_id = ? LIMIT 1
  `).bind(input.ticketId).first<{ ticketId: string; customerPrincipalId: string | null; status: string }>();
  if (!ticket || ticket.customerPrincipalId !== input.customerPrincipalId) {
    throw new HttpError(404, "ticket_not_found", "The ticket was not found.");
  }
  if (ticket.status !== "closed" && ticket.status !== "archived") {
    throw new HttpError(409, "ticket_satisfaction_not_available", "Feedback is available after the ticket has been closed.");
  }

  const now = (input.now ?? new Date()).toISOString();
  const satisfactionId = crypto.randomUUID();
  const results = await database.batch([
    database.prepare(`
      INSERT INTO support_ticket_satisfaction
        (satisfaction_id,ticket_id,customer_principal_id,rating,comment,created_at,updated_at)
      SELECT ?,t.ticket_id,?, ?, ?, ?, ?
        FROM support_tickets t
       WHERE t.ticket_id=? AND t.customer_principal_id=?
         AND t.status IN ('closed','archived')
      ON CONFLICT(ticket_id) DO UPDATE SET
        rating=excluded.rating, comment=excluded.comment, updated_at=excluded.updated_at
      WHERE support_ticket_satisfaction.customer_principal_id=excluded.customer_principal_id
    `).bind(satisfactionId, input.customerPrincipalId, input.rating, comment, now, now,
      input.ticketId, input.customerPrincipalId),
    database.prepare(`
      INSERT INTO support_audit_events
        (audit_event_id,actor_principal_id,target_type,target_id,action,details_json,created_at)
      SELECT ?,?,'ticket',?,'ticket.satisfaction.submitted',json_object('rating',?),?
       WHERE EXISTS (SELECT 1 FROM support_ticket_satisfaction
         WHERE ticket_id=? AND customer_principal_id=? AND updated_at=?)
    `).bind(crypto.randomUUID(), input.actorPrincipalId, input.ticketId, input.rating, now,
      input.ticketId, input.customerPrincipalId, now),
  ]);
  if (results.some(result => !result.success)) {
    throw new HttpError(503, "ticket_satisfaction_unavailable", "Feedback could not be saved right now.");
  }
  if ((results[0].meta.changes ?? 0) !== 1) {
    throw new HttpError(409, "ticket_satisfaction_not_available", "Feedback is no longer available for this ticket.");
  }
  const saved = await database.prepare(`
    SELECT satisfaction_id AS satisfactionId,ticket_id AS ticketId,rating,comment,created_at AS createdAt,updated_at AS updatedAt
      FROM support_ticket_satisfaction WHERE ticket_id=? AND customer_principal_id=? LIMIT 1
  `).bind(input.ticketId, input.customerPrincipalId)
    .first<{ satisfactionId:string;ticketId:string;rating:number;comment:string;createdAt:string;updatedAt:string }>();
  if (!saved) throw new HttpError(503, "ticket_satisfaction_unavailable", "Feedback could not be saved right now.");
  return saved;
}

export async function getTicketSatisfaction(
  database: D1Database,
  ticketId: string,
  customerPrincipalId: string,
) {
  const ticket = await database.prepare(`
    SELECT ticket_id AS ticketId,customer_principal_id AS customerPrincipalId,status
      FROM support_tickets WHERE ticket_id=? LIMIT 1
  `).bind(ticketId).first<{ticketId:string;customerPrincipalId:string|null;status:string}>();
  if (!ticket || ticket.customerPrincipalId !== customerPrincipalId) {
    throw new HttpError(404, "ticket_not_found", "The ticket was not found.");
  }
  if (ticket.status !== "closed" && ticket.status !== "archived") {
    throw new HttpError(409, "ticket_satisfaction_not_available", "Feedback is available after the ticket has been closed.");
  }
  return database.prepare(`
    SELECT satisfaction_id AS satisfactionId,ticket_id AS ticketId,rating,comment,
      created_at AS createdAt,updated_at AS updatedAt
      FROM support_ticket_satisfaction
     WHERE ticket_id=? AND customer_principal_id=? LIMIT 1
  `).bind(ticketId,customerPrincipalId)
    .first<{satisfactionId:string;ticketId:string;rating:number;comment:string;createdAt:string;updatedAt:string}>();
}

export async function listTicketSatisfaction(
  database: D1Database,
  input: { rating?: string; search?: string; limit?: number } = {},
) {
  const rating = input.rating ?? "all";
  if (!["all","1","2","3","4","5"].includes(rating)) {
    throw new HttpError(400, "ticket_satisfaction_filter_invalid", "Choose a rating from 1 to 5.");
  }
  const search = (input.search ?? "").trim();
  if (search.length > 100) throw new HttpError(400, "ticket_satisfaction_search_invalid", "Search must be 100 characters or fewer.");
  const requested = Math.trunc(input.limit ?? 100);
  const limit = Number.isFinite(requested) ? Math.max(1, Math.min(200, requested || 100)) : 100;
  const [rows, summary] = await Promise.all([
    database.prepare(`
      SELECT s.satisfaction_id AS satisfactionId,s.ticket_id AS ticketId,
        t.ticket_number AS ticketNumber,t.subject,s.rating,s.comment,
        s.created_at AS createdAt,s.updated_at AS updatedAt
      FROM support_ticket_satisfaction s
      JOIN support_tickets t ON t.ticket_id=s.ticket_id
      WHERE (?='all' OR s.rating=?)
        AND (?='' OR t.ticket_number LIKE '%' || ? || '%' OR t.subject LIKE '%' || ? || '%')
      ORDER BY s.updated_at DESC,s.satisfaction_id DESC LIMIT ?
    `).bind(rating, rating === "all" ? "" : Number(rating), search, search, search, limit)
      .all(),
    database.prepare(`
      SELECT COUNT(*) AS total,COALESCE(ROUND(AVG(rating),2),0) AS averageRating,
        COALESCE(SUM(CASE WHEN rating=1 THEN 1 ELSE 0 END),0) AS rating1,
        COALESCE(SUM(CASE WHEN rating=2 THEN 1 ELSE 0 END),0) AS rating2,
        COALESCE(SUM(CASE WHEN rating=3 THEN 1 ELSE 0 END),0) AS rating3,
        COALESCE(SUM(CASE WHEN rating=4 THEN 1 ELSE 0 END),0) AS rating4,
        COALESCE(SUM(CASE WHEN rating=5 THEN 1 ELSE 0 END),0) AS rating5
      FROM support_ticket_satisfaction
      WHERE (?='all' OR rating=?)
    `).bind(rating, rating === "all" ? "" : Number(rating))
      .first<{total:number;averageRating:number;rating1:number;rating2:number;rating3:number;rating4:number;rating5:number}>(),
  ]);
  if (!rows.success || !summary) throw new HttpError(503, "ticket_satisfaction_unavailable", "Satisfaction reporting is temporarily unavailable.");
  return {
    summary: {
      total: Number(summary.total), averageRating: Number(summary.averageRating),
      distribution: [1,2,3,4,5].map(value => ({
        rating: value,
        count: Number(summary[`rating${value}` as "rating1"|"rating2"|"rating3"|"rating4"|"rating5"]),
      })),
    },
    items: rows.results,
  };
}
