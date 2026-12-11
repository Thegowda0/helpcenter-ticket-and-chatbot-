import { afterEach, describe, expect, it, vi } from "vitest";
import type { Env } from "../src/env";
import { applyMigrations } from "../src/db/migrations";
import { migrations } from "../src/db/registry";
import { handlePublicAiRoute } from "../src/support/public-ai";
import { SQLiteD1 } from "./sqlite-d1";

describe("guest AI attachment handoff", () => {
  let database: SQLiteD1 | undefined;

  afterEach(() => database?.close());

  async function setup() {
    database = new SQLiteD1();
    const db = database as unknown as D1Database;
    await applyMigrations(db, migrations);

    const objects = new Map<string, Uint8Array>();
    const bucket = {
      put: vi.fn(async (key: string, value: Uint8Array) => {
        objects.set(key, new Uint8Array(value));
      }),
      get: vi.fn(async (key: string) => {
        const value = objects.get(key);
        if (!value) return null;
        const copy = new Uint8Array(value.byteLength);
        copy.set(value);
        return { body: new Response(copy.buffer as ArrayBuffer).body };
      }),
      delete: vi.fn(async (key: string) => {
        objects.delete(key);
      }),
    };
    const env = { DB: db, SUPPORT_ATTACHMENTS: bucket } as unknown as Env;
    return { db, env, objects, bucket };
  }

  async function call(env: Env, path: string, method: string, body?: unknown) {
    const isForm = typeof FormData !== "undefined" && body instanceof FormData;
    const request = new Request("https://helpcenter.example" + path, {
      method,
      headers: body === undefined || isForm ? {} : { "Content-Type": "application/json" },
      body: body === undefined ? undefined : isForm ? body : JSON.stringify(body),
    });
    const response = await handlePublicAiRoute(request, env, new URL(request.url));
    if (!response) throw new Error("Public AI route did not handle the request.");
    if (response.headers.get("content-type")?.includes("application/json")) {
      return { response, payload: await response.json() as { data?: Record<string, any> } };
    }
    return { response, payload: null };
  }

  it("keeps attachment ownership, transfers files on handoff, and safely resumes a retried handoff", async () => {
    const { db, env, objects, bucket } = await setup();
    const visitorKey = "aabbccdd-0011-4233-8455-667788993300";
    const sessionId = "11112222-3333-4444-8555-666677773300";

    const opened = await call(env, "/v1/public/ai-conversations", "POST", { visitorKey, sessionId });
    expect(opened.response.status).toBe(201);
    const conversationId = String(opened.payload?.data?.conversationId);
    expect(conversationId).toBeTruthy();

    const imageBytes = Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10, 0]);
    const form = new FormData();
    form.append("visitorKey", visitorKey);
    form.append("sessionId", sessionId);
    form.append("file", new File([imageBytes], "order-proof.png", { type: "image/png" }));

    const uploaded = await call(
      env,
      "/v1/public/ai-conversations/" + encodeURIComponent(conversationId) + "/attachments",
      "POST",
      form,
    );
    expect(uploaded.response.status).toBe(201);
    const attachmentId = String(uploaded.payload?.data?.attachmentId);
    expect(attachmentId).toBeTruthy();
    expect(uploaded.payload?.data).toMatchObject({
      fileName: "order-proof.png",
      contentType: "image/png",
      byteSize: imageBytes.byteLength,
    });
    expect(objects.size).toBe(1);
    expect(bucket.put).toHaveBeenCalledOnce();

    const staged = await call(
      env,
      "/v1/public/ai-conversations/" + encodeURIComponent(conversationId) +
        "/attachments?visitorKey=" + encodeURIComponent(visitorKey) +
        "&sessionId=" + encodeURIComponent(sessionId),
      "GET",
    );
    expect(staged.payload?.data?.items).toHaveLength(1);
    expect(staged.payload?.data?.items?.[0]).toMatchObject({
      attachmentId,
      fileName: "order-proof.png",
      scanStatus: "pending",
    });

    await expect(call(
      env,
      "/v1/public/ai-conversations/" + encodeURIComponent(conversationId) +
        "/attachments?visitorKey=" + encodeURIComponent(visitorKey) +
        "&sessionId=" + encodeURIComponent("99992222-3333-4444-8555-666677773300"),
      "GET",
    )).rejects.toMatchObject({ status: 404 });

    const issue = "My order has not arrived even though the tracking page says it was delivered. " +
      "I checked the delivery location and contacted the building reception, but the parcel is still missing. " +
      "Please have a support agent review the order and help me resolve this.";
    const handoffBody = {
      visitorKey,
      sessionId,
      name: "Guest Customer",
      email: "guest.attachments@example.com",
      issue,
      idempotencyKey: "guest-attachment-handoff-00001",
      attachmentIds: [attachmentId],
    };
    const handoffPath = "/v1/public/ai-conversations/" + encodeURIComponent(conversationId) + "/escalate";
    const handedOff = await call(env, handoffPath, "POST", handoffBody);
    expect(handedOff.response.status).toBe(201);
    const liveChatId = String(handedOff.payload?.data?.liveChatId);
    const liveConversationId = String(handedOff.payload?.data?.conversationId);
    const firstMessageId = String(handedOff.payload?.data?.firstMessageId);
    expect(liveChatId).toBeTruthy();
    expect(liveConversationId).toBeTruthy();
    expect(firstMessageId).toBeTruthy();

    // Simulate an HTTP response being lost after the server has committed a reply.
    // The browser must retry with the same client ID and receive the original row.
    const liveMessagePath = "/v1/public/live-chats/" + encodeURIComponent(liveChatId) + "/messages";
    const firstRetryBody = {
      visitorKey,
      sessionId,
      content: "I checked with reception again and the parcel is still missing.",
      clientMessageId: "guest-reply-retry-000001",
    };
    const firstReply = await call(env, liveMessagePath, "POST", firstRetryBody);
    expect(firstReply.response.status).toBe(201);

    const secondRetryBody = {
      visitorKey,
      sessionId,
      content: "I have also checked with my neighbours and nobody received the parcel.",
      clientMessageId: "guest-reply-retry-000002",
    };
    const secondReply = await call(env, liveMessagePath, "POST", secondRetryBody);
    expect(secondReply.response.status).toBe(201);

    // The first concern plus these two replies exhaust the waiting allowance.
    // Retrying the second reply must still resolve to the original committed row.
    const retriedReply = await call(env, liveMessagePath, "POST", secondRetryBody);
    expect(retriedReply.response.status).toBe(200);
    expect(retriedReply.payload?.data).toMatchObject({
      messageId: secondReply.payload?.data?.messageId,
      conversationSequence: secondReply.payload?.data?.conversationSequence,
      duplicate: true,
    });
    const retryRows = await db.prepare(
      "SELECT COUNT(*) AS total FROM support_messages WHERE conversation_id=? AND client_message_id=?",
    ).bind(liveConversationId, secondRetryBody.clientMessageId).first<{ total: number }>();
    expect(retryRows?.total).toBe(1);

    await expect(call(env, liveMessagePath, "POST", {
      visitorKey,
      sessionId,
      content: "This is a fourth waiting message and must be blocked.",
      clientMessageId: "guest-reply-retry-000003",
    })).rejects.toMatchObject({status:409,code:"live_chat_pre_agent_limit"});

    const attachment = await db.prepare(
      "SELECT conversation_id AS conversationId,ticket_id AS ticketId,uploaded_by_principal_id AS uploaderPrincipalId," +
        "message_id AS messageId,status,scan_status AS scanStatus FROM support_attachments WHERE attachment_id=?",
    ).bind(attachmentId).first<{
      conversationId: string; ticketId: string | null; uploaderPrincipalId: string | null;
      messageId: string | null; status: string; scanStatus: string;
    }>();
    expect(attachment).toMatchObject({
      conversationId: liveConversationId,
      ticketId: null,
      messageId: firstMessageId,
      status: "attached",
      scanStatus: "pending",
    });
    expect(attachment?.uploaderPrincipalId).toBeTruthy();

    const source = await db.prepare(
      "SELECT status FROM support_conversations WHERE conversation_id=?",
    ).bind(conversationId).first<{ status: string }>();
    expect(source?.status).toBe("converted");

    // A lost response must not strand attachments after the AI conversation converts.
    const retried = await call(env, handoffPath, "POST", handoffBody);
    expect(retried.response.status).toBe(200);
    expect(retried.payload?.data?.liveChatId).toBe(liveChatId);
    expect(retried.payload?.data?.firstMessageId).toBe(firstMessageId);

    const chatCount = await db.prepare(
      "SELECT COUNT(*) AS total FROM support_live_chat_requests WHERE origin_ai_conversation_id=?",
    ).bind(conversationId).first<{ total: number }>();
    const messageCount = await db.prepare(
      "SELECT COUNT(*) AS total FROM support_messages WHERE conversation_id=? AND client_message_id LIKE 'guest_handoff_%'",
    ).bind(liveConversationId).first<{ total: number }>();
    const attachedCount = await db.prepare(
      "SELECT COUNT(*) AS total FROM support_attachments WHERE attachment_id=? AND conversation_id=? AND message_id=? AND status='attached'",
    ).bind(attachmentId, liveConversationId, firstMessageId).first<{ total: number }>();
    expect(chatCount?.total).toBe(1);
    expect(messageCount?.total).toBe(1);
    expect(attachedCount?.total).toBe(1);

    await db.prepare(
      "UPDATE support_attachments SET scan_status='clean' WHERE attachment_id=?",
    ).bind(attachmentId).run();

    const downloaded = await call(
      env,
      "/v1/public/attachments/" + encodeURIComponent(attachmentId) +
        "?visitorKey=" + encodeURIComponent(visitorKey) +
        "&sessionId=" + encodeURIComponent(sessionId),
      "GET",
    );
    expect(downloaded.response.status).toBe(200);
    expect(new Uint8Array(await downloaded.response.arrayBuffer())).toEqual(imageBytes);

    await expect(call(
      env,
      "/v1/public/attachments/" + encodeURIComponent(attachmentId) +
        "?visitorKey=" + encodeURIComponent(visitorKey) +
        "&sessionId=" + encodeURIComponent("99992222-3333-4444-8555-666677773300"),
      "GET",
    )).rejects.toMatchObject({ status: 404 });
  });
});
