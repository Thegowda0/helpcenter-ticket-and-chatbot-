import { describe, expect, it, vi } from "vitest";
import { declineLiveChat } from "../src/support/live-chat-decline";

function fakeDb(changes = 1) {
  const sql: string[] = [];
  const db = {
    prepare: vi.fn((query: string) => {
      sql.push(query);
      const statement = { bind: vi.fn(() => statement) };
      return statement;
    }),
    batch: vi.fn(async (items: unknown[]) => items.map((_, index) => ({ success: true, meta: { changes: index === 0 ? changes : 1 } }))),
  };
  return { db: db as unknown as D1Database, sql };
}

describe("live-chat decline", () => {
  it("releases the assignment and records the decline in one guarded batch", async () => {
    const { db, sql } = fakeDb();
    await expect(declineLiveChat(db, { liveChatId: "chat-1", agentPrincipalId: "agent-1", canDeclineAny: false }, new Date("2026-12-05T00:00:00.000Z"))).resolves.toMatchObject({ liveChatId: "chat-1", declinedByPrincipalId: "agent-1" });
    expect(db.batch).toHaveBeenCalledTimes(1);
    expect((db.batch as unknown as ReturnType<typeof vi.fn>).mock.calls[0][0]).toHaveLength(5);
    expect(sql[1]).toContain("WHERE changes()=1");
    for (const index of [2, 3, 4]) {
      expect(sql[index]).toContain("FROM support_live_chat_declines");
      expect(sql[index]).toContain("declined_at=?");
    }
  });

  it("rejects a chat no longer assigned to this agent", async () => {
    const { db, sql } = fakeDb(0);
    await expect(declineLiveChat(db, { liveChatId: "chat-1", agentPrincipalId: "agent-2", canDeclineAny: false }))
      .rejects.toMatchObject({ status: 409, code: "live_chat_not_declineable" });
    expect(sql[1]).toContain("WHERE changes()=1");
  });
});
