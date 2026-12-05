import { afterEach, describe, expect, it } from "vitest";
import { applyMigrations } from "../src/db/migrations";
import { migrations } from "../src/db/registry";
import { handleRequest } from "../src/app";
import { SQLiteD1 } from "./sqlite-d1";

describe("customer AI conversation history", () => {
  let database: SQLiteD1 | undefined;
  afterEach(() => database?.close());
  async function setup() {
    database = new SQLiteD1();
    const db = database as unknown as D1Database;
    await applyMigrations(db, migrations);
    const at = "2026-12-05T12:00:00.000Z";
    const token = "B".repeat(43);
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
    const tokenHash = Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, "0")).join("");
    for (const id of ["customer-1", "customer-2"]) {
      await database.prepare("INSERT INTO support_principals (principal_id,principal_type,status,created_at,updated_at) VALUES (?,'customer','active',?,?)").bind(id,at,at).run();
      await database.prepare("INSERT INTO principal_roles (assignment_id,principal_id,role,granted_at) VALUES (?,?, 'customer',?)").bind("role-"+id,id,at).run();
    }
    await database.prepare("INSERT INTO support_sessions (session_id,token_hash,principal_id,issued_at,expires_at,revoked_at,last_seen_at) VALUES ('session-1',?,'customer-1',?,2000000000,NULL,?)").bind(tokenHash,1790000000,1790000000).run();
    await database.prepare("INSERT INTO support_conversations (conversation_id,principal_id,conversation_type,status,title,message_count,created_at,updated_at) VALUES ('ai-own','customer-1','ai','active','My AI chat',2,?,?),('human-own','customer-1','human','active','Human chat',1,?,?),('ai-other','customer-2','ai','active','Other customer',1,?,?)").bind(at,at,at,at,at,at).run();
    return {db,token};
  }

  it("creates one active AI conversation and resumes it across repeated requests", async () => {
    const {db,token}=await setup();
    const request=()=>handleRequest(new Request("https://support.test/v1/ai-conversations/current",{method:"POST",headers:{authorization:`Bearer ${token}`}}),{DB:db} as never);
    const first=await request();
    expect(first?.status).toBe(200);
    const firstBody=await first?.json() as {data:{conversationId:string;created:boolean;conversationType:string}};
    expect(firstBody.data.created).toBe(false);
    expect(firstBody.data.conversationType).toBe("ai");
    expect(firstBody.data.conversationId).toBe("ai-own");
    const second=await request();
    expect(second?.status).toBe(200);
    const secondBody=await second?.json() as {data:{conversationId:string;created:boolean}};
    expect(secondBody.data.conversationId).toBe(firstBody.data.conversationId);
    expect(secondBody.data.created).toBe(false);
    const count=await database?.prepare("SELECT COUNT(*) AS total FROM support_conversations WHERE principal_id='customer-1' AND conversation_type='ai' AND status='active'").first<{total:number}>();
    expect(count?.total).toBe(1);
  });
  it("creates a fresh AI conversation after the previous one is closed", async () => {
    const {db,token}=await setup();
    const request=()=>handleRequest(new Request("https://support.test/v1/ai-conversations/current",{method:"POST",headers:{authorization:`Bearer ${token}`}}),{DB:db} as never);
    const first=await request();
    const firstBody=await first?.json() as {data:{conversationId:string}};
    await database?.prepare("UPDATE support_conversations SET status='closed' WHERE conversation_id=?").bind(firstBody.data.conversationId).run();
    const second=await request();
    const secondBody=await second?.json() as {data:{conversationId:string;created:boolean}};
    expect(second?.status).toBe(201);
    expect(secondBody.data.conversationId).not.toBe(firstBody.data.conversationId);
    expect(secondBody.data.created).toBe(true);
  });

  it("persists AI customer messages with stable idempotency and an outbox event", async () => {
    const {db,token}=await setup();
    const headers={authorization:`Bearer ${token}`,"content-type":"application/json","idempotency-key":"ai-message-0001"};
    const request=()=>handleRequest(new Request("https://support.test/v1/ai-conversations/ai-own/messages",{method:"POST",headers,body:JSON.stringify({content:"How can I update my account?"})}),{DB:db} as never);
    const first=await request();
    expect(first?.status).toBe(201);
    const firstBody=await first?.json() as {data:{messageId:string;conversationSequence:number;duplicate:boolean}};
    expect(firstBody.data.conversationSequence).toBe(1);
    expect(firstBody.data.duplicate).toBe(false);
    const retry=await request();
    expect(retry?.status).toBe(200);
    const retryBody=await retry?.json() as {data:{messageId:string;duplicate:boolean}};
    expect(retryBody.data.messageId).toBe(firstBody.data.messageId);
    expect(retryBody.data.duplicate).toBe(true);
    const messages=await database?.prepare("SELECT COUNT(*) AS total FROM support_messages WHERE conversation_id='ai-own'").first<{total:number}>();
    const events=await database?.prepare("SELECT COUNT(*) AS total FROM support_outbox WHERE event_type='message.created' AND aggregate_id='ai-own'").first<{total:number}>();
    expect(messages?.total).toBe(1);
    expect(events?.total).toBe(1);
  });
  it("prevents customers from writing to another customer's AI conversation", async () => {
    const {db,token}=await setup();
    const response=await handleRequest(new Request("https://support.test/v1/ai-conversations/ai-other/messages",{method:"POST",headers:{authorization:`Bearer ${token}`,"content-type":"application/json","idempotency-key":"ai-message-0002"},body:JSON.stringify({content:"Hello"})}),{DB:db} as never);
    expect(response?.status).toBe(404);
  });
  it("returns only the authenticated customer's AI conversations", async () => {
    const {db,token}=await setup();
    const response=await handleRequest(new Request("https://support.test/v1/ai-conversations",{headers:{authorization:`Bearer ${token}`}}),{DB:db} as never);
    expect(response?.status).toBe(200);
    const body=await response?.json() as {data:{items:Array<{conversationId:string}>}};
    expect(body.data.items.map(item=>item.conversationId)).toEqual(["ai-own"]);
  });
  it("restores an owned AI transcript with public messages and a stable sequence cursor", async () => {
    const {db,token}=await setup();
    await database?.prepare("INSERT INTO support_messages (message_id,conversation_id,conversation_sequence,sender_type,message_kind,visibility,content,created_at) VALUES ('m1','ai-own',1,'customer','message','public','Question',?),('m2','ai-own',2,'assistant','message','public','Answer',?),('m3','ai-own',3,'system','message','internal','Private event',?)").bind("2026-12-05T12:01:00.000Z","2026-12-05T12:02:00.000Z","2026-12-05T12:03:00.000Z").run();
    const response=await handleRequest(new Request("https://support.test/v1/ai-conversations/ai-own?after=0&limit=2",{headers:{authorization:`Bearer ${token}`}}),{DB:db} as never);
    expect(response?.status).toBe(200);
    const body=await response?.json() as {data:{conversation:{conversationId:string};messages:Array<{content:string}>;nextAfterSequence:number;hasMore:boolean}};
    expect(body.data.conversation.conversationId).toBe("ai-own");
    expect(body.data.messages.map(message=>message.content)).toEqual(["Question","Answer"]);
    expect(body.data.nextAfterSequence).toBe(2);
    expect(body.data.hasMore).toBe(false);
  });
  it("does not disclose another customer's AI conversation or a human chat", async () => {
    const {db,token}=await setup();
    for(const id of ["ai-other","human-own"]){
      const response=await handleRequest(new Request(`https://support.test/v1/ai-conversations/${id}`,{headers:{authorization:`Bearer ${token}`}}),{DB:db} as never);
      expect(response?.status).toBe(404);
    }
  });
  it("validates the bounded page size", async () => {
    const {db,token}=await setup();
    const response=await handleRequest(new Request("https://support.test/v1/ai-conversations?limit=1000",{headers:{authorization:`Bearer ${token}`}}),{DB:db} as never);
    expect(response?.status).toBe(400);
    expect(await response?.json()).toMatchObject({error:"invalid_ai_conversation_page_size"});
  });
});