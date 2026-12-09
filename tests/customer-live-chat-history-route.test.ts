import { afterEach, describe, expect, it } from "vitest";
import { handleRequest } from "../src/app";
import { applyMigrations } from "../src/db/migrations";
import { migrations } from "../src/db/registry";
import { SQLiteD1 } from "./sqlite-d1";

describe("customer historical live-chat access", () => {
  let sqlite: SQLiteD1 | undefined;
  afterEach(() => sqlite?.close());

  async function setup() {
    sqlite = new SQLiteD1();
    const db = sqlite as unknown as D1Database;
    await applyMigrations(db, migrations);
    const at = "2026-12-09T18:00:00.000Z";
    const principals = [
      ["customer-1", "customer", "customer-role-1"],
      ["customer-2", "customer", "customer-role-2"],
      ["agent-1", "agent", "agent-role-1"],
    ] as const;
    for (const [principalId, type, roleId] of principals) {
      await sqlite.prepare(
        "INSERT INTO support_principals(principal_id,principal_type,status,created_at,updated_at) VALUES (?,?, 'active',?,?)",
      ).bind(principalId, type, at, at).run();
      await sqlite.prepare(
        "INSERT INTO principal_roles(assignment_id,principal_id,role,granted_at) VALUES (?,?,?,?)",
      ).bind(roleId, principalId, type, at).run();
    }
    async function session(principalId: string, sessionId: string, tokenChar: string) {
      const token = tokenChar.repeat(43);
      const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
      const hash = Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, "0")).join("");
      await sqlite?.prepare(
        "INSERT INTO support_sessions(session_id,token_hash,principal_id,issued_at,expires_at,revoked_at,last_seen_at) VALUES (?,?,?,1790000000,2000000000,NULL,1790000000)",
      ).bind(sessionId, hash, principalId).run();
      return token;
    }
    const ownerToken = await session("customer-1", "session-owner", "A");
    const otherToken = await session("customer-2", "session-other", "B");

    await sqlite.prepare(
      "INSERT INTO support_conversations(conversation_id,principal_id,conversation_type,status,title,created_at,updated_at) VALUES ('conversation-ended','customer-1','human','active','Ended live chat',?,?),('conversation-expired','customer-1','human','active','Expired live chat',?,?)",
    ).bind(at, at, at, at).run();
    await sqlite.prepare(
      "INSERT INTO support_live_chat_requests(live_chat_id,conversation_id,customer_principal_id,status,assigned_agent_principal_id,requested_at,accepted_at,ended_at,updated_at) VALUES ('chat-ended','conversation-ended','customer-1','ended','agent-1',?,?,?,?),('chat-expired','conversation-expired','customer-1','expired',NULL,?,NULL,?,?)",
    ).bind(at, at, at, at, at, at, at).run();
    await sqlite.prepare(
      "INSERT INTO support_conversation_participants(conversation_id,principal_id,participant_role,joined_at,left_at) VALUES ('conversation-ended','customer-1','customer',?,?),('conversation-expired','customer-1','customer',?,?)",
    ).bind(at, at, at, at).run();
    await sqlite.prepare(
      "INSERT INTO support_messages(message_id,conversation_id,ticket_id,sender_principal_id,sender_type,visibility,message_kind,content,conversation_sequence,ticket_sequence,created_at) VALUES ('ended-message','conversation-ended',NULL,'agent-1','agent','public','message','The chat has ended.',1,NULL,?),('expired-message','conversation-expired',NULL,'customer-1','customer','public','message','Waiting for support.',1,NULL,?)",
    ).bind(at, at).run();
    await sqlite.prepare("UPDATE support_conversations SET status='closed' WHERE conversation_id IN ('conversation-ended','conversation-expired')").run();
    return { db, ownerToken, otherToken };
  }

  it("loads the exact historical chat and public message history for its owner", async () => {
    const { db, ownerToken } = await setup();
    const detail = await handleRequest(new Request("https://support.test/v1/live-chats/chat-ended", {
      headers: { authorization: `Bearer ${ownerToken}` },
    }), { DB: db } as never);
    expect(detail.status).toBe(200);
    expect(await detail.json()).toMatchObject({
      data: { liveChatId: "chat-ended", conversationId: "conversation-ended", status: "ended" },
    });

    const messages = await handleRequest(new Request("https://support.test/v1/conversations/conversation-ended/messages?after=0&limit=100", {
      headers: { authorization: `Bearer ${ownerToken}` },
    }), { DB: db } as never);
    expect(messages.status).toBe(200);
    expect(await messages.json()).toMatchObject({
      data: { messages: [{ messageId: "ended-message", content: "The chat has ended.", visibility: "public" }] },
    });
  });

  it("restores expired history and hides another customer's chat", async () => {
    const { db, ownerToken, otherToken } = await setup();
    const current = await handleRequest(new Request("https://support.test/v1/live-chats/current", {
      headers: { authorization: `Bearer ${ownerToken}` },
    }), { DB: db } as never);
    expect(current.status).toBe(200);

    const expired = await handleRequest(new Request("https://support.test/v1/live-chats/chat-expired", {
      headers: { authorization: `Bearer ${ownerToken}` },
    }), { DB: db } as never);
    expect(expired.status).toBe(200);
    expect(await expired.json()).toMatchObject({
      data: { liveChatId: "chat-expired", conversationId: "conversation-expired", status: "expired" },
    });

    const foreignDetail = await handleRequest(new Request("https://support.test/v1/live-chats/chat-ended", {
      headers: { authorization: `Bearer ${otherToken}` },
    }), { DB: db } as never);
    expect(foreignDetail.status).toBe(404);

    const foreignMessages = await handleRequest(new Request("https://support.test/v1/conversations/conversation-ended/messages?after=0&limit=100", {
      headers: { authorization: `Bearer ${otherToken}` },
    }), { DB: db } as never);
    expect(foreignMessages.status).toBe(403);
  });
});
