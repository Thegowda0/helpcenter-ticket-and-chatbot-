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
  it("returns only the authenticated customer's AI conversations", async () => {
    const {db,token}=await setup();
    const response=await handleRequest(new Request("https://support.test/v1/ai-conversations",{headers:{authorization:`Bearer ${token}`}}),{DB:db} as never);
    expect(response?.status).toBe(200);
    const body=await response?.json() as {data:{items:Array<{conversationId:string}>}};
    expect(body.data.items.map(item=>item.conversationId)).toEqual(["ai-own"]);
  });
  it("validates the bounded page size", async () => {
    const {db,token}=await setup();
    const response=await handleRequest(new Request("https://support.test/v1/ai-conversations?limit=1000",{headers:{authorization:`Bearer ${token}`}}),{DB:db} as never);
    expect(response?.status).toBe(400);
    expect(await response?.json()).toMatchObject({error:"invalid_ai_conversation_page_size"});
  });
});