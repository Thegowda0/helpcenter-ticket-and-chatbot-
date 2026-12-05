import { HttpError } from "../http/errors";

export interface TicketRetentionInput {
  ticketId: string; actorPrincipalId: string; onHold: boolean; reason?: string; now?: Date;
}

/** Places/releases a preservation hold without changing ticket or transcript state. */
export async function setSupportTicketRetentionHold(
  database: D1Database, input: TicketRetentionInput,
): Promise<{ ticketId: string; onHold: boolean; holdAt: string | null; reason: string | null }> {
  const reason = input.reason?.trim() ?? "";
  if (input.onHold && (reason.length < 8 || reason.length > 500)) {
    throw new HttpError(400, "retention_hold_reason_required", "Provide a retention-hold reason between 8 and 500 characters.");
  }
  const current = await database.prepare(
    "SELECT retention_hold_at AS holdAt, retention_hold_reason AS reason FROM support_tickets WHERE ticket_id=? LIMIT 1",
  ).bind(input.ticketId).first<{holdAt:string|null;reason:string|null}>();
  if (!current) throw new HttpError(404, "ticket_not_found", "The ticket was not found.");
  if (input.onHold && current.holdAt) return {ticketId:input.ticketId,onHold:true,holdAt:current.holdAt,reason:current.reason};
  if (!input.onHold && !current.holdAt) return {ticketId:input.ticketId,onHold:false,holdAt:null,reason:null};

  const now = (input.now ?? new Date()).toISOString();
  const holdAt = input.onHold ? now : null;
  const holdReason = input.onHold ? reason : null;
  await database.batch([
    database.prepare(
      `UPDATE support_tickets SET retention_hold_at=?, retention_hold_by_principal_id=?,
         retention_hold_reason=?, updated_at=? WHERE ticket_id=? AND
         ((?=1 AND retention_hold_at IS NULL) OR (?=0 AND retention_hold_at IS NOT NULL))`,
    ).bind(holdAt,input.onHold?input.actorPrincipalId:null,holdReason,now,input.ticketId,input.onHold?1:0,input.onHold?1:0),
    database.prepare(
      `INSERT INTO support_audit_events
       (audit_event_id,actor_principal_id,target_type,target_id,action,details_json,created_at)
       SELECT lower(hex(randomblob(16))),?,?,?, ?,json_object('on_hold',?,'reason',?),? WHERE changes()=1`,
    ).bind(input.actorPrincipalId,"ticket",input.ticketId,input.onHold?"ticket.retention_hold.placed":"ticket.retention_hold.released",input.onHold?1:0,holdReason,now),
  ]);
  const updated = await database.prepare(
    "SELECT retention_hold_at AS holdAt, retention_hold_reason AS reason FROM support_tickets WHERE ticket_id=? LIMIT 1",
  ).bind(input.ticketId).first<{holdAt:string|null;reason:string|null}>();
  if (!updated) throw new HttpError(404,"ticket_not_found","The ticket was not found.");
  return {ticketId:input.ticketId,onHold:!!updated.holdAt,holdAt:updated.holdAt,reason:updated.reason};
}
