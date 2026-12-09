import { describe, expect, it, vi } from "vitest";
import { getCustomerCurrentLiveChat, getCustomerLiveChatById } from "../src/support/live-chat-customer";

function dbWith(result: unknown) {
  const statement = { bind: vi.fn(() => statement), first: vi.fn(async () => result) };
  return { prepare: vi.fn(() => statement), statement } as unknown as D1Database & { statement: typeof statement };
}

describe("customer live-chat restoration", () => {
  it("returns the latest chat scoped to the authenticated customer", async () => {
    const db = dbWith({ liveChatId: "chat-1", conversationId: "conv-1", status: "accepted", assignedAgentName: "Support" });
    await expect(getCustomerCurrentLiveChat(db, "customer-1")).resolves.toMatchObject({ liveChatId: "chat-1", conversationId: "conv-1", status: "accepted", assignedAgentName: "Support" });
    expect((db as unknown as { statement: { bind: ReturnType<typeof vi.fn> } }).statement.bind).toHaveBeenCalledWith("customer-1");
  });
  it("exposes a safe requeue signal when an agent declines the chat", async () => {
    const declinedAt = "2026-12-05T12:00:00.000Z";
    const db = dbWith({ liveChatId: "chat-1", conversationId: "conv-1", status: "waiting", lastAgentDeclinedAt: declinedAt });
    await expect(getCustomerCurrentLiveChat(db, "customer-1")).resolves.toMatchObject({ status: "waiting", lastAgentDeclinedAt: declinedAt });
  });
  it("preserves the expired status so the customer can start a fresh request", async () => {
    const db = dbWith({ liveChatId: "chat-expired", conversationId: "conv-expired", status: "expired", lastAgentDeclinedAt: null });
    await expect(getCustomerCurrentLiveChat(db, "customer-1")).resolves.toMatchObject({ status: "expired" });
  });
  it("loads a historical chat by ID only for the authenticated customer", async () => {
    const db = dbWith({ liveChatId: "chat-old", conversationId: "conv-old", status: "ended", assignedAgentName: "Support" });
    await expect(getCustomerLiveChatById(db, "customer-1", "chat-old")).resolves.toMatchObject({
      liveChatId: "chat-old", conversationId: "conv-old", status: "ended",
    });
    expect((db as unknown as { statement: { bind: ReturnType<typeof vi.fn> } }).statement.bind)
      .toHaveBeenCalledWith("chat-old", "customer-1");
  });

  it("does not disclose another customer's historical chat", async () => {
    const db = dbWith(null);
    await expect(getCustomerLiveChatById(db, "customer-2", "chat-private"))
      .rejects.toMatchObject({ status: 404, code: "live_chat_not_found" });
    expect((db as unknown as { statement: { bind: ReturnType<typeof vi.fn> } }).statement.bind)
      .toHaveBeenCalledWith("chat-private", "customer-2");
  });

  it("returns null when no chat can be restored", async () => {
    await expect(getCustomerCurrentLiveChat(dbWith(null), "customer-1")).resolves.toBeNull();
  });
  it("rejects malformed database results", async () => {
    await expect(getCustomerCurrentLiveChat(dbWith({ status: "waiting" }), "customer-1")).rejects.toMatchObject({ code: "live_chat_restore_unavailable" });
  });
});
