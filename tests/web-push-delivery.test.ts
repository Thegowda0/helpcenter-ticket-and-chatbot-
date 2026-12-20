import { describe,expect,it,vi } from "vitest";
import { migrations } from "../src/db/registry";
import { applyMigrations } from "../src/db/migrations";
import { enqueueWebPushDeliveries, flushWebPushDeliveries } from "../src/support/web-push-delivery";
import { SQLiteD1 } from "./sqlite-d1";

const b64=(bytes:Uint8Array)=>btoa(String.fromCharCode(...bytes)).replace(/\+/g,"-").replace(/\//g,"_").replace(/=+$/,"");
describe("encrypted Web Push delivery",()=>{
 it("encrypts a notification, signs VAPID authorization and acknowledges delivery",async()=>{
  const sqlite=new SQLiteD1();const db=sqlite as unknown as D1Database;await applyMigrations(db,migrations);
  const at="2026-12-05T12:00:00.000Z";
  await sqlite.prepare("INSERT INTO support_principals(principal_id,principal_type,status,created_at,updated_at) VALUES ('customer','customer','active',?,?)").bind(at,at).run();
  await sqlite.prepare("INSERT INTO support_conversations(conversation_id,principal_id,conversation_type,status,title,created_at,updated_at) VALUES ('conv','customer','human','active','Support',?,?)").bind(at,at).run();
  await sqlite.prepare("INSERT INTO support_tickets(ticket_id,ticket_number,customer_principal_id,human_conversation_id,subject,status,priority,last_activity_at,created_at,updated_at) VALUES ('ticket','T-1','customer','conv','Order help','active','normal',?,?,?)").bind(at,at,at).run();
  await sqlite.prepare("INSERT INTO support_outbox(event_id,aggregate_type,aggregate_id,event_type,event_key,payload_json,status,attempts,available_at,created_at) VALUES ('evt','ticket','ticket','message.created','msg:evt','{}','delivered',0,?,?)").bind(at,at).run();
  const browserKeys=await crypto.subtle.generateKey({name:"ECDH",namedCurve:"P-256"},true,["deriveBits"]);
  const p256dh=b64(new Uint8Array(await crypto.subtle.exportKey("raw",browserKeys.publicKey)));
  const auth=b64(crypto.getRandomValues(new Uint8Array(16)));
  await sqlite.prepare("INSERT INTO support_push_subscriptions(subscription_id,principal_id,endpoint,p256dh,auth_secret,created_at,updated_at) VALUES ('sub','customer','https://push.example.test/send',?,?,?,?)").bind(p256dh,auth,at,at).run();
  await sqlite.prepare("INSERT INTO support_web_push_deliveries(event_id,subscription_id,principal_id,status,attempts,available_at) VALUES ('evt','sub','customer','pending',0,?)").bind(at).run();
  const vapid=await crypto.subtle.generateKey({name:"ECDSA",namedCurve:"P-256"},true,["sign","verify"]);
  const jwk=await crypto.subtle.exportKey("jwk",vapid.privateKey);
  const publicKey=b64(new Uint8Array(await crypto.subtle.exportKey("raw",vapid.publicKey)));
  const privateKey=jwk.d!;
  const fetcher=vi.fn(async(input:RequestInfo|URL,_init?:RequestInit)=>{const url=String(input);return new Response(null,{status:url.endsWith("/gone")?410:url.endsWith("/throttle")?429:url.endsWith("/bad-request")?400:201});});
  await sqlite.prepare("INSERT INTO support_push_subscriptions(subscription_id,principal_id,endpoint,p256dh,auth_secret,revoked_at,created_at,updated_at) VALUES ('sub-revoked','customer','https://push.example.test/revoked',?,?,?, ?,?)").bind(p256dh,auth,at,at,at).run();
  await sqlite.prepare("INSERT INTO support_web_push_deliveries(event_id,subscription_id,principal_id,status,attempts,available_at) VALUES ('evt','sub-revoked','customer','pending',0,?)").bind(at).run();
  await sqlite.prepare("INSERT INTO support_push_subscriptions(subscription_id,principal_id,endpoint,p256dh,auth_secret,expiration_time,created_at,updated_at) VALUES ('sub-expired','customer','https://push.example.test/expired',?,?,?, ?,?)").bind(p256dh,auth,Date.parse(at)-1,at,at).run();
  await sqlite.prepare("INSERT INTO support_web_push_deliveries(event_id,subscription_id,principal_id,status,attempts,available_at) VALUES ('evt','sub-expired','customer','pending',0,?)").bind(at).run();
  for(const [id,path] of [["sub-gone","gone"],["sub-throttle","throttle"],["sub-bad","bad-request"]] as const){
   await sqlite.prepare("INSERT INTO support_push_subscriptions(subscription_id,principal_id,endpoint,p256dh,auth_secret,created_at,updated_at) VALUES (?, 'customer', ?, ?, ?, ?, ?)").bind(id,"https://push.example.test/"+path,p256dh,auth,at,at).run();
   await sqlite.prepare("INSERT INTO support_web_push_deliveries(event_id,subscription_id,principal_id,status,attempts,available_at) VALUES ('evt',?,'customer','pending',0,?)").bind(id,at).run();
  }
  const result=await flushWebPushDeliveries({DB:db,WEB_PUSH_VAPID_PUBLIC_KEY:publicKey,WEB_PUSH_VAPID_PRIVATE_KEY:privateKey,WEB_PUSH_SUBJECT:"mailto:help@example.test"},{now:new Date(at),fetcher});
  expect(result).toMatchObject({processed:6,delivered:1,retried:1,expired:3,failed:1});
  const revokedDelivery=await sqlite.prepare("SELECT status,lease_owner,lease_expires_at FROM support_web_push_deliveries WHERE subscription_id='sub-revoked'").first<{status:string;lease_owner:string|null;lease_expires_at:string|null}>();
  expect(revokedDelivery).toEqual({status:"dead",lease_owner:null,lease_expires_at:null});
  const gone=await sqlite.prepare("SELECT d.status,s.revoked_at FROM support_web_push_deliveries d JOIN support_push_subscriptions s USING(subscription_id) WHERE d.subscription_id='sub-gone'").first<{status:string;revoked_at:string|null}>();
  expect(gone?.status).toBe("dead");expect(gone?.revoked_at).toBe(at);
  const expired=await sqlite.prepare("SELECT status,lease_owner,lease_expires_at FROM support_web_push_deliveries WHERE subscription_id='sub-expired'").first<{status:string;lease_owner:string|null;lease_expires_at:string|null}>();
  expect(expired).toEqual({status:"dead",lease_owner:null,lease_expires_at:null});
  const throttled=await sqlite.prepare("SELECT status,attempts,available_at FROM support_web_push_deliveries WHERE subscription_id='sub-throttle'").first<{status:string;attempts:number;available_at:string}>();
  expect(throttled).toEqual({status:"pending",attempts:1,available_at:"2026-12-05T12:00:10.000Z"});
  const bad=await sqlite.prepare("SELECT status,attempts FROM support_web_push_deliveries WHERE subscription_id='sub-bad'").first<{status:string;attempts:number}>();
  expect(bad).toEqual({status:"dead",attempts:1});
  const delivery=await sqlite.prepare("SELECT status FROM support_web_push_deliveries WHERE event_id='evt' AND subscription_id='sub'").first<{status:string}>();
  expect(delivery?.status).toBe("delivered");
  const init=fetcher.mock.calls[0]?.[1];
  expect(new Headers(init?.headers).get("authorization")).toMatch(/^vapid t=/);
  expect(init?.headers).toMatchObject({"Content-Encoding":"aes128gcm","TTL":"86400"});
  expect(init?.signal).toBeInstanceOf(AbortSignal);
  expect((init?.signal as AbortSignal).aborted).toBe(false);
  expect((init?.body as Uint8Array).length).toBeGreaterThan(100);
  sqlite.close();
 });
 it("moves a delivery to the dead-letter state after the final retryable provider failure",async()=>{
  const sqlite=new SQLiteD1();const db=sqlite as unknown as D1Database;await applyMigrations(db,migrations);
  const at="2026-12-05T12:00:00.000Z";
  await sqlite.prepare("INSERT INTO support_principals(principal_id,principal_type,status,created_at,updated_at) VALUES ('customer-final','customer','active',?,?)").bind(at,at).run();
  await sqlite.prepare("INSERT INTO support_outbox(event_id,aggregate_type,aggregate_id,event_type,event_key,payload_json,status,attempts,available_at,created_at) VALUES ('final-event','ticket','ticket','ticket.closed','final-event','{}','delivered',0,?,?)").bind(at,at).run();
  const browserKeys=await crypto.subtle.generateKey({name:"ECDH",namedCurve:"P-256"},true,["deriveBits"]);
  const p256dh=b64(new Uint8Array(await crypto.subtle.exportKey("raw",browserKeys.publicKey)));
  const auth=b64(crypto.getRandomValues(new Uint8Array(16)));
  await sqlite.prepare("INSERT INTO support_push_subscriptions(subscription_id,principal_id,endpoint,p256dh,auth_secret,created_at,updated_at) VALUES ('final-sub','customer-final','https://push.example.test/final',?,?,?,?)").bind(p256dh,auth,at,at).run();
  await sqlite.prepare("INSERT INTO support_web_push_deliveries(event_id,subscription_id,principal_id,status,attempts,available_at) VALUES ('final-event','final-sub','customer-final','pending',9,?)").bind(at).run();
  const vapid=await crypto.subtle.generateKey({name:"ECDSA",namedCurve:"P-256"},true,["sign","verify"]);
  const jwk=await crypto.subtle.exportKey("jwk",vapid.privateKey);
  const publicKey=b64(new Uint8Array(await crypto.subtle.exportKey("raw",vapid.publicKey)));
  const fetcher=vi.fn(async()=>new Response("temporarily unavailable",{status:503}));
  const result=await flushWebPushDeliveries({DB:db,WEB_PUSH_VAPID_PUBLIC_KEY:publicKey,WEB_PUSH_VAPID_PRIVATE_KEY:jwk.d!,WEB_PUSH_SUBJECT:"mailto:help@example.test"},{now:new Date(at),fetcher});
  expect(result).toMatchObject({processed:1,delivered:0,retried:0,failed:1});
  const delivery=await sqlite.prepare("SELECT status,attempts,last_error,lease_owner,lease_expires_at FROM support_web_push_deliveries WHERE event_id='final-event'").first<{status:string;attempts:number;last_error:string;lease_owner:string|null;lease_expires_at:string|null}>();
  expect(delivery).toMatchObject({status:"dead",attempts:10,last_error:"Push service HTTP 503",lease_owner:null,lease_expires_at:null});
  const subscription=await sqlite.prepare("SELECT failure_count FROM support_push_subscriptions WHERE subscription_id='final-sub'").first<{failure_count:number}>();
  expect(subscription?.failure_count).toBe(1);
  sqlite.close();
 });

 it("retires queued deliveries when a browser endpoint is rebound to another principal",async()=>{
  const sqlite=new SQLiteD1();const db=sqlite as unknown as D1Database;await applyMigrations(db,migrations);
  const at="2026-12-05T12:00:00.000Z",key="A".repeat(87),auth="B".repeat(22);
  await sqlite.prepare("INSERT INTO support_principals(principal_id,principal_type,status,created_at,updated_at) VALUES ('customer','customer','active',?,?),('agent','agent','active',?,?)").bind(at,at,at,at).run();
  await sqlite.prepare("INSERT INTO support_outbox(event_id,aggregate_type,aggregate_id,event_type,event_key,payload_json,status,attempts,available_at,created_at) VALUES ('rebound-evt','conversation','conv','message.created','rebound-1','{}','pending',0,?,?)").bind(at,at).run();
  await sqlite.prepare("INSERT INTO support_push_subscriptions(subscription_id,principal_id,endpoint,p256dh,auth_secret,created_at,updated_at) VALUES ('rebound-sub','agent','https://push.example.test/rebound',?,?,?,?)").bind(key,auth,at,at).run();
  await sqlite.prepare("INSERT INTO support_web_push_deliveries(event_id,subscription_id,principal_id,status,attempts,available_at) VALUES ('rebound-evt','rebound-sub','customer','pending',0,?)").bind(at).run();
  const fetcher=vi.fn(async()=>new Response(null,{status:201}));
  const result=await flushWebPushDeliveries({DB:db,WEB_PUSH_VAPID_PUBLIC_KEY:"unused",WEB_PUSH_VAPID_PRIVATE_KEY:"unused",WEB_PUSH_SUBJECT:"mailto:help@example.test"},{now:new Date(at),fetcher});
  expect(result).toMatchObject({processed:1,delivered:0,expired:1});
  expect(fetcher).not.toHaveBeenCalled();
  const delivery=await sqlite.prepare("SELECT status,lease_owner,lease_expires_at FROM support_web_push_deliveries WHERE event_id='rebound-evt'").first<{status:string;lease_owner:string|null;lease_expires_at:string|null}>();
  expect(delivery).toEqual({status:"dead",lease_owner:null,lease_expires_at:null});
  sqlite.close();
 });

 it("retires queued pushes when the recipient principal is suspended before delivery",async()=>{
  const sqlite=new SQLiteD1();const db=sqlite as unknown as D1Database;await applyMigrations(db,migrations);
  const at="2026-12-05T12:00:00.000Z",key="A".repeat(87),auth="B".repeat(22);
  await sqlite.prepare("INSERT INTO support_principals(principal_id,principal_type,status,created_at,updated_at) VALUES ('suspended-customer','customer','active',?,?)").bind(at,at).run();
  await sqlite.prepare("INSERT INTO support_outbox(event_id,aggregate_type,aggregate_id,event_type,event_key,payload_json,status,attempts,available_at,created_at) VALUES ('suspended-evt','ticket','ticket','ticket.closed','suspended-1','{}','pending',0,?,?)").bind(at,at).run();
  await sqlite.prepare("INSERT INTO support_push_subscriptions(subscription_id,principal_id,endpoint,p256dh,auth_secret,created_at,updated_at) VALUES ('suspended-sub','suspended-customer','https://push.example.test/suspended',?,?,?,?)").bind(key,auth,at,at).run();
  await sqlite.prepare("INSERT INTO support_web_push_deliveries(event_id,subscription_id,principal_id,status,attempts,available_at) VALUES ('suspended-evt','suspended-sub','suspended-customer','pending',0,?)").bind(at).run();
  await sqlite.prepare("UPDATE support_principals SET status='suspended' WHERE principal_id='suspended-customer'").run();
  const fetcher=vi.fn(async()=>new Response(null,{status:201}));
  const result=await flushWebPushDeliveries({DB:db,WEB_PUSH_VAPID_PUBLIC_KEY:"unused",WEB_PUSH_VAPID_PRIVATE_KEY:"unused",WEB_PUSH_SUBJECT:"mailto:help@example.test"},{now:new Date(at),fetcher});
  expect(result).toMatchObject({processed:1,delivered:0,expired:1});
  expect(fetcher).not.toHaveBeenCalled();
  const delivery=await sqlite.prepare("SELECT status,last_error,lease_owner,lease_expires_at FROM support_web_push_deliveries WHERE event_id='suspended-evt'").first<{status:string;last_error:string;lease_owner:string|null;lease_expires_at:string|null}>();
  expect(delivery).toEqual({status:"dead",last_error:"Push subscription is unavailable",lease_owner:null,lease_expires_at:null});
  sqlite.close();
 });

 it("queues public message alerts for other participants but not the sender",async()=>{
  const { enqueueWebPushDeliveries } = await import("../src/support/web-push-delivery");
  const sqlite=new SQLiteD1();const db=sqlite as unknown as D1Database;await applyMigrations(db,migrations);
  const at="2026-12-05T12:00:00.000Z";
  await sqlite.prepare("INSERT INTO support_principals(principal_id,principal_type,status,created_at,updated_at) VALUES ('customer','customer','active',?,?),('agent','agent','active',?,?)").bind(at,at,at,at).run();
  await sqlite.prepare("INSERT INTO support_conversations(conversation_id,principal_id,conversation_type,status,title,created_at,updated_at) VALUES ('conv','customer','human','active','Support',?,?)").bind(at,at).run();
  await sqlite.prepare("INSERT INTO support_tickets(ticket_id,ticket_number,customer_principal_id,human_conversation_id,subject,status,priority,last_activity_at,created_at,updated_at) VALUES ('ticket','T-1','customer','conv','Order help','active','normal',?,?,?)").bind(at,at,at).run();
  await sqlite.prepare("INSERT INTO support_messages(message_id,conversation_id,ticket_id,sender_principal_id,sender_type,visibility,message_kind,content,conversation_sequence,ticket_sequence,created_at) VALUES ('msg','conv','ticket','customer','customer','public','message','Question',1,1,?)").bind(at).run();
  const key="A".repeat(87),auth="B".repeat(22);
  await sqlite.prepare("INSERT INTO support_push_subscriptions(subscription_id,principal_id,endpoint,p256dh,auth_secret,created_at,updated_at) VALUES ('sub-c','customer','https://push.example.test/c',?,?,?,?),('sub-a','agent','https://push.example.test/a',?,?,?,?)").bind(key,auth,at,at,key,auth,at,at).run();
  const event=await sqlite.prepare("SELECT event_id FROM support_outbox WHERE event_key='message:msg'").first<{event_id:string}>();
  await enqueueWebPushDeliveries(db,event!.event_id,[{principal_id:"customer"},{principal_id:"agent"}],at);
  const queued=await sqlite.prepare("SELECT principal_id FROM support_web_push_deliveries ORDER BY principal_id").all<{principal_id:string}>();
  expect(queued.results.map(row=>row.principal_id)).toEqual(["agent"]);
  sqlite.close();
 });

 it("never enqueues internal-message push alerts for customer subscriptions",async()=>{
  const { enqueueWebPushDeliveries } = await import("../src/support/web-push-delivery");
  const sqlite=new SQLiteD1();const db=sqlite as unknown as D1Database;await applyMigrations(db,migrations);
  const at="2026-12-05T12:00:00.000Z";
  await sqlite.prepare("INSERT INTO support_principals(principal_id,principal_type,status,created_at,updated_at) VALUES ('customer','customer','active',?,?),('agent','agent','active',?,?),('other-agent','agent','active',?,?)").bind(at,at,at,at,at,at).run();
  await sqlite.prepare("INSERT INTO support_conversations(conversation_id,principal_id,conversation_type,status,title,created_at,updated_at) VALUES ('conv','customer','human','active','Support',?,?)").bind(at,at).run();
  await sqlite.prepare("INSERT INTO support_tickets(ticket_id,ticket_number,customer_principal_id,human_conversation_id,subject,status,priority,last_activity_at,created_at,updated_at) VALUES ('ticket','T-1','customer','conv','Order help','active','normal',?,?,?)").bind(at,at,at).run();
  await sqlite.prepare("INSERT INTO support_messages(message_id,conversation_id,ticket_id,sender_principal_id,sender_type,visibility,message_kind,content,conversation_sequence,ticket_sequence,created_at) VALUES ('internal-msg','conv','ticket','agent','agent','internal','internal_note','Private note',1,1,?)").bind(at).run();
  await sqlite.prepare("INSERT INTO support_outbox(event_id,aggregate_type,aggregate_id,event_type,event_key,payload_json,status,attempts,available_at,created_at) VALUES ('internal-evt','ticket','ticket','message.created','msg:internal',?,'pending',0,?,?)").bind(JSON.stringify({message_id:"internal-msg"}),at,at).run();
  const key="A".repeat(87),auth="B".repeat(22);
  await sqlite.prepare("INSERT INTO support_push_subscriptions(subscription_id,principal_id,endpoint,p256dh,auth_secret,created_at,updated_at) VALUES ('sub-c','customer','https://push.example.test/c',?,?,?,?),('sub-author','agent','https://push.example.test/author',?,?,?,?),('sub-other','other-agent','https://push.example.test/other',?,?,?,?)").bind(key,auth,at,at,key,auth,at,at,key,auth,at,at).run();
  await enqueueWebPushDeliveries(db,"internal-evt",[{principal_id:"customer"},{principal_id:"agent"},{principal_id:"other-agent"}],at);
  const queued=await sqlite.prepare("SELECT principal_id FROM support_web_push_deliveries ORDER BY principal_id").all<{principal_id:string}>();
  expect(queued.results.map(row=>row.principal_id)).toEqual(["other-agent"]);
  sqlite.close();
 });

 it("does not queue lifecycle push alerts for the principal who performed the action",async()=>{
  const sqlite=new SQLiteD1();const db=sqlite as unknown as D1Database;await applyMigrations(db,migrations);
  const at="2026-12-05T12:00:00.000Z",key="A".repeat(87),auth="B".repeat(22);
  await db.prepare("INSERT INTO support_principals(principal_id,principal_type,status,created_at,updated_at) VALUES ('customer','customer','active',?,?),('agent','agent','active',?,?),('supervisor','agent','active',?,?)").bind(at,at,at,at,at,at).run();
  await db.prepare("INSERT INTO support_push_subscriptions(subscription_id,principal_id,endpoint,p256dh,auth_secret,created_at,updated_at) VALUES ('sub-c','customer','https://push.example.test/c',?,?,?,?),('sub-a','agent','https://push.example.test/a',?,?,?,?),('sub-s','supervisor','https://push.example.test/s',?,?,?,?)").bind(key,auth,at,at,key,auth,at,at,key,auth,at,at).run();
  await db.prepare("INSERT INTO support_outbox(event_id,aggregate_type,aggregate_id,event_type,event_key,payload_json,status,attempts,available_at,created_at) VALUES ('closed-evt','ticket','ticket','ticket.closed','closed-1',?,'pending',0,?,?)").bind(JSON.stringify({closed_by_principal_id:"supervisor"}),at,at).run();
  await enqueueWebPushDeliveries(db,"closed-evt",[{principal_id:"customer"},{principal_id:"agent"},{principal_id:"supervisor"}],at);
  const queued=await db.prepare("SELECT principal_id FROM support_web_push_deliveries WHERE event_id='closed-evt' ORDER BY principal_id").all();
  expect(queued.results.map(row=>row.principal_id)).toEqual(["agent","customer"]);
 });
 it("queues live-chat-connected push only for the customer, not the accepting agent",async()=>{
  const { enqueueWebPushDeliveries } = await import("../src/support/web-push-delivery");
  const sqlite=new SQLiteD1();const db=sqlite as unknown as D1Database;await applyMigrations(db,migrations);
  const at="2026-12-05T12:00:00.000Z";
  await sqlite.prepare("INSERT INTO support_principals(principal_id,principal_type,status,created_at,updated_at) VALUES ('customer','customer','active',?,?),('agent','agent','active',?,?)").bind(at,at,at,at).run();
  await sqlite.prepare("INSERT INTO support_conversations(conversation_id,principal_id,conversation_type,status,title,created_at,updated_at) VALUES ('chat-conv','customer','human','active','Live support',?,?)").bind(at,at).run();
  await sqlite.prepare("INSERT INTO support_live_chat_requests(live_chat_id,conversation_id,customer_principal_id,status,assigned_agent_principal_id,requested_at,accepted_at,updated_at) VALUES ('chat-1','chat-conv','customer','accepted','agent',?,?,?)").bind(at,at,at).run();
  const key="A".repeat(87),auth="B".repeat(22);
  await sqlite.prepare("INSERT INTO support_push_subscriptions(subscription_id,principal_id,endpoint,p256dh,auth_secret,created_at,updated_at) VALUES ('sub-c','customer','https://push.example.test/c',?,?,?,?),('sub-a','agent','https://push.example.test/a',?,?,?,?)").bind(key,auth,at,at,key,auth,at,at).run();
  await sqlite.prepare("INSERT INTO support_outbox(event_id,aggregate_type,aggregate_id,event_type,event_key,payload_json,status,attempts,available_at,created_at) VALUES ('accepted-evt','conversation','chat-conv','live_chat.accepted','live_chat.accepted:chat-1',?,'pending',0,?,?)").bind(JSON.stringify({live_chat_id:"chat-1",agent_principal_id:"agent"}),at,at).run();
  await enqueueWebPushDeliveries(db,"accepted-evt",[{principal_id:"customer"},{principal_id:"agent"}],at);
  const queued=await sqlite.prepare("SELECT principal_id FROM support_web_push_deliveries ORDER BY principal_id").all<{principal_id:string}>();
  expect(queued.results.map(row=>row.principal_id)).toEqual(["customer"]);
  sqlite.close();
 });

 it("fans out transfers to every active device for both agents and customer without duplicate deliveries",async()=>{
  const { enqueueWebPushDeliveries } = await import("../src/support/web-push-delivery");
  const sqlite=new SQLiteD1();const db=sqlite as unknown as D1Database;await applyMigrations(db,migrations);
  const at="2026-12-05T12:00:00.000Z",key="A".repeat(87),auth="B".repeat(22);
  await sqlite.prepare("INSERT INTO support_principals(principal_id,principal_type,status,created_at,updated_at) VALUES ('customer','customer','active',?,?),('old-agent','agent','active',?,?),('new-agent','agent','active',?,?)").bind(at,at,at,at,at,at).run();
  await sqlite.prepare("INSERT INTO support_push_subscriptions(subscription_id,principal_id,endpoint,p256dh,auth_secret,created_at,updated_at) VALUES ('customer-1','customer','https://push.example.test/customer-1',?,?,?,?),('customer-2','customer','https://push.example.test/customer-2',?,?,?,?),('old-1','old-agent','https://push.example.test/old-1',?,?,?,?),('old-2','old-agent','https://push.example.test/old-2',?,?,?,?),('new-1','new-agent','https://push.example.test/new-1',?,?,?,?)").bind(key,auth,at,at,key,auth,at,at,key,auth,at,at,key,auth,at,at,key,auth,at,at).run();
  await sqlite.prepare("INSERT INTO support_outbox(event_id,aggregate_type,aggregate_id,event_type,event_key,payload_json,status,attempts,available_at,created_at) VALUES ('transfer-evt','conversation','conv','live_chat.transferred','transfer-1',?,'pending',0,?,?)").bind(JSON.stringify({previous_agent_principal_id:"old-agent",agent_principal_id:"new-agent",transferred_by_principal_id:"supervisor-1"}),at,at).run();
  const recipients=[{principal_id:"customer"},{principal_id:"old-agent"},{principal_id:"new-agent"},{principal_id:"old-agent"}];
  await enqueueWebPushDeliveries(db,"transfer-evt",recipients,at);
  await enqueueWebPushDeliveries(db,"transfer-evt",recipients,at);
  const queued=await sqlite.prepare("SELECT principal_id,COUNT(*) AS count FROM support_web_push_deliveries GROUP BY principal_id ORDER BY principal_id").all<{principal_id:string;count:number}>();
  expect(queued.results).toEqual([{principal_id:"customer",count:2},{principal_id:"new-agent",count:1},{principal_id:"old-agent",count:2}]);
  const total=await sqlite.prepare("SELECT COUNT(*) AS count FROM support_web_push_deliveries").first<{count:number}>();
  expect(total?.count).toBe(5);
  sqlite.close();
 });


 it.each(["live_chat.declined","live_chat.expired"])("queues browser push for %s lifecycle events",async(eventType)=>{
  const { enqueueWebPushDeliveries } = await import("../src/support/web-push-delivery");
  const sqlite=new SQLiteD1();const db=sqlite as unknown as D1Database;await applyMigrations(db,migrations);
  const at="2026-12-05T12:00:00.000Z",key="A".repeat(87),auth="B".repeat(22);
  await sqlite.prepare("INSERT INTO support_principals(principal_id,principal_type,status,created_at,updated_at) VALUES ('agent','agent','active',?,?)").bind(at,at).run();
  await sqlite.prepare("INSERT INTO support_push_subscriptions(subscription_id,principal_id,endpoint,p256dh,auth_secret,created_at,updated_at) VALUES ('sub','agent','https://push.example.test/agent',?,?,?,?)").bind(key,auth,at,at).run();
  await sqlite.prepare("INSERT INTO support_outbox(event_id,aggregate_type,aggregate_id,event_type,event_key,payload_json,status,attempts,available_at,created_at) VALUES ('lifecycle-evt','conversation','conv',?,'lifecycle-evt','{}','pending',0,?,?)").bind(eventType,at,at).run();
  await enqueueWebPushDeliveries(db,"lifecycle-evt",[{principal_id:"agent"}],at);
  const queued=await sqlite.prepare("SELECT principal_id FROM support_web_push_deliveries WHERE event_id='lifecycle-evt'").all<{principal_id:string}>();
  expect(queued.results.map(row=>row.principal_id)).toEqual(["agent"]);
  sqlite.close();
 });

 it("reclaims expired worker leases without stealing an active worker lease",async()=>{
  const sqlite=new SQLiteD1();const db=sqlite as unknown as D1Database;await applyMigrations(db,migrations);
  const now="2026-12-06T12:00:00.000Z",staleAt="2026-12-06T11:57:00.000Z",activeUntil="2026-12-06T12:02:00.000Z";
  await sqlite.prepare("INSERT INTO support_principals(principal_id,principal_type,status,created_at,updated_at) VALUES ('lease-customer','customer','active',?,?)").bind(now,now).run();
  await sqlite.prepare("INSERT INTO support_outbox(event_id,aggregate_type,aggregate_id,event_type,event_key,payload_json,status,attempts,available_at,created_at) VALUES ('stale-event','ticket','ticket','ticket.closed','stale-event','{}','delivered',0,?,?),('active-event','ticket','ticket','ticket.closed','active-event','{}','delivered',0,?,?)").bind(now,now,now,now).run();
  const browserKeys=await crypto.subtle.generateKey({name:"ECDH",namedCurve:"P-256"},true,["deriveBits"]);
  const p256dh=b64(new Uint8Array(await crypto.subtle.exportKey("raw",browserKeys.publicKey))),auth=b64(crypto.getRandomValues(new Uint8Array(16)));
  await sqlite.prepare("INSERT INTO support_push_subscriptions(subscription_id,principal_id,endpoint,p256dh,auth_secret,created_at,updated_at) VALUES ('stale-sub','lease-customer','https://push.example.test/stale',?,?,?,?),('active-sub','lease-customer','https://push.example.test/active',?,?,?,?)").bind(p256dh,auth,now,now,p256dh,auth,now,now).run();
  await sqlite.prepare("INSERT INTO support_web_push_deliveries(event_id,subscription_id,principal_id,status,attempts,available_at,lease_owner,lease_expires_at) VALUES ('stale-event','stale-sub','lease-customer','pending',1,?,'crashed-worker',?),('active-event','active-sub','lease-customer','pending',1,?,'healthy-worker',?)").bind(staleAt,staleAt,now,activeUntil).run();
  const vapid=await crypto.subtle.generateKey({name:"ECDSA",namedCurve:"P-256"},true,["sign","verify"]),jwk=await crypto.subtle.exportKey("jwk",vapid.privateKey);
  const publicKey=b64(new Uint8Array(await crypto.subtle.exportKey("raw",vapid.publicKey)));
  const fetcher=vi.fn(async()=>new Response(null,{status:201}));
  const result=await flushWebPushDeliveries({DB:db,WEB_PUSH_VAPID_PUBLIC_KEY:publicKey,WEB_PUSH_VAPID_PRIVATE_KEY:jwk.d!,WEB_PUSH_SUBJECT:"mailto:help@example.test"},{now:new Date(now),fetcher});
  expect(result).toMatchObject({processed:1,delivered:1,retried:0,failed:0});
  expect(fetcher).toHaveBeenCalledTimes(1);
  const stale=await sqlite.prepare("SELECT status,lease_owner,lease_expires_at FROM support_web_push_deliveries WHERE event_id='stale-event'").first<{status:string;lease_owner:string|null;lease_expires_at:string|null}>();
  expect(stale).toEqual({status:"delivered",lease_owner:null,lease_expires_at:null});
  const active=await sqlite.prepare("SELECT status,lease_owner,lease_expires_at FROM support_web_push_deliveries WHERE event_id='active-event'").first<{status:string;lease_owner:string|null;lease_expires_at:string|null}>();
  expect(active).toEqual({status:"pending",lease_owner:"healthy-worker",lease_expires_at:activeUntil});
  sqlite.close();
 });

 it("respects the per-agent desktop-alert preference for Team messages only",async()=>{
  const sqlite=new SQLiteD1();const db=sqlite as unknown as D1Database;await applyMigrations(db,migrations);
  const at="2026-12-20T12:00:00.000Z",key="A".repeat(87),auth="B".repeat(22);
  await sqlite.prepare("INSERT INTO support_principals(principal_id,principal_type,status,created_at,updated_at) VALUES ('team-agent','agent','active',?,?)").bind(at,at).run();
  await sqlite.prepare("INSERT INTO support_team_notification_settings(principal_id,notify_mode,desktop_alerts_enabled,sound_alerts_enabled,updated_at) VALUES ('team-agent','all',0,1,?)").bind(at).run();
  await sqlite.prepare("INSERT INTO support_push_subscriptions(subscription_id,principal_id,endpoint,p256dh,auth_secret,created_at,updated_at) VALUES ('team-sub','team-agent','https://push.example.test/team',?,?,?,?)").bind(key,auth,at,at).run();
  await sqlite.prepare("INSERT INTO support_outbox(event_id,aggregate_type,aggregate_id,event_type,event_key,payload_json,status,attempts,available_at,created_at) VALUES ('team-off','conversation','team-conv','team.message.created','team-off',?,'pending',0,?,?),('team-on','conversation','team-conv','team.message.created','team-on',?,'pending',0,?,?)")
   .bind(JSON.stringify({team_conversation_id:"team-conv",message_id:"m-off"}),at,at,JSON.stringify({team_conversation_id:"team-conv",message_id:"m-on"}),at,at).run();
  await enqueueWebPushDeliveries(db,"team-off",[{principal_id:"team-agent"}],at);
  let disabled=await sqlite.prepare("SELECT COUNT(*) AS count FROM support_web_push_deliveries WHERE event_id='team-off'").first<{count:number}>();
  expect(disabled?.count).toBe(0);
  await sqlite.prepare("UPDATE support_team_notification_settings SET desktop_alerts_enabled=1 WHERE principal_id='team-agent'").run();
  await enqueueWebPushDeliveries(db,"team-on",[{principal_id:"team-agent"}],at);
  const enabled=await sqlite.prepare("SELECT principal_id FROM support_web_push_deliveries WHERE event_id='team-on'").all<{principal_id:string}>();
  expect(enabled.results.map(row=>row.principal_id)).toEqual(["team-agent"]);
  sqlite.close();
 });


});
