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


/** Shared eligibility gate for future purge workers; returns IDs only and never deletes. */
export async function listPurgeEligibleSupportTicketIds(database: D1Database, cutoff: string, limit = 100): Promise<string[]> {
  if (!Number.isFinite(Date.parse(cutoff))) throw new HttpError(400, "invalid_retention_cutoff", "A valid retention cutoff is required.");
  const boundedLimit = Math.max(1, Math.min(500, Math.trunc(limit)));
  const rows = await database.prepare(
    `SELECT ticket_id AS ticketId FROM support_tickets
      WHERE status='archived' AND updated_at < ? AND retention_hold_at IS NULL
      ORDER BY updated_at ASC, ticket_id ASC LIMIT ?`,
  ).bind(cutoff,boundedLimit).all<{ticketId:string}>();
  if (!rows.success) throw new HttpError(503,"retention_eligibility_unavailable","Retention eligibility could not be checked.");
  return rows.results.map(row=>row.ticketId);
}


export interface RetentionHoldListInput {
  status?: string; search?: string; before?: string | null; beforeId?: string | null; limit?: number;
}

/** Lists active preservation holds for the restricted supervisor/admin review screen. */
export async function listSupportTicketRetentionHolds(database: D1Database, input: RetentionHoldListInput = {}) {
  const status = input.status ?? "all";
  if (!["all", "archived", "non_archived"].includes(status)) throw new HttpError(400, "invalid_retention_status", "The retention status filter is invalid.");
  const search = (input.search ?? "").trim().slice(0, 100);
  const limit = Math.max(1, Math.min(100, Math.trunc(input.limit ?? 25)));
  const before = input.before ?? null;
  const beforeId = input.beforeId ?? null;
  if ((before && !beforeId) || (!before && beforeId) || (before && !Number.isFinite(Date.parse(before)))) {
    throw new HttpError(400, "invalid_retention_cursor", "The retention pagination cursor is invalid.");
  }
  const rows = await database.prepare(
    `SELECT t.ticket_id AS ticketId, t.ticket_number AS ticketNumber, t.subject, t.status,
            t.retention_hold_at AS holdAt, t.retention_hold_reason AS reason,
            p.display_name AS placedBy, t.updated_at AS updatedAt
       FROM support_tickets t
       LEFT JOIN support_principals p ON p.principal_id=t.retention_hold_by_principal_id
      WHERE t.retention_hold_at IS NOT NULL
        AND (?='all' OR (?='archived' AND t.status='archived') OR (?='non_archived' AND t.status<>'archived'))
        AND (?='' OR t.ticket_number LIKE '%' || ? || '%' OR t.subject LIKE '%' || ? || '%' OR t.retention_hold_reason LIKE '%' || ? || '%')
        AND (? IS NULL OR t.retention_hold_at < ? OR (t.retention_hold_at=? AND t.ticket_id < ?))
      ORDER BY t.retention_hold_at DESC, t.ticket_id DESC LIMIT ?`,
  ).bind(status,status,status,search,search,search,search,before,before,before,beforeId,limit+1)
    .all<{ticketId:string;ticketNumber:string;subject:string;status:string;holdAt:string;reason:string|null;placedBy:string|null;updatedAt:string}>();
  if (!rows.success) throw new HttpError(503,"retention_holds_unavailable","Retention holds could not be loaded.");
  const hasMore=rows.results.length>limit;
  const items=rows.results.slice(0,limit);
  const last=items.at(-1);
  return {items,hasMore,nextCursor:hasMore&&last?{before:last.holdAt,beforeId:last.ticketId}:null};
}


export interface RetentionHoldHistoryInput { search?: string; before?: string | null; beforeId?: string | null; limit?: number; }

/** Returns immutable placement/release audit events; current hold state is not inferred from history. */
export async function listSupportTicketRetentionHistory(database: D1Database, input: RetentionHoldHistoryInput = {}) {
  const search=(input.search??"").trim().slice(0,100);
  const limit=Math.max(1,Math.min(100,Math.trunc(input.limit??25)));
  const before=input.before??null;const beforeId=input.beforeId??null;
  if((before&&!beforeId)||(!before&&beforeId)||(before&&!Number.isFinite(Date.parse(before)))) throw new HttpError(400,"invalid_retention_cursor","The retention history cursor is invalid.");
  const rows=await database.prepare(
    `SELECT a.audit_event_id AS auditEventId,a.target_id AS ticketId,t.ticket_number AS ticketNumber,t.subject,t.status,
            a.action,a.created_at AS occurredAt,json_extract(a.details_json,'$.reason') AS reason,p.display_name AS actorName
       FROM support_audit_events a LEFT JOIN support_tickets t ON t.ticket_id=a.target_id
       LEFT JOIN support_principals p ON p.principal_id=a.actor_principal_id
      WHERE a.target_type='ticket' AND a.action IN ('ticket.retention_hold.placed','ticket.retention_hold.released')
        AND (?='' OR t.ticket_number LIKE '%' || ? || '%' OR t.subject LIKE '%' || ? || '%' OR json_extract(a.details_json,'$.reason') LIKE '%' || ? || '%')
        AND (? IS NULL OR a.created_at < ? OR (a.created_at=? AND a.audit_event_id < ?))
      ORDER BY a.created_at DESC,a.audit_event_id DESC LIMIT ?`,
  ).bind(search,search,search,search,before,before,before,beforeId,limit+1)
   .all<{auditEventId:string;ticketId:string;ticketNumber:string|null;subject:string|null;status:string|null;action:string;occurredAt:string;reason:string|null;actorName:string|null}>();
  if(!rows.success)throw new HttpError(503,"retention_history_unavailable","Retention hold history could not be loaded.");
  const hasMore=rows.results.length>limit;const items=rows.results.slice(0,limit);const last=items.at(-1);
  return {items,hasMore,nextCursor:hasMore&&last?{before:last.occurredAt,beforeId:last.auditEventId}:null};
}


export interface RetentionPolicy { retentionDays:number; updatedAt:string; updatedBy:string|null; }
export async function getSupportRetentionPolicy(database:D1Database):Promise<RetentionPolicy>{
 const row=await database.prepare(`SELECT retention_days AS retentionDays,updated_at AS updatedAt,updated_by_principal_id AS updatedBy FROM support_retention_policy WHERE singleton_id=1`).first<RetentionPolicy>();
 if(!row)throw new HttpError(503,"retention_policy_unavailable","The retention policy is not configured.");
 return row;
}
export async function updateSupportRetentionPolicy(database:D1Database,input:{retentionDays:number;actorPrincipalId:string;now?:Date}):Promise<RetentionPolicy>{
 if(!Number.isInteger(input.retentionDays)||input.retentionDays<30||input.retentionDays>3650)throw new HttpError(400,"invalid_retention_days","Retention must be between 30 and 3650 days.");
 const now=(input.now??new Date()).toISOString();
 await database.batch([
  database.prepare("UPDATE support_retention_policy SET retention_days=?,updated_by_principal_id=?,updated_at=? WHERE singleton_id=1").bind(input.retentionDays,input.actorPrincipalId,now),
  database.prepare(`INSERT INTO support_audit_events (audit_event_id,actor_principal_id,target_type,target_id,action,details_json,created_at)
   VALUES (lower(hex(randomblob(16))),?,'retention_policy','1','retention_policy.updated',json_object('retention_days',?),?)`).bind(input.actorPrincipalId,input.retentionDays,now),
 ]);
 return getSupportRetentionPolicy(database);
}
export async function previewSupportTicketRetention(database:D1Database,input:{now?:Date;limit?:number}={}){
 const policy=await getSupportRetentionPolicy(database);
 const now=input.now??new Date();const cutoffDate=new Date(now.getTime()-policy.retentionDays*86400000);const cutoff=cutoffDate.toISOString();
 const limit=Math.max(1,Math.min(100,Math.trunc(input.limit??50)));
 const count=await database.prepare("SELECT COUNT(*) AS total FROM support_tickets WHERE status='archived' AND updated_at < ? AND retention_hold_at IS NULL").bind(cutoff).first<{total:number}>();
 const rows=await database.prepare(`SELECT ticket_id AS ticketId,ticket_number AS ticketNumber,subject,updated_at AS lastUpdated
  FROM support_tickets WHERE status='archived' AND updated_at < ? AND retention_hold_at IS NULL
  ORDER BY updated_at ASC,ticket_id ASC LIMIT ?`).bind(cutoff,limit).all<{ticketId:string;ticketNumber:string;subject:string;lastUpdated:string}>();
 if(!rows.success||!count)throw new HttpError(503,"retention_preview_unavailable","Retention eligibility preview could not be loaded.");
 return {retentionDays:policy.retentionDays,cutoff,totalEligible:Number(count.total),items:rows.results,hasMore:Number(count.total)>rows.results.length,automaticDeletionEnabled:false};
}
