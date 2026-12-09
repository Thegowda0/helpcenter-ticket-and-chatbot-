import { describe,expect,it } from "vitest";
import { migrations } from "../src/db/registry";
import { applyMigrations } from "../src/db/migrations";
import { listCustomerNotifications,markCustomerNotificationRead,markAllCustomerNotificationsRead } from "../src/support/customer-notifications";
import { SQLiteD1 } from "./sqlite-d1";

describe("customer notifications",()=>{
 it("lists only the customer's delivered public ticket updates and supports read state",async()=>{
  const sqlite=new SQLiteD1();const db=sqlite as unknown as D1Database;await applyMigrations(db,migrations);
  const at="2026-12-05T12:00:00.000Z";
  await sqlite.prepare("INSERT INTO support_principals (principal_id,principal_type,status,created_at,updated_at) VALUES ('cust','customer','active',?,?),('other','customer','active',?,?)").bind(at,at,at,at).run();
  await sqlite.prepare("INSERT INTO support_principals (principal_id,principal_type,status,created_at,updated_at) VALUES ('agent','agent','active',?,?)").bind(at,at).run();
  await sqlite.prepare("INSERT INTO support_conversations (conversation_id,principal_id,conversation_type,status,title,created_at,updated_at) VALUES ('conv','cust','human','active','Ticket chat',?,?)").bind(at,at).run();
  await sqlite.prepare("INSERT INTO support_tickets (ticket_id,ticket_number,customer_principal_id,human_conversation_id,subject,status,priority,last_activity_at,created_at,updated_at) VALUES ('ticket','T-1','cust','conv','Order help','active','normal',?,?,?)").bind(at,at,at).run();
  await sqlite.prepare("INSERT INTO support_messages (message_id,conversation_id,ticket_id,sender_principal_id,sender_type,visibility,message_kind,content,conversation_sequence,ticket_sequence,created_at) VALUES ('msg','conv','ticket','agent','agent','public','message','Update from support',1,1,?)").bind(at).run();
  await sqlite.prepare("INSERT INTO support_outbox (event_id,aggregate_type,aggregate_id,event_type,event_key,payload_json,status,attempts,available_at,created_at) VALUES ('evt','ticket','ticket','message.created','evt-key',?, 'delivered',0,?,?)").bind(JSON.stringify({message_id:"msg"}),at,at).run();
  await sqlite.prepare("INSERT INTO support_outbox_deliveries (event_id,principal_id,status,attempts,available_at,delivered_at) VALUES ('evt','cust','delivered',1,?,?)").bind(at,at).run();
  const listed=await listCustomerNotifications(db,"cust");expect(listed.unreadCount).toBe(1);expect(listed.items[0]).toMatchObject({eventId:"evt",ticketNumber:"T-1",isRead:false,title:"New reply on your ticket"});
  await sqlite.prepare("INSERT INTO support_messages (message_id,conversation_id,ticket_id,sender_principal_id,sender_type,visibility,message_kind,content,conversation_sequence,ticket_sequence,created_at) VALUES ('msg2','conv','ticket','agent','agent','public','message','Second update',2,2,?)").bind(at).run();
  await sqlite.prepare("INSERT INTO support_outbox (event_id,aggregate_type,aggregate_id,event_type,event_key,payload_json,status,attempts,available_at,created_at) VALUES ('evt2','ticket','ticket','message.created','evt-key-2',?, 'delivered',0,?,?)").bind(JSON.stringify({message_id:"msg2"}),at,at).run();
  await sqlite.prepare("INSERT INTO support_outbox_deliveries (event_id,principal_id,status,attempts,available_at,delivered_at) VALUES ('evt2','cust','delivered',1,?,?)").bind(at,at).run();
  const limited=await listCustomerNotifications(db,"cust",1);expect(limited.items).toHaveLength(1);expect(limited.unreadCount).toBe(2);expect(limited.nextCursor).toBeTruthy();
  const older=await listCustomerNotifications(db,"cust",1,limited.nextCursor!);expect(older.items).toHaveLength(1);expect(older.items[0].eventId).not.toBe(limited.items[0].eventId);expect(older.nextCursor).toBeNull();
  await expect(listCustomerNotifications(db,"cust",1,"%E0%A4%A~bad")).rejects.toMatchObject({status:400});
  await markCustomerNotificationRead(db,"cust","evt",new Date(at));expect((await listCustomerNotifications(db,"cust")).unreadCount).toBe(1);
  await expect(markCustomerNotificationRead(db,"other","evt",new Date(at))).rejects.toMatchObject({status:404});
  // Customer read actions must be limited to customer-visible notification events.
  await sqlite.prepare("INSERT INTO support_outbox (event_id,aggregate_type,aggregate_id,event_type,event_key,payload_json,status,attempts,available_at,created_at) VALUES ('staff-only','ticket','ticket','ticket.assigned','staff-only-key','{}','delivered',0,?,?),('internal-event','ticket','ticket','message.created','internal-key',?,'delivered',0,?,?)").bind(at,at,JSON.stringify({message_id:"internal-msg"}),at,at).run();
  await sqlite.prepare("INSERT INTO support_messages (message_id,conversation_id,ticket_id,sender_principal_id,sender_type,visibility,message_kind,content,conversation_sequence,ticket_sequence,created_at) VALUES ('internal-msg','conv','ticket','agent','agent','internal','internal_note','Private staff note',3,3,?)").bind(at).run();
  await sqlite.prepare("INSERT INTO support_outbox_deliveries (event_id,principal_id,status,attempts,available_at,delivered_at) VALUES ('staff-only','cust','delivered',1,?,?),('internal-event','cust','delivered',1,?,?)").bind(at,at,at,at).run();
  await expect(markCustomerNotificationRead(db,"cust","staff-only",new Date(at))).rejects.toMatchObject({status:404});
  await expect(markCustomerNotificationRead(db,"cust","internal-event",new Date(at))).rejects.toMatchObject({status:404});
  sqlite.close();
 });
 it("includes only customer-owned live-chat lifecycle updates in the notification centre",async()=>{
  const sqlite=new SQLiteD1();const db=sqlite as unknown as D1Database;await applyMigrations(db,migrations);
  const at="2026-12-09T18:00:00.000Z";
  await sqlite.prepare("INSERT INTO support_principals (principal_id,principal_type,status,created_at,updated_at) VALUES ('cust','customer','active',?,?),('other','customer','active',?,?),('agent','agent','active',?,?)")
   .bind(at,at,at,at,at,at).run();
  await sqlite.prepare("INSERT INTO support_conversations (conversation_id,principal_id,conversation_type,status,title,created_at,updated_at) VALUES ('live-conv','cust','human','active','Live chat',?,?),('expired-conv','cust','human','active','Expired live chat',?,?)")
   .bind(at,at,at,at).run();
  await sqlite.prepare("INSERT INTO support_live_chat_requests (live_chat_id,conversation_id,customer_principal_id,status,assigned_agent_principal_id,requested_at,accepted_at,ended_at,updated_at) VALUES ('chat-1','live-conv','cust','ended','agent',?,?,?,?),('chat-expired','expired-conv','cust','expired',NULL,?,NULL,?,?)")
   .bind(at,at,at,at,at,at,at).run();

  await sqlite.prepare("INSERT INTO support_messages (message_id,conversation_id,ticket_id,sender_principal_id,sender_type,visibility,message_kind,content,conversation_sequence,ticket_sequence,created_at) VALUES ('live-message','live-conv',NULL,'agent','agent','public','message','A support agent replied.',1,NULL,?),('private-live-message','live-conv',NULL,'agent','agent','internal','internal_note','Private staff note.',2,NULL,?)")
   .bind(at,at).run();
  await sqlite.prepare("UPDATE support_conversations SET status='closed' WHERE conversation_id IN ('live-conv','expired-conv')").run();

  const events=[
   ["chat-message","live-conv","message.created",{message_id:"live-message"}],
   ["chat-private-message","live-conv","message.created",{message_id:"private-live-message"}],
   ["chat-accepted","live-conv","live_chat.accepted",{live_chat_id:"chat-1"}],
   ["chat-transferred","live-conv","live_chat.transferred",{live_chat_id:"chat-1",conversation_id:"live-conv"}],
   ["chat-ended","live-conv","live_chat.ended",{live_chat_id:"chat-1",ended_by:"customer"}],
   ["chat-expired","expired-conv","live_chat.expired",{live_chat_id:"chat-expired",reason:"queue_timeout"}],
   ["chat-declined","live-conv","live_chat.declined",{live_chat_id:"chat-1"}],
  ] as const;
  for(const [eventId,conversationId,eventType,payload] of events){
   await sqlite.prepare("INSERT INTO support_outbox (event_id,aggregate_type,aggregate_id,event_type,event_key,payload_json,status,attempts,available_at,created_at) VALUES (?,'conversation',?,?,?,?,'delivered',0,?,?)")
    .bind(eventId,conversationId,eventType,eventId,JSON.stringify(payload),at,at).run();
   await sqlite.prepare("INSERT INTO support_outbox_deliveries (event_id,principal_id,status,attempts,available_at,delivered_at) VALUES (?,'cust','delivered',1,?,?)")
    .bind(eventId,at,at).run();
  }

  const listed=await listCustomerNotifications(db,"cust");
  expect(listed.items).toHaveLength(5);
  expect(listed.unreadCount).toBe(5);
  const byId=new Map(listed.items.map(item=>[item.eventId,item]));
  expect(byId.get("chat-message")).toMatchObject({
   liveChatId:"chat-1",conversationId:"live-conv",title:"New message in your live chat",
   body:"A support agent replied.",
  });
  expect(byId.has("chat-private-message")).toBe(false);
  expect(byId.get("chat-accepted")).toMatchObject({
   liveChatId:"chat-1",conversationId:"live-conv",title:"A support agent joined your live chat",
  });
  expect(byId.get("chat-transferred")?.title).toBe("Your live chat was transferred");
  expect(byId.get("chat-ended")?.title).toBe("Your live chat has ended");
  expect(byId.get("chat-expired")?.title).toBe("Your live chat request expired");
  expect(byId.has("chat-declined")).toBe(false);

  await markCustomerNotificationRead(db,"cust","chat-accepted",new Date(at));
  expect((await listCustomerNotifications(db,"cust")).unreadCount).toBe(4);
  expect((await listCustomerNotifications(db,"other")).items).toHaveLength(0);
  await expect(markCustomerNotificationRead(db,"other","chat-accepted",new Date(at))).rejects.toMatchObject({status:404});
  await markAllCustomerNotificationsRead(db,"cust",new Date(at));
  expect((await listCustomerNotifications(db,"cust")).unreadCount).toBe(0);
  sqlite.close();
 });
});
