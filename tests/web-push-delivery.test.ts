import { describe,expect,it,vi } from "vitest";
import { migrations } from "../src/db/registry";
import { applyMigrations } from "../src/db/migrations";
import { flushWebPushDeliveries } from "../src/support/web-push-delivery";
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
  const fetcher=vi.fn(async(_input:RequestInfo|URL,_init?:RequestInit)=>new Response(null,{status:201}));
  const result=await flushWebPushDeliveries({DB:db,WEB_PUSH_VAPID_PUBLIC_KEY:publicKey,WEB_PUSH_VAPID_PRIVATE_KEY:privateKey,WEB_PUSH_SUBJECT:"mailto:help@example.test"},{now:new Date(at),fetcher});
  expect(result).toMatchObject({processed:1,delivered:1,retried:0,expired:0});
  const delivery=await sqlite.prepare("SELECT status FROM support_web_push_deliveries WHERE event_id='evt' AND subscription_id='sub'").first<{status:string}>();
  expect(delivery?.status).toBe("delivered");
  const init=fetcher.mock.calls[0]?.[1];
  expect(new Headers(init?.headers).get("authorization")).toMatch(/^vapid t=/);
  expect(init?.headers).toMatchObject({"Content-Encoding":"aes128gcm","TTL":"86400"});
  expect((init?.body as Uint8Array).length).toBeGreaterThan(100);
  sqlite.close();
 });
});
