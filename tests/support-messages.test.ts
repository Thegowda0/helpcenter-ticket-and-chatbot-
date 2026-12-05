import { describe, expect, it } from "vitest";
import { appendSupportMessage } from "../src/support/messages";
import { HttpError } from "../src/http/errors";

describe("support message input contract", () => {
  it("rejects internal notes that could be customer-visible", async () => {
    await expect(appendSupportMessage({} as D1Database, {
      conversationId: "conv_1",
      senderType: "agent",
      clientMessageId: "client-msg-0001",
      content: "Internal note",
      messageKind: "internal_note",
      visibility: "public",
    })).rejects.toMatchObject({ status: 400, code: "internal_message_visibility_required" });
  });

  it("requires stable client IDs for customer and agent sends", async () => {
    await expect(appendSupportMessage({} as D1Database, {
      conversationId: "conv_1",
      senderType: "customer",
      content: "Hello",
    })).rejects.toMatchObject({ status: 400, code: "client_message_id_required" });
  });

  it("rejects oversized message content before database access", async () => {
    await expect(appendSupportMessage({} as D1Database, {
      conversationId: "conv_1",
      senderType: "visitor",
      clientMessageId: "client-msg-0002",
      content: "x".repeat(20001),
    })).rejects.toBeInstanceOf(HttpError);
  });

  it("rejects malformed identifiers and message metadata", async () => {
    await expect(appendSupportMessage({} as D1Database, {
      conversationId: "bad id",
      senderType: "system",
      content: "System event",
    })).rejects.toMatchObject({ status: 400, code: "invalid_support_reference" });
    await expect(appendSupportMessage({} as D1Database, {
      conversationId: "conv_1",
      senderType: "system",
      content: "System event",
      metadata: { value: "x".repeat(17000) },
    })).rejects.toMatchObject({ status: 400, code: "invalid_message_metadata" });
  });
});
