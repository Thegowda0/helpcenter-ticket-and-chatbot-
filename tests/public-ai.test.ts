import { afterEach, describe, expect, it } from "vitest";
import { applyMigrations } from "../src/db/migrations";
import { migrations } from "../src/db/registry";
import { handlePublicAiRoute } from "../src/support/public-ai";
import { claimAiResponseJob } from "../src/support/ai-response-jobs";
import { processClaimedAiResponseJob } from "../src/support/ai-response-worker";
import type { Env } from "../src/env";
import { SQLiteD1 } from "./sqlite-d1";

describe("public HelpCenter AI assistant", () => {
  let database: SQLiteD1 | undefined;
  afterEach(() => database?.close());

  async function setup() {
    database = new SQLiteD1();
    const db = database as unknown as D1Database;
    await applyMigrations(db, migrations);
    const env = { DB: db } as unknown as Env;
    return { db, env };
  }

  async function call(env: Env, path: string, method: string, body?: unknown) {
    const request = new Request("https://helpcenter.example" + path, {
      method,
      headers: body === undefined ? {} : { "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const response = await handlePublicAiRoute(request, env, new URL(request.url));
    if (!response) throw new Error("Public AI route did not handle the request.");
    return { response, payload: await response.json() as { data?: Record<string, any>; error?: string } };
  }

  it("creates one active visitor conversation and restores it for the same browser key", async () => {
    const { db, env } = await setup();
    const visitorKey = "public-visitor-key-0000000000000001";

    const first = await call(env, "/v1/public/ai-conversations/current", "POST", { visitorKey });
    expect(first.response.status).toBe(201);
    expect(first.payload.data?.created).toBe(true);

    const restored = await call(env, "/v1/public/ai-conversations/current", "POST", { visitorKey });
    expect(restored.response.status).toBe(200);
    expect(restored.payload.data?.conversationId).toBe(first.payload.data?.conversationId);
    expect(restored.payload.data?.created).toBe(false);

    const anotherVisitor = await call(env, "/v1/public/ai-conversations/current", "POST", {
      visitorKey: "public-visitor-key-0000000000000002",
    });
    expect(anotherVisitor.payload.data?.conversationId).not.toBe(first.payload.data?.conversationId);

    const rows = await db.prepare(
      "SELECT COUNT(*) AS total FROM support_conversations WHERE conversation_type='ai' AND status='active' AND visitor_key_hash IS NOT NULL",
    ).first<{ total: number }>();
    expect(rows?.total).toBe(2);
  });

  it("stores visitor messages idempotently and queues the existing AI response worker", async () => {
    const { db, env } = await setup();
    const visitorKey = "public-visitor-key-0000000000000003";
    const opened = await call(env, "/v1/public/ai-conversations/current", "POST", { visitorKey });
    const conversationId = String(opened.payload.data?.conversationId);
    const messagePath = "/v1/public/ai-conversations/" + conversationId + "/messages";
    const body = {
      visitorKey,
      content: "How can I track my order?",
      clientMessageId: "visitor-message-000001",
    };

    const sent = await call(env, messagePath, "POST", body);
    expect(sent.response.status).toBe(201);
    expect(sent.payload.data?.conversationSequence).toBe(1);

    const retried = await call(env, messagePath, "POST", body);
    expect(retried.response.status).toBe(200);
    expect(retried.payload.data?.messageId).toBe(sent.payload.data?.messageId);
    expect(retried.payload.data?.duplicate).toBe(true);

    const jobs = await db.prepare(
      "SELECT COUNT(*) AS total FROM support_ai_response_jobs WHERE conversation_id=? AND status='pending'",
    ).bind(conversationId).first<{ total: number }>();
    expect(jobs?.total).toBe(1);

    const workerTime = new Date(Date.now() + 1_000).toISOString();
    const job = await claimAiResponseJob(db, { now: workerTime });
    expect(job?.conversationId).toBe(conversationId);
    expect(job).toBeTruthy();
    const responseMessageId = await processClaimedAiResponseJob(db, job!, {
      generate: async (messages) => {
        expect(messages).toContainEqual({ role: "user", content: body.content });
        return "I can help you track your order.";
      },
    }, workerTime);
    const assistantMessage = await db.prepare(
      "SELECT sender_type AS senderType,content FROM support_messages WHERE message_id=?",
    ).bind(responseMessageId).first<{ senderType: string; content: string }>();
    expect(assistantMessage).toEqual({
      senderType: "assistant",
      content: "I can help you track your order.",
    });

    const history = await call(
      env,
      messagePath + "?visitorKey=" + encodeURIComponent(visitorKey) + "&after=0&limit=10",
      "GET",
    );
    expect(history.response.status).toBe(200);
    expect(history.payload.data?.messages).toHaveLength(2);
    expect(history.payload.data?.messages?.[0]).toMatchObject({
      senderType: "visitor",
      content: body.content,
      conversationSequence: 1,
    });
    expect(history.payload.data?.messages?.[1]).toMatchObject({
      senderType: "assistant",
      content: "I can help you track your order.",
      conversationSequence: 2,
    });
  });

  it("does not reveal a visitor transcript to a different browser key", async () => {
    const { env } = await setup();
    const ownerKey = "public-visitor-key-0000000000000004";
    const otherKey = "public-visitor-key-0000000000000005";
    const opened = await call(env, "/v1/public/ai-conversations/current", "POST", { visitorKey: ownerKey });
    const conversationId = String(opened.payload.data?.conversationId);

    await expect(call(
      env,
      "/v1/public/ai-conversations/" + conversationId + "/messages?visitorKey=" + encodeURIComponent(otherKey),
      "GET",
    )).rejects.toMatchObject({ status: 404, code: "ai_conversation_not_found" });
  });

  it("rejects malformed visitor identity and oversized messages", async () => {
    const { env } = await setup();
    await expect(call(env, "/v1/public/ai-conversations/current", "POST", { visitorKey: "short" }))
      .rejects.toMatchObject({ status: 400, code: "visitor_identity_invalid" });

    const visitorKey = "public-visitor-key-0000000000000006";
    const opened = await call(env, "/v1/public/ai-conversations/current", "POST", { visitorKey });
    const conversationId = String(opened.payload.data?.conversationId);
    await expect(call(env, "/v1/public/ai-conversations/" + conversationId + "/messages", "POST", {
      visitorKey,
      content: "x".repeat(8001),
      clientMessageId: "visitor-message-oversized",
    })).rejects.toMatchObject({ status: 400, code: "message_content_too_long" });
  });
});
