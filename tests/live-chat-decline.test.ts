import { describe, expect, it, vi } from "vitest";
import { declineLiveChat } from "../src/support/live-chat-decline";

function fakeDb(changes = 1) {
  const statement = { bind: vi.fn(() => statement) };
  return { prepare: vi.fn(() => statement), batch: vi.fn(async (items: unknown[]) => items.map((_, index) => ({ success: true, meta: { changes: index === 0 ? changes : 1 } }))) } as unknown as D1Database;
}

describe("live-chat decline", () => {
  it("releases the assignment and records the decline in one batch", async () => {
    const db = fakeDb();
    await expect(declineLiveChat(db, { liveChatId: "chat-1", agentPrincipalId: "agent-1", canDeclineAny: false }, new Date("2026-12-05T00:00:00.000Z"))).resolves.toMatchObject({ liveChatId: "chat-1", declinedByPrincipalId: "agent-1" });
    expect(db.batch).toHaveBeenCalledTimes(1);
    expect((db.batch as unknown as ReturnType<typeof vi.fn>).mock.calls[0][0]).toHaveLength(5);
  });
  it("rejects a chat no longer assigned to this agent", async () => {
    await expect(declineLiveChat(fakeDb(0), { liveChatId: "chat-1", agentPrincipalId: "agent-2", canDeclineAny: false })).rejects.toMatchObject({ status: 409, code: "live_chat_not_declineable" });
  });
});