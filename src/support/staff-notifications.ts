import { HttpError } from "../http/errors";

const STAFF_EVENTS = [
 "message.created","ticket.created","ticket.assigned","ticket.priority_changed","ticket.closed","ticket.reopened","ticket.archived",
 "live_chat.requested","live_chat.accepted","live_chat.transferred","live_chat.ended","live_chat.declined","live_chat.expired",
 "ticket.sla_escalated","ticket.sla_escalation_level","team.message.created",
] as const;

function eventCopy(eventType:string){
 const copy:Record<string,{title:string;body:string}>={
  "message.created":{title:"New support message",body:"A new message was added to a support conversation."},
  "ticket.created":{title:"New support ticket",body:"A customer support ticket needs attention."},
  "ticket.assigned":{title:"Ticket assignment updated",body:"A support ticket assignment has changed."},
  "ticket.priority_changed":{title:"Ticket priority updated",body:"A support ticket priority has changed."},
  "ticket.closed":{title:"Ticket closed",body:"A support ticket has been closed."},
  "ticket.reopened":{title:"Ticket reopened",body:"A support ticket has been reopened."},
  "ticket.archived":{title:"Ticket archived",body:"A support ticket has been archived."},
  "live_chat.requested":{title:"Customer waiting for support",body:"A customer is waiting in the live-chat queue."},
  "live_chat.accepted":{title:"Live chat connected",body:"A live-chat request has been accepted."},
  "live_chat.transferred":{title:"Live chat transferred",body:"A live chat has been transferred."},
  "live_chat.ended":{title:"Live chat ended",body:"A live chat has ended."},
  "live_chat.declined":{title:"Live chat returned to queue",body:"A live-chat request is available for another agent."},
  "live_chat.expired":{title:"Live-chat request expired",body:"A waiting live-chat request has expired."},
  "ticket.sla_escalated":{title:"SLA escalation",body:"A support ticket requires escalation attention."},
  "ticket.sla_escalation_level":{title:"SLA escalation update",body:"A support ticket has reached an escalation threshold."},
  "team.message.created":{title:"New Team message",body:"A colleague sent a message in an internal Team conversation."},
 };
 return copy[eventType]??{title:"HelpCenter update",body:"A support update needs your attention."};
}

export async function listStaffNotifications(database:D1Database,principalId:string,limit=30,cursor?:string){
 let beforeCreatedAt:string|null=null,beforeEventId:string|null=null;
 if(cursor){
  try{const cursorParts=cursor.split("~");if(cursorParts.length!==2)throw new Error("invalid");beforeCreatedAt=decodeURIComponent(cursorParts[0]);beforeEventId=decodeURIComponent(cursorParts[1]);}
  catch{throw new HttpError(400,"invalid_notification_cursor","The notification cursor is invalid.");}
  if(!beforeCreatedAt||!beforeEventId||!Number.isFinite(Date.parse(beforeCreatedAt)))throw new HttpError(400,"invalid_notification_cursor","The notification cursor is invalid.");
 }
 const bounded=Math.max(1,Math.min(50,Math.trunc(limit)||30));
 const placeholders=STAFF_EVENTS.map(()=>"?").join(",");
 const rows=await database.prepare(`SELECT o.event_id AS eventId,o.event_type AS eventType,o.created_at AS createdAt,
  t.ticket_id AS ticketId,t.ticket_number AS ticketNumber,lc.live_chat_id AS liveChatId,
  CASE WHEN r.event_id IS NULL THEN 0 ELSE 1 END AS isRead,
  CASE WHEN o.event_type='team.message.created' THEN json_extract(o.payload_json,'$.team_conversation_id') ELSE NULL END AS teamConversationId
  FROM support_outbox_deliveries d JOIN support_outbox o ON o.event_id=d.event_id
  LEFT JOIN support_tickets t ON t.ticket_id=COALESCE(CASE WHEN o.aggregate_type='ticket' THEN o.aggregate_id END,json_extract(o.payload_json,'$.ticket_id'),(SELECT linked.ticket_id FROM support_tickets linked WHERE linked.human_conversation_id=o.aggregate_id ORDER BY linked.created_at ASC,linked.ticket_id ASC LIMIT 1))
  LEFT JOIN support_live_chat_requests lc ON lc.conversation_id=COALESCE(t.human_conversation_id,json_extract(o.payload_json,'$.conversation_id'),CASE WHEN o.aggregate_type='conversation' THEN o.aggregate_id END)
  LEFT JOIN support_notification_reads r ON r.event_id=o.event_id AND r.principal_id=d.principal_id
  WHERE d.principal_id=? AND o.event_type IN (${placeholders})
  AND (? IS NULL OR o.created_at < ? OR (o.created_at = ? AND o.event_id < ?)) ORDER BY o.created_at DESC,o.event_id DESC LIMIT ?`).bind(principalId,...STAFF_EVENTS,beforeCreatedAt,beforeCreatedAt,beforeCreatedAt,beforeEventId,bounded+1).all<any>();
 if(!rows.success)throw new HttpError(503,"notifications_unavailable","Staff notifications could not be loaded.");
 const unread=await database.prepare(`SELECT COUNT(DISTINCT o.event_id) AS unreadCount FROM support_outbox_deliveries d
  JOIN support_outbox o ON o.event_id=d.event_id
  LEFT JOIN support_notification_reads r ON r.event_id=o.event_id AND r.principal_id=d.principal_id
  WHERE d.principal_id=? AND r.event_id IS NULL AND o.event_type IN (${placeholders})`).bind(principalId,...STAFF_EVENTS).first<{unreadCount:number}>();
 if(!unread)throw new HttpError(503,"notifications_unavailable","The unread notification count could not be loaded.");
 const pageRows=rows.results.slice(0,bounded);
 const last=pageRows[pageRows.length-1];
 const nextCursor=rows.results.length>bounded&&last?encodeURIComponent(String(last.createdAt))+"~"+encodeURIComponent(String(last.eventId)):null;
 const items=pageRows.map(row=>{
  const copy=eventCopy(String(row.eventType));
  const target=row.teamConversationId?"/agent/team.html?conversation="+encodeURIComponent(String(row.teamConversationId)):row.ticketId?"/agent.html?ticket="+encodeURIComponent(String(row.ticketId)):row.liveChatId?"/agent.html?chat="+encodeURIComponent(String(row.liveChatId))+((row.eventType==="live_chat.requested"||row.eventType==="live_chat.declined")?"&queue=waiting":""):"/agent.html";
  return {eventId:row.eventId,eventType:row.eventType,ticketId:row.ticketId??null,ticketNumber:row.ticketNumber??null,liveChatId:row.liveChatId??null,teamConversationId:row.teamConversationId??null,createdAt:row.createdAt,isRead:Number(row.isRead)===1,title:copy.title,body:copy.body,url:target};
 });
 return {items,unreadCount:Number(unread.unreadCount)||0,nextCursor};
}

export async function markStaffNotificationRead(database:D1Database,principalId:string,eventId:string,now=new Date()){
 const owned=await database.prepare(`SELECT d.event_id FROM support_outbox_deliveries d JOIN support_outbox o ON o.event_id=d.event_id
  WHERE d.event_id=? AND d.principal_id=? AND o.event_type IN (${STAFF_EVENTS.map(()=>"?").join(",")}) LIMIT 1`).bind(eventId,principalId,...STAFF_EVENTS).first<{event_id:string}>();
 if(!owned)throw new HttpError(404,"notification_not_found","The notification was not found.");
 const result=await database.prepare("INSERT INTO support_notification_reads(event_id,principal_id,read_at) VALUES (?,?,?) ON CONFLICT(event_id,principal_id) DO NOTHING").bind(eventId,principalId,now.toISOString()).run();
 if(!result.success)throw new HttpError(503,"notifications_update_failed","The notification could not be marked as read.");
 return {eventId,isRead:true};
}

export async function markAllStaffNotificationsRead(database:D1Database,principalId:string,now=new Date()){
 const placeholders=STAFF_EVENTS.map(()=>"?").join(",");
 const result=await database.prepare(`INSERT INTO support_notification_reads(event_id,principal_id,read_at)
  SELECT d.event_id,?,? FROM support_outbox_deliveries d JOIN support_outbox o ON o.event_id=d.event_id
  LEFT JOIN support_notification_reads r ON r.event_id=d.event_id AND r.principal_id=d.principal_id
  WHERE d.principal_id=? AND r.event_id IS NULL AND o.event_type IN (${placeholders})`).bind(principalId,now.toISOString(),principalId,...STAFF_EVENTS).run();
 if(!result.success)throw new HttpError(503,"notifications_update_failed","Staff notifications could not be marked as read.");
 return {markedRead:result.meta.changes};
}
