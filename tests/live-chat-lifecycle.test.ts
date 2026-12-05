import { describe, expect, it, vi } from "vitest";
import { endLiveChat } from "../src/support/live-chat-lifecycle";

function fakeDb(changes = 1) {
  const statement = { bind: vi.fn(() => statement) };
  return {
    prepare: vi.fn(() => statement),
    batch: vi.fn(async (items: unknown[]) => items.map((_, index) => ({ success: true, meta: { changes: index === 0 ? changes : 1 } }))),
  } as unknown as D1Database;
}

describe("live-chat lifecycle", () => {
  it("closes the request and conversation with participant, audit and outbox updates in one batch", async () => {
    const db = fakeDb();
    const result = await endLiveChat(db, { liveChatId: "chat-1", actorPrincipalId: "agent-1", canEndAny: false }, new Date("2026-12-05T00:00:00.000Z"));
    expect(result).toEqual({ liveChatId: "chat-1", status: "ended", endedAt: "2026-12-05T00:00:00.000Z" });
    expect(db.batch).toHaveBeenCalledTimes(1);
    expect((db.batch as unknown as ReturnType<typeof vi.fn>).mock.calls[0][0]).toHaveLength(5);
  });

  it("rejects a chat that is no longer active or is assigned to another agent", async () => {
    await expect(endLiveChat(fakeDb(0), { liveChatId: "chat-1", actorPrincipalId: "agent-2", canEndAny: false }))
      .rejects.toMatchObject({ status: 409, code: "live_chat_not_endable" });
  });
});
