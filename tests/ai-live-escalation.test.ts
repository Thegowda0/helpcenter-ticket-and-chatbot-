import { afterEach, describe, expect, it } from "vitest";
import { applyMigrations } from "../src/db/migrations";
import { migrations } from "../src/db/registry";
import { getOrCreateActiveAiConversation } from "../src/support/conversations";
import { createLiveChatRequest } from "../src/support/live-chat-create";
import { SQLiteD1 } from "./sqlite-d1";

describe("AI to live-agent escalation", () => {
  let database: SQLiteD1 | undefined;
  afterEach(() => database?.close());

  it("creates a separate live chat, converts the AI transcript and blocks pending AI replies", async () => {
    database = new SQLiteD1();
    const db = database as unknown as D1Database;
    await applyMigrations(db,migrations);
    const at = "2026-12-05T15:00:00.000Z";
    await database.prepare("INSERT INTO support_principals (principal_id,principal_type,status,created_at,updated_at) VALUES ('customer-1','customer','active',?,?)").bind(at,at).run();
    const ai = await getOrCreateActiveAiConversation(db,"customer-1");
    await database.prepare("INSERT INTO support_messages (message_id,conversation_id,conversation_sequence,sender_principal_id,sender_type,message_kind,visibility,content,client_message_id,created_at) VALUES ('ai-live-trigger',?,1,'customer-1','customer','message','public','Need a person','ai-live-client-1',?)").bind(ai.conversationId,at).run();
    const input = {customerPrincipalId:"customer-1",subject:"Need a person",idempotencyKey:"ai-live-escalate-request-001",originAiConversationId:ai.conversationId};
    const chat = await createLiveChatRequest(db,input,new Date(at));
    expect(chat.created).toBe(true);
    const source = await database.prepare("SELECT status FROM support_conversations WHERE conversation_id=?").bind(ai.conversationId).first<{status:string}>();
    const job = await database.prepare("SELECT status,last_error_code,lease_token FROM support_ai_response_jobs WHERE conversation_id=?").bind(ai.conversationId).first<{status:string;last_error_code:string;lease_token:string|null}>();
    const link = await database.prepare("SELECT origin_ai_conversation_id FROM support_live_chat_requests WHERE live_chat_id=?").bind(chat.liveChatId).first<{origin_ai_conversation_id:string}>();
    const summary = await database.prepare("SELECT message_kind,visibility,content FROM support_messages WHERE conversation_id=? AND message_kind='handoff_summary'").bind(chat.conversationId).first<{message_kind:string;visibility:string;content:string}>();
    expect(source?.status).toBe("converted");
    expect(job).toEqual({status:"blocked",last_error_code:"conversation_escalated",lease_token:null});
    expect(link?.origin_ai_conversation_id).toBe(ai.conversationId);
    expect(summary?.message_kind).toBe("handoff_summary");
    expect(summary?.visibility).toBe("internal");
    expect(summary?.content).toContain("Original customer concern: Need a person");
    const retry = await createLiveChatRequest(db,input,new Date(at));
    expect(retry).toMatchObject({liveChatId:chat.liveChatId,created:false});
    await expect(createLiveChatRequest(db,{...input,idempotencyKey:"ai-live-escalate-request-002"},new Date(at)))
      .rejects.toMatchObject({status:409,code:"ai_escalation_unavailable"});
    const ticketCount = await database.prepare("SELECT COUNT(*) AS total FROM support_tickets").first<{total:number}>();
    expect(ticketCount?.total).toBe(0);
  });
});
