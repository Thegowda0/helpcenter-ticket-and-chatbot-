import { HttpError } from "../http/errors";

const CUSTOMER_TICKET_EVENTS = ["message.created","ticket.closed","ticket.reopened","ticket.archived"] as const;
const CUSTOMER_LIVE_CHAT_EVENTS = ["message.created","live_chat.accepted","live_chat.transferred","live_chat.ended","live_chat.expired"] as const;

const CUSTOMER_NOTIFICATION_JOINS = `
  FROM support_outbox_deliveries d
  JOIN support_outbox o ON o.event_id=d.event_id
  LEFT JOIN support_tickets t ON t.ticket_id=COALESCE(
    CASE WHEN o.aggregate_type='ticket' THEN o.aggregate_id END,
    json_extract(o.payload_json,'$.ticket_id'),
    (SELECT linked.ticket_id FROM support_tickets linked
      WHERE linked.human_conversation_id=o.aggregate_id
      ORDER BY linked.created_at ASC,linked.ticket_id ASC LIMIT 1)
  )
  LEFT JOIN support_live_chat_requests lc
    ON lc.conversation_id=COALESCE(
      json_extract(o.payload_json,'$.conversation_id'),
      CASE WHEN o.aggregate_type='conversation' THEN o.aggregate_id END
    )
    AND lc.customer_principal_id=d.principal_id
  LEFT JOIN support_messages m ON m.message_id=json_extract(o.payload_json,'$.message_id')
  LEFT JOIN support_notification_reads r ON r.event_id=o.event_id AND r.principal_id=d.principal_id
`;

const TICKET_EVENT_SLOTS = CUSTOMER_TICKET_EVENTS.map(() => "?").join(",");
const LIVE_CHAT_EVENT_SLOTS = CUSTOMER_LIVE_CHAT_EVENTS.map(() => "?").join(",");

const CUSTOMER_OWNED_EVENT_FILTER = `(
  (t.ticket_id IS NOT NULL AND t.customer_principal_id=? AND o.event_type IN (${TICKET_EVENT_SLOTS}))
  OR
  (lc.live_chat_id IS NOT NULL AND lc.customer_principal_id=? AND o.event_type IN (${LIVE_CHAT_EVENT_SLOTS}))
) AND (
  o.event_type<>'message.created'
  OR (m.message_id IS NOT NULL AND m.visibility='public' AND m.sender_principal_id<>?)
)`;

function customerFilterBindings(principalId:string) {
  return [
    principalId,
    ...CUSTOMER_TICKET_EVENTS,
    principalId,
    ...CUSTOMER_LIVE_CHAT_EVENTS,
    principalId,
  ];
}

function notificationCopy(row:{eventType:string;ticketId:string|null;messageContent:string|null}) {
  if(row.eventType==="message.created") {
    return row.ticketId
      ? {title:"New reply on your ticket",body:String(row.messageContent??"").slice(0,180)}
      : {title:"New message in your live chat",body:String(row.messageContent??"").slice(0,180)};
  }
  switch(row.eventType) {
    case "ticket.closed":
      return {title:"Your ticket was closed",body:"The support team has closed this request."};
    case "ticket.reopened":
      return {title:"Your ticket was reopened",body:"Your support request has been reopened."};
    case "live_chat.accepted":
      return {title:"A support agent joined your live chat",body:"Your live chat is now connected to a support agent."};
    case "live_chat.transferred":
      return {title:"Your live chat was transferred",body:"Another support agent is now handling your chat."};
    case "live_chat.ended":
      return {title:"Your live chat has ended",body:"The support conversation has been closed. You can review the conversation from your support home."};
    case "live_chat.expired":
      return {title:"Your live chat request expired",body:"We could not connect you to an agent before the waiting limit. You can start another chat or create a support ticket."};
    default:
      return {title:"Your ticket was archived",body:"Your support request has been archived."};
  }
}

export async function listCustomerNotifications(database:D1Database,principalId:string,limit=30,cursor?:string){
 let beforeCreatedAt:string|null=null,beforeEventId:string|null=null;
 if(cursor){
  try{const cursorParts=cursor.split("~");if(cursorParts.length!==2)throw new Error("invalid");beforeCreatedAt=decodeURIComponent(cursorParts[0]);beforeEventId=decodeURIComponent(cursorParts[1]);}
  catch{throw new HttpError(400,"invalid_notification_cursor","The notification cursor is invalid.");}
  if(!beforeCreatedAt||!beforeEventId||!Number.isFinite(Date.parse(beforeCreatedAt)))throw new HttpError(400,"invalid_notification_cursor","The notification cursor is invalid.");
 }
 const bounded=Math.max(1,Math.min(50,Math.trunc(limit)||30));
 const rows=await database.prepare(`SELECT
    o.event_id AS eventId,o.event_type AS eventType,o.created_at AS createdAt,
    t.ticket_id AS ticketId,t.ticket_number AS ticketNumber,t.subject AS subject,
    lc.live_chat_id AS liveChatId,lc.conversation_id AS conversationId,
    lc.status AS liveChatStatus,
    m.sender_principal_id AS senderPrincipalId,m.content AS messageContent,
    CASE WHEN r.event_id IS NULL THEN 0 ELSE 1 END AS isRead
  ${CUSTOMER_NOTIFICATION_JOINS}
  WHERE d.principal_id=? AND ${CUSTOMER_OWNED_EVENT_FILTER}
    AND (? IS NULL OR o.created_at < ? OR (o.created_at = ? AND o.event_id < ?))
  ORDER BY o.created_at DESC,o.event_id DESC LIMIT ?`)
  .bind(principalId,...customerFilterBindings(principalId),beforeCreatedAt,beforeCreatedAt,beforeCreatedAt,beforeEventId,bounded+1)
  .all<any>();
 if(!rows.success)throw new HttpError(503,"notifications_unavailable","Notifications could not be loaded.");

 const unread=await database.prepare(`SELECT COUNT(DISTINCT o.event_id) AS unreadCount
  ${CUSTOMER_NOTIFICATION_JOINS}
  WHERE d.principal_id=? AND r.event_id IS NULL AND ${CUSTOMER_OWNED_EVENT_FILTER}`)
  .bind(principalId,...customerFilterBindings(principalId))
  .first<{unreadCount:number}>();
 if(!unread)throw new HttpError(503,"notifications_unavailable","The unread notification count could not be loaded.");

 const pageRows=rows.results.slice(0,bounded);
 const last=pageRows[pageRows.length-1];
 const nextCursor=rows.results.length>bounded&&last?encodeURIComponent(String(last.createdAt))+"~"+encodeURIComponent(String(last.eventId)):null;
 const items=pageRows.map(row=>{
  const copy=notificationCopy(row);
  return {
    eventId:row.eventId,eventType:row.eventType,
    ticketId:row.ticketId??null,ticketNumber:row.ticketNumber??null,
    liveChatId:row.liveChatId??null,conversationId:row.conversationId??null,
    createdAt:row.createdAt,isRead:Number(row.isRead)===1,
    title:copy.title,body:copy.body,
  };
 });
 return {items,unreadCount:Number(unread.unreadCount)||0,nextCursor};
}

export async function markCustomerNotificationRead(database:D1Database,principalId:string,eventId:string,now=new Date()){
 const owned=await database.prepare(`SELECT o.event_id
  ${CUSTOMER_NOTIFICATION_JOINS}
  WHERE d.event_id=? AND d.principal_id=? AND ${CUSTOMER_OWNED_EVENT_FILTER}
  LIMIT 1`)
  .bind(eventId,principalId,...customerFilterBindings(principalId))
  .first<{event_id:string}>();
 if(!owned)throw new HttpError(404,"notification_not_found","The notification was not found.");
 const result=await database.prepare("INSERT INTO support_notification_reads (event_id,principal_id,read_at) VALUES (?,?,?) ON CONFLICT(event_id,principal_id) DO NOTHING")
  .bind(eventId,principalId,now.toISOString()).run();
 if(!result.success)throw new HttpError(503,"notifications_update_failed","The notification could not be marked as read.");
 return {eventId,isRead:true};
}

export async function markAllCustomerNotificationsRead(database:D1Database,principalId:string,now=new Date()){
 const result=await database.prepare(`INSERT INTO support_notification_reads (event_id,principal_id,read_at)
  SELECT d.event_id,?,?
  ${CUSTOMER_NOTIFICATION_JOINS}
  WHERE d.principal_id=? AND r.event_id IS NULL AND ${CUSTOMER_OWNED_EVENT_FILTER}`)
  .bind(principalId,now.toISOString(),principalId,...customerFilterBindings(principalId)).run();
 if(!result.success)throw new HttpError(503,"notifications_update_failed","Notifications could not be marked as read.");
 return {markedRead:result.meta.changes};
}
