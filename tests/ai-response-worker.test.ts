import { afterEach, describe, expect, it, vi } from "vitest";
import { applyMigrations } from "../src/db/migrations";
import { migrations } from "../src/db/registry";
import { appendSupportMessage } from "../src/support/messages";
import { claimAiResponseJob } from "../src/support/ai-response-jobs";
import { processClaimedAiResponseJob } from "../src/support/ai-response-worker";
import { SQLiteD1 } from "./sqlite-d1";

describe("AI response worker persistence", () => {
  let database: SQLiteD1 | undefined;
  afterEach(() => database?.close());

  async function setup() {
    database = new SQLiteD1();
    const db = database as unknown as D1Database;
    await applyMigrations(db, migrations);
    const at = "2026-12-05T12:00:00.000Z";
    await database.prepare(`INSERT INTO support_principals
      (principal_id,principal_type,status,created_at,updated_at)
      VALUES ('customer-1','customer','active',?,?)`).bind(at, at).run();
    await database.prepare(`INSERT INTO support_conversations
      (conversation_id,principal_id,conversation_type,status,title,last_committed_sequence,message_count,created_at,updated_at)
      VALUES ('ai-1','customer-1','ai','active','Help',0,0,?,?)`).bind(at, at).run();
    await appendSupportMessage(db, {
      conversationId: "ai-1", senderPrincipalId: "customer-1", senderType: "customer",
      content: "Where is my order?", clientMessageId: "ai-customer-message-01", createdAt: at,
    });
    const job = await claimAiResponseJob(db, { now: at });
    return { db, at, job: job! };
  }

  it("loads public conversation context and persists one assistant response with an outbox event", async () => {
    const { db, at, job } = await setup();
    const generator = { generate: vi.fn(async (messages) => {
      expect(messages).toEqual([{ role: "user", content: "Where is my order?" }]);
      return "Please share your order number so I can help.";
    }) };
    const messageId = await processClaimedAiResponseJob(db, job, generator, at);
    const message = await database!.prepare(
      "SELECT message_id, sender_type, visibility, content, client_message_id FROM support_messages WHERE message_id=?"
    ).bind(messageId).first<Record<string, unknown>>();
    expect(message).toMatchObject({
      message_id: messageId, sender_type: "assistant", visibility: "public",
      content: "Please share your order number so I can help.", client_message_id: `ai-job:${job.jobId}`,
    });
    const row = await database!.prepare(
      "SELECT status, response_message_id, completed_at FROM support_ai_response_jobs WHERE job_id=?"
    ).bind(job.jobId).first<Record<string, unknown>>();
    expect(row).toMatchObject({ status: "completed", response_message_id: messageId, completed_at: at });
    const events = await database!.prepare(
      "SELECT COUNT(*) AS total FROM support_outbox WHERE event_type='message.created'"
    ).first<{total:number}>();
    expect(events?.total).toBe(2);
  });

  it("does not persist an answer when the conversation is no longer active", async () => {
    const { db, at, job } = await setup();
    await database!.prepare("UPDATE support_conversations SET status='paused' WHERE conversation_id='ai-1'").run();
    const generator = { generate: vi.fn(async () => "This must not be saved.") };
    await expect(processClaimedAiResponseJob(db, job, generator, at)).rejects.toMatchObject({ code: "conversation_not_active" });
    const assistants = await database!.prepare(
      "SELECT COUNT(*) AS total FROM support_messages WHERE sender_type='assistant'"
    ).first<{total:number}>();
    expect(assistants?.total).toBe(0);
    expect(generator.generate).not.toHaveBeenCalled();
  });
});
