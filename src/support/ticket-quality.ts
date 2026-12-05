import { HttpError } from "../http/errors";

export type TicketQualityStatus = "pending" | "in_review" | "completed";
export type TicketQualityOutcome = "pass" | "coaching" | "escalate";

async function assertReviewer(database:D1Database,principalId:string|null){
 if(!principalId)return;
 const row=await database.prepare(`SELECT p.principal_id FROM support_principals p
   JOIN principal_roles r ON r.principal_id=p.principal_id AND r.revoked_at IS NULL
   WHERE p.principal_id=? AND p.status='active' AND r.role IN ('supervisor','admin') LIMIT 1`).bind(principalId).first();
 if(!row)throw new HttpError(400,"invalid_quality_reviewer","The reviewer must be an active supervisor or administrator.");
}
export async function createTicketQualityReview(database:D1Database,input:{ticketId:string;reviewerPrincipalId?:string|null;actorPrincipalId:string;now?:Date}){
 const ticket=await database.prepare("SELECT ticket_id,status FROM support_tickets WHERE ticket_id=?").bind(input.ticketId).first<{ticket_id:string;status:string}>();
 if(!ticket)throw new HttpError(404,"ticket_not_found","The ticket was not found.");
 if(ticket.status!=="closed"&&ticket.status!=="archived")throw new HttpError(409,"ticket_not_reviewable","Only closed or archived tickets can enter quality review.");
 await assertReviewer(database,input.reviewerPrincipalId??null);
 const now=(input.now??new Date()).toISOString();
 const reviewId=crypto.randomUUID();
 const existing=await database.prepare("SELECT review_id FROM support_ticket_quality_reviews WHERE ticket_id=?").bind(input.ticketId).first<{review_id:string}>();
 if(existing)throw new HttpError(409,"quality_review_exists","A quality review already exists for this ticket.");
 await database.batch([
  database.prepare(`INSERT INTO support_ticket_quality_reviews (review_id,ticket_id,reviewer_principal_id,status,created_by_principal_id,created_at,updated_at)
    VALUES (?,?,?,'pending',?,?,?)`).bind(reviewId,input.ticketId,input.reviewerPrincipalId??null,input.actorPrincipalId,now,now),
  database.prepare(`INSERT INTO support_audit_events (audit_event_id,actor_principal_id,target_type,target_id,action,details_json,created_at)
    VALUES (lower(hex(randomblob(16))),?,'ticket_quality_review',?,'ticket.quality_review.created',json_object('reviewer_principal_id',?),?)`).bind(input.actorPrincipalId,reviewId,input.reviewerPrincipalId??null,now),
 ]);
 return {reviewId,ticketId:input.ticketId,reviewerPrincipalId:input.reviewerPrincipalId??null,status:"pending" as const,createdAt:now,updatedAt:now};
}
export async function updateTicketQualityReview(database:D1Database,input:{reviewId:string;actorPrincipalId:string;reviewerPrincipalId?:string|null;status?:TicketQualityStatus;score?:number|null;outcome?:TicketQualityOutcome|null;notes?:string|null;now?:Date}){
 const current=await database.prepare("SELECT review_id AS reviewId,ticket_id AS ticketId,reviewer_principal_id AS reviewerPrincipalId,status,score,outcome,notes FROM support_ticket_quality_reviews WHERE review_id=?").bind(input.reviewId).first<{reviewId:string;ticketId:string;reviewerPrincipalId:string|null;status:TicketQualityStatus;score:number|null;outcome:TicketQualityOutcome|null;notes:string|null}>();
 if(!current)throw new HttpError(404,"quality_review_not_found","The quality review was not found.");
 const reviewer=input.reviewerPrincipalId===undefined?current.reviewerPrincipalId:input.reviewerPrincipalId;
 await assertReviewer(database,reviewer);
 const status=input.status??current.status;
 const score=input.score===undefined?current.score:input.score;
 const outcome=input.outcome===undefined?current.outcome:input.outcome;
 const notes=input.notes===undefined?current.notes:(input.notes??"").trim();
 if(status==="completed"){
  if(!Number.isInteger(score)||Number(score)<1||Number(score)>5)throw new HttpError(400,"quality_score_required","A completed review requires a score from 1 to 5.");
  if(!outcome||!["pass","coaching","escalate"].includes(outcome))throw new HttpError(400,"quality_outcome_required","A completed review requires an outcome.");
  if(!notes||notes.length<10||notes.length>3000)throw new HttpError(400,"quality_notes_required","Completion notes must contain 10 to 3000 characters.");
 }
 if(status==="in_review"&&current.status==="completed")throw new HttpError(409,"quality_review_finalized","Completed reviews cannot be reopened.");
 const now=(input.now??new Date()).toISOString();const completedAt=status==="completed"?(current.status==="completed"?undefined:now):null;
 await database.batch([
  database.prepare(`UPDATE support_ticket_quality_reviews SET reviewer_principal_id=?,status=?,score=?,outcome=?,notes=?,updated_at=?,completed_at=CASE WHEN ?='completed' THEN COALESCE(completed_at,?) ELSE NULL END WHERE review_id=?`).bind(reviewer,status,score??null,outcome??null,notes??null,now,status,completedAt??now,input.reviewId),
  database.prepare(`INSERT INTO support_audit_events (audit_event_id,actor_principal_id,target_type,target_id,action,details_json,created_at)
   VALUES (lower(hex(randomblob(16))),?,'ticket_quality_review',?,'ticket.quality_review.updated',json_object('status',?,'score',?,'outcome',?,'reviewer_principal_id',?),?)`).bind(input.actorPrincipalId,input.reviewId,status,score??null,outcome??null,reviewer,now),
 ]);
 return database.prepare(`SELECT review_id AS reviewId,ticket_id AS ticketId,reviewer_principal_id AS reviewerPrincipalId,status,score,outcome,notes,created_at AS createdAt,updated_at AS updatedAt,completed_at AS completedAt FROM support_ticket_quality_reviews WHERE review_id=?`).bind(input.reviewId).first();
}
export async function listTicketQualityReviews(database:D1Database,input:{status?:string;search?:string;limit?:number}={}){
 const status=input.status??"all";if(!["all","pending","in_review","completed"].includes(status))throw new HttpError(400,"invalid_quality_status","The quality review status filter is invalid.");
 const search=(input.search??"").trim().slice(0,100);const limit=Math.max(1,Math.min(100,Math.trunc(input.limit??50)));
 const rows=await database.prepare(`SELECT r.review_id AS reviewId,r.ticket_id AS ticketId,t.ticket_number AS ticketNumber,t.subject,t.status AS ticketStatus,
  r.reviewer_principal_id AS reviewerPrincipalId,p.display_name AS reviewerName,r.status,r.score,r.outcome,r.notes,r.created_at AS createdAt,r.updated_at AS updatedAt,r.completed_at AS completedAt
  FROM support_ticket_quality_reviews r JOIN support_tickets t ON t.ticket_id=r.ticket_id
  LEFT JOIN support_principals p ON p.principal_id=r.reviewer_principal_id
  WHERE (?='all' OR r.status=?) AND (?='' OR t.ticket_number LIKE '%' || ? || '%' OR t.subject LIKE '%' || ? || '%' OR p.display_name LIKE '%' || ? || '%')
  ORDER BY CASE r.status WHEN 'pending' THEN 0 WHEN 'in_review' THEN 1 ELSE 2 END,r.updated_at DESC LIMIT ?`)
  .bind(status,status,search,search,search,search,limit).all();
 if(!rows.success)throw new HttpError(503,"quality_reviews_unavailable","Ticket quality reviews could not be loaded.");
 return {items:rows.results};
}
