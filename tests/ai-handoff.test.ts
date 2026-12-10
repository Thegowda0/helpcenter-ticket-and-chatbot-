import { afterEach, describe, expect, it } from "vitest";
import { applyMigrations } from "../src/db/migrations";
import { migrations } from "../src/db/registry";
import { getOrCreateActiveAiConversation } from "../src/support/conversations";
import { createSupportTicket } from "../src/support/tickets";
import { SQLiteD1 } from "./sqlite-d1";

describe("AI conversation ticket handoff", () => {
  let database: SQLiteD1 | undefined;
  afterEach(() => database?.close());
  it("converts the AI transcript and blocks its queued response job", async () => {
    database = new SQLiteD1();
    const d1 = database as unknown as D1Database;
    await applyMigrations(d1,migrations);
    const at = "2026-12-05T13:00:00.000Z";
    await database.prepare("INSERT INTO support_principals (principal_id,principal_type,status,created_at,updated_at) VALUES ('customer-1','customer','active',?,?)").bind(at,at).run();
    const ai = await getOrCreateActiveAiConversation(d1,"customer-1");
    await database.prepare("INSERT INTO support_messages (message_id,conversation_id,conversation_sequence,sender_principal_id,sender_type,message_kind,visibility,content,client_message_id,created_at) VALUES ('ai-trigger-1',?,1,'customer-1','customer','message','public','Please help','customer-msg-1',?)").bind(ai.conversationId,at).run();
    const job = await database.prepare("SELECT job_id FROM support_ai_response_jobs WHERE conversation_id=?").bind(ai.conversationId).first<{job_id:string}>();
    expect(job?.job_id).toBeTruthy();
    const ownership = await database.prepare("SELECT principal_id, conversation_type, status FROM support_conversations WHERE conversation_id=?").bind(ai.conversationId).first<{principal_id:string;conversation_type:string;status:string}>();
    expect(ownership).toEqual({principal_id:"customer-1",conversation_type:"ai",status:"active"});
    const input = {customerPrincipalId:"customer-1",subject:"Order issue",initialConcern:"Please help",originAiConversationId:ai.conversationId,idempotencyKey:"ticket-handoff-request-0001",year:2026,createdAt:at};
    const created = await createSupportTicket(d1,input);
    expect(created.created).toBe(true);
    const source = await database.prepare("SELECT status FROM support_conversations WHERE conversation_id=?").bind(ai.conversationId).first<{status:string}>();
    const blocked = await database.prepare("SELECT status,last_error_code,lease_token FROM support_ai_response_jobs WHERE conversation_id=?").bind(ai.conversationId).first<{status:string;last_error_code:string;lease_token:string|null}>();
    expect(source?.status).toBe("converted");
    expect(blocked).toEqual({status:"blocked",last_error_code:"conversation_handed_off",lease_token:null});
    const retry = await createSupportTicket(d1,input);
    expect(retry.created).toBe(false);
    expect(retry.ticketId).toBe(created.ticketId);
  });
  it("allows only one ticket when two different requests race to hand off the same AI conversation", async () => {
    database = new SQLiteD1();
    const d1 = database as unknown as D1Database;
    await applyMigrations(d1,migrations);
    const at = "2026-12-05T14:00:00.000Z";
    await database.prepare("INSERT INTO support_principals (principal_id,principal_type,status,created_at,updated_at) VALUES ('customer-1','customer','active',?,?)").bind(at,at).run();
    const ai = await getOrCreateActiveAiConversation(d1,"customer-1");
    const base = {customerPrincipalId:"customer-1",subject:"Order issue",initialConcern:"Please help",originAiConversationId:ai.conversationId,year:2026,createdAt:at};
    const attempts = await Promise.allSettled([
      createSupportTicket(d1,{...base,idempotencyKey:"ticket-handoff-race-0001"}),
      createSupportTicket(d1,{...base,idempotencyKey:"ticket-handoff-race-0002"}),
    ]);
    const successes = attempts.filter((result) => result.status === "fulfilled");
    const failures = attempts.filter((result) => result.status === "rejected");
    expect(successes).toHaveLength(1);
    expect(failures).toHaveLength(1);
    expect((failures[0] as PromiseRejectedResult).reason).toMatchObject({status:409,code:"ai_handoff_unavailable"});
    const ticketCount = await database.prepare("SELECT COUNT(*) AS total FROM support_tickets WHERE origin_ai_conversation_id=?").bind(ai.conversationId).first<{total:number}>();
    const keyCount = await database.prepare("SELECT COUNT(*) AS total FROM support_idempotency_keys WHERE scope='ticket_create:customer-1' AND idempotency_key LIKE 'ticket-handoff-race-%'").first<{total:number}>();
    const humanCount = await database.prepare("SELECT COUNT(*) AS total FROM support_conversations WHERE origin_ticket_id IN (SELECT ticket_id FROM support_tickets WHERE origin_ai_conversation_id=?)").bind(ai.conversationId).first<{total:number}>();
    expect(ticketCount?.total).toBe(1);
    expect(keyCount?.total).toBe(1);
    expect(humanCount?.total).toBe(1);
  });
  it("rejects a handoff from another owner or a converted conversation", async () => {
    database = new SQLiteD1();
    const d1 = database as unknown as D1Database;
    await applyMigrations(d1,migrations);
    const at = "2026-12-05T13:30:00.000Z";
    await database.prepare("INSERT INTO support_principals (principal_id,principal_type,status,created_at,updated_at) VALUES ('customer-1','customer','active',?,?),('customer-2','customer','active',?,?)").bind(at,at,at,at).run();
    const privateAi = await getOrCreateActiveAiConversation(d1,"customer-2");
    const convertedAi = await getOrCreateActiveAiConversation(d1,"customer-1");
    await database.prepare("UPDATE support_conversations SET status='converted' WHERE conversation_id=?").bind(convertedAi.conversationId).run();
    const base = {customerPrincipalId:"customer-1",subject:"Need Help",initialConcern:"Concern",year:2026,createdAt:at};
    await expect(createSupportTicket(d1,{...base,idempotencyKey:"ticket-handoff-invalid-0001",originAiConversationId:privateAi.conversationId})).rejects.toMatchObject({status:409,code:"ai_handoff_unavailable"});
    await expect(createSupportTicket(d1,{...base,idempotencyKey:"ticket-handoff-invalid-0002",originAiConversationId:convertedAi.conversationId})).rejects.toMatchObject({status:409,code:"ai_handoff_unavailable"});
    const count = await database.prepare("SELECT COUNT(*) AS total FROM support_tickets").first<{total:number}>();
    expect(count?.total).toBe(0);
  });
});
