import { describe,expect,it } from "vitest";
import { migrations } from "../src/db/registry";
import { applyMigrations } from "../src/db/migrations";
import { upsertPushSubscription,revokePushSubscription } from "../src/support/web-push-subscriptions";
import { SQLiteD1 } from "./sqlite-d1";

describe("browser push subscriptions",()=>{
 it("validates secure endpoints and encryption keys",async()=>{
  const sqlite=new SQLiteD1();const db=sqlite as unknown as D1Database;await applyMigrations(db,migrations);
  await expect(upsertPushSubscription(db,"customer",{endpoint:"http://push.example.com/x",p256dh:"A".repeat(87),auth:"B".repeat(22)})).rejects.toMatchObject({status:400});
  await expect(upsertPushSubscription(db,"customer",{endpoint:"https://fcm.googleapis.com/x",p256dh:"bad",auth:"B".repeat(22)})).rejects.toMatchObject({status:400});
  await expect(upsertPushSubscription(db,"customer",{endpoint:"https://127.0.0.1/internal",p256dh:"A".repeat(87),auth:"B".repeat(22)})).rejects.toMatchObject({status:400});
  await expect(upsertPushSubscription(db,"customer",{endpoint:"https://attacker.example/subscription",p256dh:"A".repeat(87),auth:"B".repeat(22)})).rejects.toMatchObject({status:400});
  sqlite.close();
 });
 it("rebinds an existing device endpoint to the currently authenticated principal",async()=>{
  const sqlite=new SQLiteD1();const db=sqlite as unknown as D1Database;await applyMigrations(db,migrations);
  const at="2026-12-05T12:00:00.000Z";
  await sqlite.prepare("INSERT INTO support_principals(principal_id,principal_type,status,created_at,updated_at) VALUES (?,?,?,?,?),(?,?,?,?,?)").bind("customer","customer","active",at,at,"agent","agent","active",at,at).run();
  const input={endpoint:"https://fcm.googleapis.com/subscription/shared-device",p256dh:"A".repeat(87),auth:"B".repeat(22),expirationTime:null,userAgent:"Test browser"};
  await upsertPushSubscription(db,"customer",input);
  await upsertPushSubscription(db,"agent",input);
  const row=await sqlite.prepare("SELECT principal_id FROM support_push_subscriptions WHERE endpoint=?").bind(input.endpoint).first<{principal_id:string}>();
  expect(row?.principal_id).toBe("agent");
  sqlite.close();
 });
 it("rejects an already expired browser subscription",async()=>{
  const sqlite=new SQLiteD1();const db=sqlite as unknown as D1Database;await applyMigrations(db,migrations);
  await expect(upsertPushSubscription(db,"customer",{endpoint:"https://fcm.googleapis.com/subscription/expired",p256dh:"A".repeat(87),auth:"B".repeat(22),expirationTime:Date.parse("2026-12-04T12:00:00.000Z")},new Date("2026-12-05T12:00:00.000Z"))).rejects.toMatchObject({status:400,code:"expired_push_subscription"});
  sqlite.close();
 });
 it("binds a subscription to the authenticated principal and permits owner-only revocation",async()=>{
  const sqlite=new SQLiteD1();const db=sqlite as unknown as D1Database;await applyMigrations(db,migrations);
  const at="2026-12-05T12:00:00.000Z";
  await sqlite.prepare("INSERT INTO support_principals(principal_id,principal_type,status,created_at,updated_at) VALUES ('customer','customer','active',?,?),('other','customer','active',?,?)").bind(at,at,at,at).run();
  const input={endpoint:"https://fcm.googleapis.com/subscription/abc",p256dh:"A".repeat(87),auth:"B".repeat(22),expirationTime:null,userAgent:"Test browser"};
  await expect(upsertPushSubscription(db,"customer",input)).resolves.toMatchObject({registered:true});
  const row=await sqlite.prepare("SELECT principal_id,endpoint FROM support_push_subscriptions").first<{principal_id:string;endpoint:string}>();
  expect(row).toEqual({principal_id:"customer",endpoint:input.endpoint});
  await expect(revokePushSubscription(db,"other",input.endpoint)).resolves.toEqual({revoked:false});
  await expect(revokePushSubscription(db,"customer",input.endpoint)).resolves.toEqual({revoked:true});
  sqlite.close();
 });
});
