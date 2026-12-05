import { describe, expect, it, vi } from "vitest";
import { routeWaitingLiveChat } from "../src/support/live-chat-routing";

describe("live-chat assignment capacity", () => {
  it("guards the atomic assignment against capacity changes after candidate selection", async () => {
    const sql: string[] = [];
    const db = {
      prepare: vi.fn((query: string) => {
        sql.push(query);
        return {
          bind: (..._values: unknown[]) => ({
            all: async () => ({ success: true, results: [{ principalId: "agent-1" }] }),
            first: async () => query.includes("support_agent_presence")
              ? { principalId: "agent-1", isAvailable: 1, lastSeenAt: "2026-12-05T00:00:00.000Z", cooldownUntil: null, forceLoggedOut: 0, dailyAvailableFrom: null, dailyAvailableUntil: null, timezone: "UTC", updatedAt: "2026-12-05T00:00:00.000Z" }
              : { status: "waiting", assignedAgentPrincipalId: null },
          }),
        };
      }),
      batch: vi.fn(async () => [
        { success: true, meta: { changes: 0 } },
        { success: true, meta: { changes: 0 } },
        { success: true, meta: { changes: 0 } },
        { success: true, meta: { changes: 0 } },
      ]),
    } as unknown as D1Database;
    const result = await routeWaitingLiveChat(db, "chat-1", new Date("2026-12-05T00:00:00.000Z"));
    expect(result).toEqual({ status: "waiting", assignedAgentPrincipalId: null });
    expect(sql.some(query => query.includes("HAVING COUNT(r.live_chat_id) < 3"))).toBe(true);
    expect(sql.some(query => query.includes("active.assigned_agent_principal_id=? AND active.status='accepted') < 3"))).toBe(true);
  });
});
