import { afterEach, describe, expect, it } from "vitest";
import { applyMigrations } from "../src/db/migrations";
import { migrations } from "../src/db/registry";
import { appendSupportMessage } from "../src/support/messages";
import { SQLiteD1 } from "./sqlite-d1";

describe("durable AI response job enqueue", () => {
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
      VALUES ('ai-1','customer-1','ai','active','Help',0,0,?,?),
             ('human-1','customer-1','human','active','Human',0,0,?,?)`).bind(at, at, at, at).run();
    return { db, at };
  }

  it("enqueues exactly one pending job atomically for a public customer AI message", async () => {
    const { db, at } = await setup();
    const first = await appendSupportMessage(db, {
      conversationId: "ai-1", senderPrincipalId: "customer-1", senderType: "customer",
      content: "Where is my order?", clientMessageId: "ai-customer-message-01", createdAt: at,
    });
    const retry = await appendSupportMessage(db, {
      conversationId: "ai-1", senderPrincipalId: "customer-1", senderType: "customer",
      content: "Where is my order?", clientMessageId: "ai-customer-message-01", createdAt: at,
    });
    expect(retry.duplicate).toBe(true);
    const jobs = await database?.prepare(`SELECT job_id, conversation_id, trigger_message_id, status, attempts
      FROM support_ai_response_jobs`).all();
    expect(jobs?.results).toHaveLength(1);
    expect(jobs?.results[0]).toMatchObject({
      conversation_id: "ai-1", trigger_message_id: first.messageId, status: "pending", attempts: 0,
    });
    const outbox = await database?.prepare("SELECT COUNT(*) AS total FROM support_outbox WHERE event_type='message.created'").first<{total:number}>();
    expect(outbox?.total).toBe(1);
  });

  it("does not enqueue jobs for human messages, assistant replies, or internal messages", async () => {
    const { db, at } = await setup();
    await appendSupportMessage(db, {
      conversationId: "human-1", senderPrincipalId: "customer-1", senderType: "customer",
      content: "Need an agent", clientMessageId: "human-customer-message-01", createdAt: at,
    });
    await appendSupportMessage(db, {
      conversationId: "ai-1", senderType: "assistant", content: "Hello", createdAt: at,
    });
    await appendSupportMessage(db, {
      conversationId: "ai-1", senderPrincipalId: "customer-1", senderType: "customer",
      content: "Private note", messageKind: "internal_note", visibility: "internal",
      clientMessageId: "ai-internal-message-01", createdAt: at,
    });
    const jobs = await database?.prepare("SELECT COUNT(*) AS total FROM support_ai_response_jobs").first<{total:number}>();
    expect(jobs?.total).toBe(0);
  });
});
