import { afterEach, describe, expect, it } from "vitest";
import { applyMigrations } from "../src/db/migrations";
import { migrations } from "../src/db/registry";
import { createSupportTicket } from "../src/support/tickets";
import { SQLiteD1 } from "./sqlite-d1";

describe("AI conversation ticket handoff", () => {
  let database: SQLiteD1 | undefined;
  afterEach(() => database?.close());

  it("marks the AI transcript converted and blocks its queued response job atomically", async () => {
    database = new SQLiteD1();
    const d1 = database as unknown as D1Database;
    await applyMigrations(d1, migrations);
    const at = "2026-12-05T13:00:00.000Z";
    await database.prepare("INSERT INTO support_principals (principal_id,principal_type,status,created_at,updated_at) VALUES ('customer-1','customer','active',?,?)").bind(at,at).run();
    await database.prepare("INSERT INTO support_conversations (conversation_id,principal_id,conversation_type,status,title,last_committed_sequence,message_count,created_at,updated_at) VALUES ('ai-handoff-1','customer-1','ai','active','Order help',0,0,?,?)").bind(at,at).run();
    await database.prepare("INSERT INTO support_conversation_participants (conversation_id,principal_id,participant_role,joined_at,left_at) VALUES ('ai-handoff-1','customer-1','customer',?,NULL)").bind(at).run();
    await database.prepare("INSERT INTO support_messages (message_id,conversation_id,conversation_sequence,sender_principal_id,sender_type,message_kind,visibility,content,client_message_id,created_at) VALUES ('ai-trigger-1','ai-handoff-1',1,'customer-1','customer','message','public','Please help','customer-msg-1',?)").bind(at).run();
    const job = await database.prepare("SELECT job_id FROM support_ai_response_jobs WHERE conversation_id='ai-handoff-1'").first<{job_id:string}>();
    expect(job?.job_id).toBeTruthy();

    const input = { customerPrincipalId:"customer-1", subject:"Order issue", initialConcern:"Please help", originAiConversationId:"ai-handoff-1", idempotencyKey:"ticket-handoff-request-0001", year:2026, createdAt:at };
    const created = await createSupportTicket(d1,input);
    expect(created.created).toBe(true);

    const source = await database.prepare("SELECT status FROM support_conversations WHERE conversation_id='ai-handoff-1'").first<{status:string}>();
    const blocked = await database.prepare("SELECT status,last_error_code,lease_token FROM support_ai_response_jobs WHERE conversation_id='ai-handoff-1'").first<{status:string;last_error_code:string;lease_token:string|null}>();
    expect(source?.status).toBe("converted");
    expect(blocked).toEqual({status:"blocked",last_error_code:"conversation_handed_off",lease_token:null});

    const retry = await createSupportTicket(d1,input);
    expect(retry.created).toBe(false);
    expect(retry.ticketId).toBe(created.ticketId);
  });

  it("rejects handoff when the AI conversation is not owned and active", async () => {
    database = new SQLiteD1();
    const d1 = database as unknown as D1Database;
    await applyMigrations(d1,migrations);
    const at = "2026-12-05T13:30:00.000Z";
    await database.prepare("INSERT INTO support_principals (principal_id,principal_type,status,created_at,updated_at) VALUES ('customer-1','customer','active',?,?),('customer-2','customer','active',?,?)").bind(at,at,at,at).run();
    await database.prepare("INSERT INTO support_conversations (conversation_id,principal_id,conversation_type,status,title,last_committed_sequence,message_count,created_at,updated_at) VALUES ('ai-private','customer-2','ai','active','Private',0,0,?,?),('ai-converted','customer-1','ai','converted','Converted',0,0,?,?)").bind(at,at,at,at).run();
    const base = {customerPrincipalId:"customer-1",subject:"Help",initialConcern:"Concern",year:2026,createdAt:at};
    await expect(createSupportTicket(d1,{...base,idempotencyKey:"ticket-handoff-invalid-0001",originAiConversationId:"ai-private"})).rejects.toMatchObject({status:409,code:"ai_handoff_unavailable"});
    await expect(createSupportTicket(d1,{...base,idempotencyKey:"ticket-handoff-invalid-0002",originAiConversationId:"ai-converted"})).rejects.toMatchObject({status:409,code:"ai_handoff_unavailable"});
    const count = await database.prepare("SELECT COUNT(*) AS total FROM support_tickets").first<{total:number}>();
    expect(count?.total).toBe(0);
  });
});
