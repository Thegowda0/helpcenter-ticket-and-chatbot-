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
    batch: vi.fn(async (items: unknown[]) => items.map((_, index) => ({ success: true, meta: { changes: index === 1 ? changes : 1 } }))),
  };
  return { db: db as unknown as D1Database, sql };
}

describe("live-chat decline", () => {
  it("records the assigned agent as declined while retaining the supervisor as audit actor", async () => {
    const { db, sql } = fakeDb();
    await expect(declineLiveChat(db, { liveChatId: "chat-1", agentPrincipalId: "supervisor-1", canDeclineAny: true }, new Date("2026-12-05T00:00:00.000Z"))).resolves.toMatchObject({ liveChatId: "chat-1", declinedByPrincipalId: "supervisor-1" });
    expect(db.batch).toHaveBeenCalledTimes(1);
    expect((db.batch as unknown as ReturnType<typeof vi.fn>).mock.calls[0][0]).toHaveLength(6);
    expect(sql[0]).toContain("SELECT live_chat_id, assigned_agent_principal_id");
    expect(sql[0]).toContain("(assigned_agent_principal_id=? OR ?=1)");
    expect(sql[1]).toContain("AND changes()=1");
    expect(sql[2]).toContain("principal_id=(SELECT d.agent_principal_id");
    expect(sql[2]).toContain("participant_role='agent'");
  });

  it("rejects a chat that is no longer accepted or is not assigned to this agent", async () => {
    const { db, sql } = fakeDb(0);
    await expect(declineLiveChat(db, { liveChatId: "chat-1", agentPrincipalId: "agent-2", canDeclineAny: false }))
      .rejects.toMatchObject({ status: 409, code: "live_chat_not_declineable" });
    expect(sql[1]).toContain("AND changes()=1");
  });
});
