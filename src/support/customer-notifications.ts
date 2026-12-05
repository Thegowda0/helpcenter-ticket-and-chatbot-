import { HttpError } from "../http/errors";

const CUSTOMER_VISIBLE_EVENTS = ["message.created","ticket.closed","ticket.reopened","ticket.archived"] as const;

export async function listCustomerNotifications(database:D1Database,principalId:string,limit=30,cursor?:string){
 let beforeCreatedAt:string|null=null,beforeEventId:string|null=null;
 if(cursor){
  try{const cursorParts=cursor.split("~");if(cursorParts.length!==2)throw new Error("invalid");beforeCreatedAt=decodeURIComponent(cursorParts[0]);beforeEventId=decodeURIComponent(cursorParts[1]);}
  catch{throw new HttpError(400,"invalid_notification_cursor","The notification cursor is invalid.");}
  if(!beforeCreatedAt||!beforeEventId||!Number.isFinite(Date.parse(beforeCreatedAt)))throw new HttpError(400,"invalid_notification_cursor","The notification cursor is invalid.");
 }
 const bounded=Math.max(1,Math.min(50,Math.trunc(limit)||30));
 const placeholders=CUSTOMER_VISIBLE_EVENTS.map(()=>"?").join(",");
 const rows=await database.prepare(`SELECT o.event_id AS eventId,o.event_type AS eventType,o.created_at AS createdAt,t.ticket_id AS ticketId,t.ticket_number AS ticketNumber,t.subject AS subject,m.sender_principal_id AS senderPrincipalId,m.content AS messageContent,CASE WHEN r.event_id IS NULL THEN 0 ELSE 1 END AS isRead FROM support_outbox_deliveries d JOIN support_outbox o ON o.event_id=d.event_id JOIN support_tickets t ON t.ticket_id=COALESCE(CASE WHEN o.aggregate_type='ticket' THEN o.aggregate_id END,json_extract(o.payload_json,'$.ticket_id'),(SELECT linked.ticket_id FROM support_tickets linked WHERE linked.human_conversation_id=o.aggregate_id ORDER BY linked.created_at ASC,linked.ticket_id ASC LIMIT 1)) LEFT JOIN support_messages m ON m.message_id=json_extract(o.payload_json,'$.message_id') LEFT JOIN support_notification_reads r ON r.event_id=o.event_id AND r.principal_id=d.principal_id WHERE d.principal_id=? AND t.customer_principal_id=? AND o.event_type IN (${placeholders}) AND (o.event_type<>'message.created' OR (m.message_id IS NOT NULL AND m.visibility='public' AND m.sender_principal_id<>?)) AND (? IS NULL OR o.created_at < ? OR (o.created_at = ? AND o.event_id < ?)) ORDER BY o.created_at DESC,o.event_id DESC LIMIT ?`).bind(principalId,principalId,...CUSTOMER_VISIBLE_EVENTS,principalId,beforeCreatedAt,beforeCreatedAt,beforeCreatedAt,beforeEventId,bounded+1).all<any>();
 if(!rows.success)throw new HttpError(503,"notifications_unavailable","Notifications could not be loaded.");
 const unread=await database.prepare(`SELECT COUNT(DISTINCT o.event_id) AS unreadCount FROM support_outbox_deliveries d JOIN support_outbox o ON o.event_id=d.event_id JOIN support_tickets t ON t.ticket_id=COALESCE(CASE WHEN o.aggregate_type='ticket' THEN o.aggregate_id END,json_extract(o.payload_json,'$.ticket_id'),(SELECT linked.ticket_id FROM support_tickets linked WHERE linked.human_conversation_id=o.aggregate_id ORDER BY linked.created_at ASC,linked.ticket_id ASC LIMIT 1)) LEFT JOIN support_notification_reads r ON r.event_id=o.event_id AND r.principal_id=d.principal_id LEFT JOIN support_messages m ON m.message_id=json_extract(o.payload_json,'$.message_id') WHERE d.principal_id=? AND t.customer_principal_id=? AND r.event_id IS NULL AND o.event_type IN (${placeholders}) AND (o.event_type<>'message.created' OR (m.message_id IS NOT NULL AND m.visibility='public' AND m.sender_principal_id<>?))`).bind(principalId,principalId,...CUSTOMER_VISIBLE_EVENTS,principalId).first<{unreadCount:number}>();
 if(!unread)throw new HttpError(503,"notifications_unavailable","The unread notification count could not be loaded.");
 const pageRows=rows.results.slice(0,bounded);
 const last=pageRows[pageRows.length-1];
 const nextCursor=rows.results.length>bounded&&last?encodeURIComponent(String(last.createdAt))+"~"+encodeURIComponent(String(last.eventId)):null;
 const items=pageRows.map(row=>({eventId:row.eventId,eventType:row.eventType,ticketId:row.ticketId,ticketNumber:row.ticketNumber,createdAt:row.createdAt,isRead:Number(row.isRead)===1,title:row.eventType==="message.created"?"New reply on your ticket":row.eventType==="ticket.closed"?"Your ticket was closed":row.eventType==="ticket.reopened"?"Your ticket was reopened":"Your ticket was archived",body:row.eventType==="message.created"?String(row.messageContent??"").slice(0,180):row.eventType==="ticket.closed"?"The support team has closed this request.":row.eventType==="ticket.reopened"?"Your support request has been reopened.":"Your support request has been archived."}));
 return {items,unreadCount:Number(unread.unreadCount)||0,nextCursor};
}

export async function markCustomerNotificationRead(database:D1Database,principalId:string,eventId:string,now=new Date()){
 const owned=await database.prepare(`SELECT o.event_id FROM support_outbox_deliveries d
  JOIN support_outbox o ON o.event_id=d.event_id
  JOIN support_tickets t ON t.ticket_id=COALESCE(CASE WHEN o.aggregate_type='ticket' THEN o.aggregate_id END,json_extract(o.payload_json,'$.ticket_id'),(SELECT linked.ticket_id FROM support_tickets linked WHERE linked.human_conversation_id=o.aggregate_id ORDER BY linked.created_at ASC,linked.ticket_id ASC LIMIT 1))
  LEFT JOIN support_messages m ON m.message_id=json_extract(o.payload_json,'$.message_id')
  WHERE d.event_id=? AND d.principal_id=? AND t.customer_principal_id=?
    AND (o.event_type IN ('ticket.closed','ticket.reopened','ticket.archived')
      OR (o.event_type='message.created' AND m.message_id IS NOT NULL
        AND m.visibility='public' AND m.sender_principal_id<>?))
  LIMIT 1`).bind(eventId,principalId,principalId,principalId).first<{event_id:string}>();
 if(!owned)throw new HttpError(404,"notification_not_found","The notification was not found.");
 const result=await database.prepare("INSERT INTO support_notification_reads (event_id,principal_id,read_at) VALUES (?,?,?) ON CONFLICT(event_id,principal_id) DO NOTHING").bind(eventId,principalId,now.toISOString()).run();
 if(!result.success)throw new HttpError(503,"notifications_update_failed","The notification could not be marked as read.");
 return {eventId,isRead:true};
}

export async function markAllCustomerNotificationsRead(database:D1Database,principalId:string,now=new Date()){
 const result=await database.prepare(`INSERT INTO support_notification_reads (event_id,principal_id,read_at) SELECT d.event_id,?,? FROM support_outbox_deliveries d JOIN support_outbox o ON o.event_id=d.event_id JOIN support_tickets t ON t.ticket_id=COALESCE(CASE WHEN o.aggregate_type='ticket' THEN o.aggregate_id END,json_extract(o.payload_json,'$.ticket_id'),(SELECT linked.ticket_id FROM support_tickets linked WHERE linked.human_conversation_id=o.aggregate_id ORDER BY linked.created_at ASC,linked.ticket_id ASC LIMIT 1)) LEFT JOIN support_notification_reads r ON r.event_id=d.event_id AND r.principal_id=d.principal_id LEFT JOIN support_messages m ON m.message_id=json_extract(o.payload_json,'$.message_id') WHERE d.principal_id=? AND t.customer_principal_id=? AND r.event_id IS NULL AND (o.event_type='ticket.closed' OR o.event_type='ticket.reopened' OR o.event_type='ticket.archived' OR (o.event_type='message.created' AND m.visibility='public' AND m.sender_principal_id<>?))`).bind(principalId,now.toISOString(),principalId,principalId,principalId).run();
 if(!result.success)throw new HttpError(503,"notifications_update_failed","Notifications could not be marked as read.");
 return {markedRead:result.meta.changes};
}
