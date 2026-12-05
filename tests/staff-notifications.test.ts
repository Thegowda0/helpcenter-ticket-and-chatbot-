import { describe,expect,it } from "vitest";
import { migrations } from "../src/db/registry";
import { applyMigrations } from "../src/db/migrations";
import { listStaffNotifications,markStaffNotificationRead,markAllStaffNotificationsRead } from "../src/support/staff-notifications";
import { SQLiteD1 } from "./sqlite-d1";

describe("staff notification inbox",()=>{
 it("lists only notifications delivered to the signed-in staff member and persists read state",async()=>{
  const sqlite=new SQLiteD1();const db=sqlite as unknown as D1Database;await applyMigrations(db,migrations);
  const at="2026-12-05T12:00:00.000Z";
  await sqlite.prepare("INSERT INTO support_principals(principal_id,principal_type,status,created_at,updated_at) VALUES ('customer','customer','active',?,?),('agent-a','agent','active',?,?),('agent-b','agent','active',?,?)").bind(at,at,at,at,at,at).run();
  await sqlite.prepare("INSERT INTO support_conversations(conversation_id,principal_id,conversation_type,status,title,created_at,updated_at) VALUES ('conv','customer','human','active','Order help',?,?)").bind(at,at).run();
  await sqlite.prepare("INSERT INTO support_tickets(ticket_id,ticket_number,customer_principal_id,human_conversation_id,subject,status,priority,last_activity_at,created_at,updated_at) VALUES ('ticket','T-42','customer','conv','Order help','active','normal',?,?,?)").bind(at,at,at).run();
  await sqlite.prepare("INSERT INTO support_outbox(event_id,aggregate_type,aggregate_id,event_type,event_key,payload_json,status,attempts,available_at,created_at) VALUES ('event-message','ticket','ticket','message.created','message-key',?,'delivered',0,?,?),('event-assigned','ticket','ticket','ticket.assigned','assigned-key','{}','delivered',0,?,?)").bind(JSON.stringify({message_id:"message-1"}),at,at,at,at).run();
  await sqlite.prepare("INSERT INTO support_messages(message_id,conversation_id,ticket_id,sender_principal_id,sender_type,visibility,message_kind,content,conversation_sequence,ticket_sequence,created_at) VALUES ('message-1','conv','ticket','customer','customer','public','message','Customer update',1,1,?)").bind(at).run();
  await sqlite.prepare("INSERT INTO support_outbox_deliveries(event_id,principal_id,status,attempts,available_at,delivered_at) VALUES ('event-message','agent-a','delivered',1,?,?),('event-assigned','agent-a','delivered',1,?,?),('event-message','agent-b','delivered',1,?,?)").bind(at,at,at,at,at,at).run();
  const listed=await listStaffNotifications(db,"agent-a");
  expect(listed.unreadCount).toBe(2);
  expect(listed.items).toHaveLength(2);
  const firstPage=await listStaffNotifications(db,"agent-a",1);expect(firstPage.items).toHaveLength(1);expect(firstPage.nextCursor).toBeTruthy();
  const secondPage=await listStaffNotifications(db,"agent-a",1,firstPage.nextCursor!);expect(secondPage.items).toHaveLength(1);expect(secondPage.items[0].eventId).not.toBe(firstPage.items[0].eventId);expect(secondPage.nextCursor).toBeNull();
  await expect(listStaffNotifications(db,"agent-a",1,"bad%xx~id")).rejects.toMatchObject({status:400});
  expect(listed.items.find(item=>item.eventId==="event-assigned")).toMatchObject({ticketId:"ticket",ticketNumber:"T-42",title:"Ticket assignment updated",isRead:false,url:"/agent.html?ticket=ticket"});
  await markStaffNotificationRead(db,"agent-a","event-message",new Date(at));
  expect((await listStaffNotifications(db,"agent-a")).unreadCount).toBe(1);
  await expect(markStaffNotificationRead(db,"agent-a","not-owned",new Date(at))).rejects.toMatchObject({status:404});
  const all=await markAllStaffNotificationsRead(db,"agent-a",new Date(at));
  expect(all.markedRead).toBe(1);
  expect((await listStaffNotifications(db,"agent-a")).unreadCount).toBe(0);
  expect((await listStaffNotifications(db,"agent-b")).unreadCount).toBe(1);
  sqlite.close();
 });
});
