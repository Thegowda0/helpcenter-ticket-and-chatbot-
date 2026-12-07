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


import { acceptLiveChat } from "../src/support/live-chat-accept";

function acceptDb(options: { accepted?: boolean; capacity?: number } = {}) {
  const statements: string[] = [];
  const db = {
    prepare: vi.fn((sql: string) => {
      statements.push(sql);
      const statement = {
        bind: vi.fn(() => statement),
        first: vi.fn(async () => sql.includes("SELECT principal_id AS principalId")
          ? { principalId: "agent-1", isAvailable: 1, lastSeenAt: "2026-12-05T00:00:00.000Z",
              cooldownUntil: null, forceLoggedOut: 0, dailyAvailableFrom: null,
              dailyAvailableUntil: null, timezone: "UTC", updatedAt: "2026-12-05T00:00:00.000Z" }
          : sql.includes("SELECT live_chat_id AS liveChatId")
            ? (options.accepted ? { liveChatId: "chat-1", conversationId: "conv-1", status: "accepted", acceptedAt: "2026-12-05T00:00:00.000Z" } : null)
            : sql.includes("SELECT 1 AS eligible") ? { eligible: 1 }
            : sql.includes("SELECT COUNT(*) AS activeChats") ? { activeChats: options.capacity ?? 0 } : null),
      };
      return statement;
    }),
    batch: vi.fn(async (items: unknown[]) => items.map((_, index) => ({ success: true, meta: { changes: index === 0 ? (options.accepted ? 1 : 0) : 1 } }))),
  };
  return { db: db as unknown as D1Database, statements };
}

describe("live-chat acceptance concurrency guard", () => {
  it("claims only a waiting, unassigned chat and enforces the three-chat capacity in the atomic update", async () => {
    const { db, statements } = acceptDb({ accepted: true });
    const result = await acceptLiveChat(db, { liveChatId: "chat-1", agentPrincipalId: "agent-1" }, new Date("2026-12-05T00:00:00.000Z"));
    expect(result).toMatchObject({ liveChatId: "chat-1", conversationId: "conv-1", status: "accepted" });
    const assignmentSql = statements.find(sql => sql.includes("UPDATE support_live_chat_requests")) ?? "";
    expect(assignmentSql).toContain("status='waiting'");
    expect(assignmentSql).toContain("assigned_agent_principal_id IS NULL");
    expect(assignmentSql).toContain("COUNT(*)");
    expect(assignmentSql).toContain("< 3");
    expect(assignmentSql).toContain("support_agent_presence");
    expect(assignmentSql).toContain("cooldown_until");
    expect(assignmentSql).toContain("daily_available_from");
    expect((db.batch as unknown as ReturnType<typeof vi.fn>).mock.calls[0][0]).toHaveLength(5);
  });

  it("rejects a losing concurrent claimant", async () => {
    const { db, statements } = acceptDb({ accepted: false, capacity: 1 });
    await expect(acceptLiveChat(db, { liveChatId: "chat-1", agentPrincipalId: "agent-2" }, new Date("2026-12-05T00:00:00.000Z")))
      .rejects.toMatchObject({ status: 409, code: "live_chat_already_claimed" });
    expect(statements.find(sql => sql.includes("UPDATE support_live_chat_requests"))).toContain("status='waiting'");
  });

  it("reports capacity exhaustion distinctly", async () => {
    const { db } = acceptDb({ accepted: false, capacity: 3 });
    await expect(acceptLiveChat(db, { liveChatId: "chat-1", agentPrincipalId: "agent-3" }, new Date("2026-12-05T00:00:00.000Z")))
      .rejects.toMatchObject({ status: 409, code: "agent_live_chat_capacity_reached" });
  });
});
