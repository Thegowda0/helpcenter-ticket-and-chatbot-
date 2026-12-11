import { afterEach, describe, expect, it } from "vitest";
import type { Env } from "../src/env";
import { applyMigrations } from "../src/db/migrations";
import { migrations } from "../src/db/registry";
import { claimAiResponseJob } from "../src/support/ai-response-jobs";
import { processClaimedAiResponseJob } from "../src/support/ai-response-worker";
import { handlePublicAiRoute } from "../src/support/public-ai";
import { convertStaleGuestLiveChatsToTickets } from "../src/support/guest-live-chat-conversion";
import { updateAgentPresence } from "../src/support/agent-presence";
import { setConversationTyping } from "../src/support/live-chat-typing";
import { SQLiteD1 } from "./sqlite-d1";

describe("reference HelpCenter public AI conversations", () => {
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
    return { response, payload: await response.json() as { data?: Record<string, any> } };
  }

  it("creates and restores independent AI sessions for the same visitor", async () => {
    const { db, env } = await setup();
    const visitorKey = "aabbccdd-0011-4233-8455-667788990011";
    const sessionId = "11112222-3333-4444-8555-666677778888";
    const first = await call(env, "/v1/public/ai-conversations", "POST", { visitorKey, sessionId });
    expect(first.response.status).toBe(201);
    expect(first.payload.data?.created).toBe(true);
    expect(first.payload.data?.status).toBe("active");

    const restored = await call(env, "/v1/public/ai-conversations", "POST", { visitorKey, sessionId });
    expect(restored.response.status).toBe(200);
    expect(restored.payload.data?.conversationId).toBe(first.payload.data?.conversationId);
    expect(restored.payload.data?.created).toBe(false);

    const second = await call(env, "/v1/public/ai-conversations", "POST", {
      visitorKey,
      sessionId: "99992222-3333-4444-8555-666677778888",
    });
    expect(second.response.status).toBe(201);
    expect(second.payload.data?.conversationId).not.toBe(first.payload.data?.conversationId);

    const list = await call(
      env,
      "/v1/public/ai-conversations?visitorKey=" + encodeURIComponent(visitorKey),
      "GET",
    );
    expect(list.payload.data?.items).toHaveLength(2);

    const stored = await db.prepare(
      "SELECT COUNT(*) AS total FROM support_conversations WHERE conversation_type='ai' AND principal_id IS NULL AND visitor_key_hash IS NOT NULL AND visitor_session_hash IS NOT NULL",
    ).first<{ total: number }>();
    expect(stored?.total).toBe(2);
  });

  it("saves visitor turns idempotently and runs them through the existing AI worker", async () => {
    const { db, env } = await setup();
    const visitorKey = "aabbccdd-0011-4233-8455-667788990022";
    const sessionId = "22222222-3333-4444-8555-666677778888";
    const opened = await call(env, "/v1/public/ai-conversations", "POST", { visitorKey, sessionId });
    const conversationId = String(opened.payload.data?.conversationId);
    const path = "/v1/public/ai-conversations/" + conversationId + "/messages";
    const body = {
      visitorKey,
      sessionId,
      content: "How do I track my order?",
      clientMessageId: "public-ai-message-0001",
    };

    const sent = await call(env, path, "POST", body);
    expect(sent.response.status).toBe(201);
    expect(sent.payload.data?.conversationSequence).toBe(1);

    const retried = await call(env, path, "POST", body);
    expect(retried.response.status).toBe(200);
    expect(retried.payload.data?.messageId).toBe(sent.payload.data?.messageId);
    expect(retried.payload.data?.duplicate).toBe(true);

    const jobs = await db.prepare(
      "SELECT COUNT(*) AS total FROM support_ai_response_jobs WHERE conversation_id=? AND status='pending'",
    ).bind(conversationId).first<{ total: number }>();
    expect(jobs?.total).toBe(1);

    const job = await claimAiResponseJob(db, { now: new Date(Date.now() + 2_000).toISOString() });
    expect(job?.conversationId).toBe(conversationId);
    expect(job).toBeTruthy();
    const responseMessageId = await processClaimedAiResponseJob(db, job!, {
      generate: async messages => {
        expect(messages).toContainEqual({ role: "user", content: body.content });
        return "Open your orders page and select the order to view its tracking details.";
      },
    }, new Date(Date.now() + 3_000).toISOString());

    const assistant = await db.prepare(
      "SELECT sender_type AS senderType,content FROM support_messages WHERE message_id=?",
    ).bind(responseMessageId).first<{ senderType: string; content: string }>();
    expect(assistant).toEqual({
      senderType: "assistant",
      content: "Open your orders page and select the order to view its tracking details.",
    });

    const history = await call(
      env,
      path + "?visitorKey=" + encodeURIComponent(visitorKey) +
        "&sessionId=" + encodeURIComponent(sessionId) + "&after=0&limit=10",
      "GET",
    );
    expect(history.payload.data?.messages).toHaveLength(2);
    expect(history.payload.data?.messages?.[0]).toMatchObject({
      senderType: "visitor",
      content: body.content,
      conversationSequence: 1,
    });
    expect(history.payload.data?.messages?.[1]).toMatchObject({
      senderType: "assistant",
      content: "Open your orders page and select the order to view its tracking details.",
      conversationSequence: 2,
    });

    const feedbackPath = "/v1/public/ai-conversations/" + conversationId +
      "/messages/" + responseMessageId + "/feedback";
    const firstVote = await call(env, feedbackPath, "POST", {
      visitorKey, sessionId, helpful: true, comment: "This answered my question.",
    });
    expect(firstVote.payload.data).toMatchObject({
      helpful: true,
      total: 1,
      helpfulCount: 1,
      notHelpfulCount: 0,
    });

    const changedVote = await call(env, feedbackPath, "POST", {
      visitorKey, sessionId, helpful: false, comment: "I still need more detail.",
    });
    expect(changedVote.payload.data).toMatchObject({
      helpful: false,
      total: 1,
      helpfulCount: 0,
      notHelpfulCount: 1,
    });
    expect(changedVote.payload.data?.feedbackId).toBe(firstVote.payload.data?.feedbackId);

    const feedbackRows = await db.prepare(
      "SELECT COUNT(*) AS total FROM support_ai_answer_feedback WHERE message_id=? AND visitor_key_hash IS NOT NULL",
    ).bind(responseMessageId).first<{ total: number }>();
    expect(feedbackRows?.total).toBe(1);

    await expect(call(env, feedbackPath, "POST", {
      visitorKey, sessionId, helpful: "yes",
    })).rejects.toMatchObject({ status: 400, code: "ai_feedback_vote_invalid" });
  });


  it("hands a guest AI session to the human queue and enforces the pre-agent message limit", async () => {
    const { db, env } = await setup();
    const visitorKey = "aabbccdd-0011-4233-8455-667788991100";
    const sessionId = "11112222-3333-4444-8555-666688889999";
    const opened = await call(env, "/v1/public/ai-conversations", "POST", { visitorKey, sessionId });
    const aiConversationId = String(opened.payload.data?.conversationId);
    const issue = "I have already checked my order history and tracking page, but my parcel has not arrived. I need someone from the support team to review this delivery and help me understand the next steps.";

    const escalated = await call(env, "/v1/public/ai-conversations/" + aiConversationId + "/escalate", "POST", {
      visitorKey,
      sessionId,
      name: "Guest Customer",
      email: "guest.support@example.com",
      issue,
      idempotencyKey: "guest-handoff-request-000001",
    });
    expect(escalated.response.status).toBe(201);
    expect(escalated.payload.data).toMatchObject({
      status: "waiting",
      agentAssigned: false,
      agentConnected: false,
      maxWaitMessages: 3,
      waitMinutes: 5,
      firstMessageSequence: 2,
    });

    const liveChatId = String(escalated.payload.data?.liveChatId);
    const conversationId = String(escalated.payload.data?.conversationId);
    expect(liveChatId).toBeTruthy();
    expect(conversationId).toBeTruthy();

    const source = await db.prepare(
      "SELECT status,visitor_session_hash AS visitorSessionHash FROM support_conversations WHERE conversation_id=?",
    ).bind(aiConversationId).first<{status:string;visitorSessionHash:string}>();
    expect(source?.status).toBe("converted");
    expect(source?.visitorSessionHash).toBeTruthy();

    const guestIdentity = await db.prepare(
      "SELECT visitor_key_hash AS visitorKeyHash,visitor_session_hash AS visitorSessionHash,guest_email AS guestEmail FROM support_guest_identities LIMIT 1",
    ).first<{visitorKeyHash:string;visitorSessionHash:string;guestEmail:string}>();
    expect(guestIdentity).toMatchObject({
      guestEmail: "guest.support@example.com",
    });

    const restored = await call(
      env,
      "/v1/public/ai-conversations/" + aiConversationId + "/escalation?visitorKey=" +
        encodeURIComponent(visitorKey) + "&sessionId=" + encodeURIComponent(sessionId),
      "GET",
    );
    expect(restored.payload.data?.liveChat).toMatchObject({
      liveChatId,
      conversationId,
      status: "waiting",
    });

    const history = await call(
      env,
      "/v1/public/live-chats/" + liveChatId + "/messages?visitorKey=" +
        encodeURIComponent(visitorKey) + "&sessionId=" + encodeURIComponent(sessionId) + "&after=0&limit=20",
      "GET",
    );
    expect(history.payload.data?.messages).toHaveLength(1);
    expect(history.payload.data?.messages?.[0]).toMatchObject({
      senderType: "visitor",
      content: issue,
      conversationSequence: 2,
    });

    const second = await call(env, "/v1/public/live-chats/" + liveChatId + "/messages", "POST", {
      visitorKey, sessionId, content: "I can also provide the order number if needed.", clientMessageId: "guest-live-message-0002",
    });
    expect(second.response.status).toBe(201);
    const third = await call(env, "/v1/public/live-chats/" + liveChatId + "/messages", "POST", {
      visitorKey, sessionId, content: "Please let me know when an agent is available.", clientMessageId: "guest-live-message-0003",
    });
    expect(third.response.status).toBe(201);

    await expect(call(env, "/v1/public/live-chats/" + liveChatId + "/messages", "POST", {
      visitorKey, sessionId, content: "One more detail about the delivery.", clientMessageId: "guest-live-message-0004",
    })).rejects.toMatchObject({ status: 409, code: "live_chat_pre_agent_limit" });

    await expect(call(
      env,
      "/v1/public/live-chats/" + liveChatId + "/messages?visitorKey=" +
        encodeURIComponent("aabbccdd-0011-4233-8455-667788992200") + "&sessionId=" + encodeURIComponent(sessionId),
      "GET",
    )).rejects.toMatchObject({ status: 404, code: "live_chat_not_found" });

    const emailMessages: Array<{to:string;subject:string;text:string;html:string}> = [];
    const emailEnv = {
      ...env,
      SUPPORT_EMAIL_FROM: "support@example.com",
      SUPPORT_EMAIL: {
        send: async (message: {to:string;subject:string;text:string;html:string}) => {
          emailMessages.push(message);
          return {messageId:"guest-otp-test-message"};
        },
      },
    } as unknown as Env;
    const converted = await convertStaleGuestLiveChatsToTickets(
      emailEnv,
      new Date(Date.now() + 5 * 60 * 1000 + 1_000),
      40,
    );
    expect(converted).toMatchObject({scanned:1,converted:1,otpSent:1,failed:0});
    expect(emailMessages).toHaveLength(1);
    expect(emailMessages[0].to).toBe("guest.support@example.com");
    expect(emailMessages[0].subject).toContain("HelpCenter ticket HC-");
    const code = emailMessages[0].text.match(/\n(\d{6})\n/)?.[1];
    expect(code).toMatch(/^\d{6}$/);

    const ticket = await db.prepare(
      "SELECT ticket_id AS ticketId,ticket_number AS ticketNumber,status,human_conversation_id AS humanConversationId,guest_email AS guestEmail FROM support_tickets LIMIT 1",
    ).first<{ticketId:string;ticketNumber:string;status:string;humanConversationId:string;guestEmail:string}>();
    expect(ticket).toMatchObject({
      status: "queued",
      humanConversationId: conversationId,
      guestEmail: "guest.support@example.com",
    });

    const liveState = await db.prepare(
      "SELECT status FROM support_live_chat_requests WHERE live_chat_id=?",
    ).bind(liveChatId).first<{status:string}>();
    expect(liveState?.status).toBe("expired");

    const ticketPath = "/v1/public/guest-tickets/" + ticket!.ticketId;
    await expect(call(
      emailEnv,
      ticketPath + "/messages?visitorKey=" + encodeURIComponent(visitorKey) + "&sessionId=" + encodeURIComponent(sessionId),
      "GET",
    )).rejects.toMatchObject({status:428,code:"guest_ticket_email_verification_required"});

    const statusAfterTimeout = await call(
      emailEnv,
      "/v1/public/ai-conversations/" + aiConversationId + "/escalation?visitorKey=" +
        encodeURIComponent(visitorKey) + "&sessionId=" + encodeURIComponent(sessionId),
      "GET",
    );
    expect(statusAfterTimeout.payload.data?.ticket).toMatchObject({
      ticketId: ticket!.ticketId,
      ticketNumber: ticket!.ticketNumber,
      emailVerified: false,
      accessVerificationRequired: true,
    });

    const verified = await call(emailEnv,ticketPath + "/verify","POST",{visitorKey,sessionId,code});
    expect(verified.payload.data).toMatchObject({
      verified: true,
      ticketId: ticket!.ticketId,
      ticketNumber: ticket!.ticketNumber,
    });

    const ticketHistory = await call(
      emailEnv,
      ticketPath + "/messages?visitorKey=" + encodeURIComponent(visitorKey) + "&sessionId=" + encodeURIComponent(sessionId) + "&after=0&limit=20",
      "GET",
    );
    expect(ticketHistory.payload.data?.ticket).toMatchObject({emailVerified:true,status:"queued"});
    expect(ticketHistory.payload.data?.messages).toHaveLength(3);
    expect(ticketHistory.payload.data?.messages?.[0]).toMatchObject({
      senderType:"visitor",content:issue,conversationSequence:2,
    });

    const replyBody = {
      visitorKey,sessionId,content:"I have now verified my email and can provide any further details needed.",
      clientMessageId:"guest-ticket-reply-0001",
    };
    const reply = await call(emailEnv,ticketPath + "/messages","POST",replyBody);
    expect(reply.response.status).toBe(201);
    expect(reply.payload.data?.ticketId).toBe(ticket!.ticketId);
    const retriedReply = await call(emailEnv,ticketPath + "/messages","POST",replyBody);
    expect(retriedReply.response.status).toBe(200);
    expect(retriedReply.payload.data).toMatchObject({
      messageId:reply.payload.data?.messageId,
      duplicate:true,
    });

    // Three visitor messages already exist in the original waiting chat.
    // Add six replies to reach the ten-per-minute ticket rate limit, then
    // ensure a retry of the last committed reply is still idempotent.
    let lastTicketReply:{visitorKey:string;sessionId:string;content:string;clientMessageId:string}|null=null;
    for(let index=2;index<=7;index++){
      lastTicketReply={
        visitorKey,sessionId,
        content:"Additional verified ticket detail number "+index+".",
        clientMessageId:"guest-ticket-reply-"+String(index).padStart(4,"0"),
      };
      const sent=await call(emailEnv,ticketPath + "/messages","POST",lastTicketReply);
      expect(sent.response.status).toBe(201);
    }
    const repeatedLastTicketReply = await call(emailEnv,ticketPath + "/messages","POST",lastTicketReply);
    expect(repeatedLastTicketReply.response.status).toBe(200);
    expect(repeatedLastTicketReply.payload.data).toMatchObject({
      duplicate:true,
    });

    const ownerRows = await db.prepare(
      "SELECT email_verified_at AS emailVerifiedAt,otp_hash AS otpHash,otp_attempts AS otpAttempts FROM support_guest_ticket_access WHERE ticket_id=?",
    ).bind(ticket!.ticketId).first<{emailVerifiedAt:string|null;otpHash:string|null;otpAttempts:number}>();
    expect(ownerRows?.emailVerifiedAt).toBeTruthy();
    expect(ownerRows?.otpHash).toBeNull();

  });


  it("reports effective agent presence and guest/agent typing for the owning live-chat session", async () => {
    const { db, env } = await setup();
    const visitorKey = "aabbccdd-0011-4233-8455-667788994400";
    const sessionId = "44442222-3333-4444-8555-666677779900";
    const opened = await call(env,"/v1/public/ai-conversations","POST",{visitorKey,sessionId});
    const aiConversationId = String(opened.payload.data?.conversationId);
    const issue = "I need an agent to review an issue with my account. I have already checked the HelpCenter instructions and the problem continues after following the recommended steps.";
    const handoff = await call(env,"/v1/public/ai-conversations/"+aiConversationId+"/escalate","POST",{
      visitorKey,sessionId,name:"Presence Test Guest",email:"presence.guest@example.com",
      issue,idempotencyKey:"guest-live-presence-0001",
    });
    const liveChatId = String(handoff.payload.data?.liveChatId);
    const conversationId = String(handoff.payload.data?.conversationId);

    const waiting = await call(env,
      "/v1/public/live-chats/"+liveChatId+"/activity?visitorKey="+encodeURIComponent(visitorKey)+"&sessionId="+encodeURIComponent(sessionId),
      "GET",
    );
    expect(waiting.payload.data).toMatchObject({
      status:"waiting",agentOnline:false,availableAgentCount:0,visitorTyping:false,agentTyping:false,
    });

    const visitorTyping = await call(env,"/v1/public/live-chats/"+liveChatId+"/typing","POST",{
      visitorKey,sessionId,isTyping:true,
    });
    expect(visitorTyping.payload.data).toMatchObject({typing:true});
    const waitingWhileTyping = await call(env,
      "/v1/public/live-chats/"+liveChatId+"/activity?visitorKey="+encodeURIComponent(visitorKey)+"&sessionId="+encodeURIComponent(sessionId),
      "GET",
    );
    expect(waitingWhileTyping.payload.data?.visitorTyping).toBe(true);

    const agentId = "agent_presence_fixture_01";
    const now = new Date().toISOString();
    await db.prepare(
      "INSERT INTO support_principals (principal_id,principal_type,status,display_name,email_normalized,created_at,updated_at) VALUES (?,'agent','active','Online Agent','presence.agent@example.com',?,?)",
    ).bind(agentId,now,now).run();
    await db.prepare(
      "INSERT INTO principal_roles (assignment_id,principal_id,role,granted_by_principal_id,granted_at,revoked_at) VALUES (?,?, 'agent',NULL,?,NULL)",
    ).bind("presence_role_assignment_0001",agentId,now).run();
    await updateAgentPresence(db as unknown as D1Database,agentId,{isAvailable:true,timezone:"UTC"});
    await db.prepare(
      "UPDATE support_live_chat_requests SET status='accepted',assigned_agent_principal_id=?,accepted_at=?,updated_at=? WHERE live_chat_id=?",
    ).bind(agentId,now,now,liveChatId).run();

    await setConversationTyping(db as unknown as D1Database,{
      conversationId,principalId:agentId,actorType:"agent",isTyping:true,
    });
    const accepted = await call(env,
      "/v1/public/live-chats/"+liveChatId+"/activity?visitorKey="+encodeURIComponent(visitorKey)+"&sessionId="+encodeURIComponent(sessionId),
      "GET",
    );
    expect(accepted.payload.data).toMatchObject({
      status:"accepted",agentName:"Online Agent",agentOnline:true,availableAgentCount:null,
      visitorTyping:true,agentTyping:true,
    });

    await call(env,"/v1/public/live-chats/"+liveChatId+"/typing","POST",{visitorKey,sessionId,isTyping:false});
    const stopped = await call(env,
      "/v1/public/live-chats/"+liveChatId+"/activity?visitorKey="+encodeURIComponent(visitorKey)+"&sessionId="+encodeURIComponent(sessionId),
      "GET",
    );
    expect(stopped.payload.data?.visitorTyping).toBe(false);
    expect(stopped.payload.data?.agentTyping).toBe(true);

    await setConversationTyping(db as unknown as D1Database,{
      conversationId,principalId:agentId,actorType:"agent",isTyping:true,
    },new Date(Date.now()-10_000));
    const expired = await call(env,
      "/v1/public/live-chats/"+liveChatId+"/activity?visitorKey="+encodeURIComponent(visitorKey)+"&sessionId="+encodeURIComponent(sessionId),
      "GET",
    );
    expect(expired.payload.data?.agentTyping).toBe(false);

    await expect(call(env,"/v1/public/live-chats/"+liveChatId+"/typing","POST",{
      visitorKey:"aabbccdd-0011-4233-8455-667788994401",sessionId,isTyping:true,
    })).rejects.toMatchObject({status:404,code:"live_chat_not_found"});
  });

  it("registers and revokes Web Push for the exact guest support session", async () => {
    const { db, env } = await setup();
    const visitorKey = "aabbccdd-0011-4233-8455-667788993300";
    const sessionId = "33332222-3333-4444-8555-666677779900";
    const opened = await call(env, "/v1/public/ai-conversations", "POST", { visitorKey, sessionId });
    const conversationId = String(opened.payload.data?.conversationId);
    const issue = "I need a support agent to review a problem with my account. I have already checked the HelpCenter article and the issue is still happening.";
    const handoff = await call(env, "/v1/public/ai-conversations/" + conversationId + "/escalate", "POST", {
      visitorKey, sessionId, name: "Guest Customer", email: "guest.push@example.com",
      issue, idempotencyKey: "guest-push-handoff-0001",
    });
    expect(handoff.response.status).toBe(201);

    const endpoint = "https://fcm.googleapis.com/fcm/send/guest-push-test-endpoint";
    const registered = await call(env, "/v1/public/push/subscriptions", "POST", {
      visitorKey, sessionId, endpoint,
      keys: { p256dh: "A".repeat(87), auth: "A".repeat(22) },
    });
    expect(registered.response.status).toBe(201);
    expect(registered.payload.data).toMatchObject({ registered: true });

    const saved = await db.prepare(
      "SELECT s.principal_id AS principalId,g.visitor_session_hash AS visitorSessionHash,s.revoked_at AS revokedAt " +
      "FROM support_push_subscriptions s JOIN support_guest_identities g ON g.principal_id=s.principal_id WHERE s.endpoint=? LIMIT 1",
    ).bind(endpoint).first<{ principalId: string; visitorSessionHash: string; revokedAt: string | null }>();
    expect(saved?.principalId).toMatch(/^guest_/);
    expect(saved?.revokedAt).toBeNull();

    await expect(call(env, "/v1/public/push/subscriptions", "POST", {
      visitorKey: "aabbccdd-0011-4233-8455-667788993301", sessionId, endpoint,
      keys: { p256dh: "A".repeat(87), auth: "A".repeat(22) },
    })).rejects.toMatchObject({ status: 404, code: "guest_identity_not_found" });

    const revoked = await call(env, "/v1/public/push/subscriptions", "DELETE", {
      visitorKey, sessionId, endpoint,
    });
    expect(revoked.payload.data).toMatchObject({ revoked: true });
  });

  it("does not expose a conversation to another visitor or another session", async () => {
    const { env } = await setup();
    const visitorKey = "aabbccdd-0011-4233-8455-667788990033";
    const sessionId = "33332222-3333-4444-8555-666677778888";
    const opened = await call(env, "/v1/public/ai-conversations", "POST", { visitorKey, sessionId });
    const conversationId = String(opened.payload.data?.conversationId);

    await expect(call(
      env,
      "/v1/public/ai-conversations/" + conversationId + "/messages?visitorKey=" +
        encodeURIComponent("aabbccdd-0011-4233-8455-667788990044") +
        "&sessionId=" + encodeURIComponent(sessionId),
      "GET",
    )).rejects.toMatchObject({ status: 404, code: "ai_conversation_not_found" });

    await expect(call(
      env,
      "/v1/public/ai-conversations/" + conversationId + "/messages?visitorKey=" +
        encodeURIComponent(visitorKey) +
        "&sessionId=" + encodeURIComponent("44442222-3333-4444-8555-666677778888"),
      "GET",
    )).rejects.toMatchObject({ status: 404, code: "ai_conversation_not_found" });
  });

  it("validates visitor IDs, message length and idempotency keys", async () => {
    const { env } = await setup();
    await expect(call(env, "/v1/public/ai-conversations", "POST", {
      visitorKey: "short",
      sessionId: "55552222-3333-4444-8555-666677778888",
    })).rejects.toMatchObject({ status: 400, code: "ai_visitor_identity_invalid" });

    const visitorKey = "aabbccdd-0011-4233-8455-667788990055";
    const sessionId = "55552222-3333-4444-8555-666677778888";
    const opened = await call(env, "/v1/public/ai-conversations", "POST", { visitorKey, sessionId });
    const path = "/v1/public/ai-conversations/" + String(opened.payload.data?.conversationId) + "/messages";

    await expect(call(env, path, "POST", {
      visitorKey, sessionId, content: "x".repeat(1201), clientMessageId: "public-ai-message-0002",
    })).rejects.toMatchObject({ status: 400, code: "message_content_too_long" });

    await expect(call(env, path, "POST", {
      visitorKey, sessionId, content: "Track my order", clientMessageId: "short",
    })).rejects.toMatchObject({ status: 400, code: "client_message_id_required" });
  });
});
