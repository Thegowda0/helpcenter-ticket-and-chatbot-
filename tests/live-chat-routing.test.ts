import { describe, expect, it, vi } from "vitest";
import { routeWaitingLiveChat } from "../src/support/live-chat-routing";

describe("live-chat rerouting after decline", () => {
  it("excludes agents who declined or were declined by a supervisor for this chat", async () => {
    const sql: string[] = [];
    const db = {
      prepare: vi.fn((query: string) => {
        sql.push(query);
        const statement = {
          bind: vi.fn(() => statement),
          all: vi.fn(async () => ({ success: true, results: [] })),
          first: vi.fn(async () => null),
          run: vi.fn(async () => ({ success: true, meta: { changes: 0 } })),
        };
        return statement;
      }),
      batch: vi.fn(async () => []),
    } as unknown as D1Database;

    const result = await routeWaitingLiveChat(db, "chat-after-supervisor-decline", new Date("2026-12-05T12:00:00.000Z"));

    expect(result).toEqual({ status: "waiting", assignedAgentPrincipalId: null });
    expect(sql[0]).toContain("NOT EXISTS (SELECT 1 FROM support_live_chat_declines");
    expect(sql[0]).toContain("d.live_chat_id = ? AND d.agent_principal_id = p.principal_id");
    expect((db.prepare as unknown as ReturnType<typeof vi.fn>).mock.results[0].value.bind).toHaveBeenCalledWith("chat-after-supervisor-decline");
  });

  it("does not create an assignment when every eligible agent is on the decline list", async () => {
    const sql: string[] = [];
    const db = {
      prepare: vi.fn((query: string) => {
        sql.push(query);
        return {
          bind: vi.fn(() => ({
            all: vi.fn(async () => ({ success: true, results: [] })),
            first: vi.fn(async () => null),
          })),
        };
      }),
      batch: vi.fn(),
    } as unknown as D1Database;

    const result = await routeWaitingLiveChat(db, "chat-1", new Date("2026-12-05T12:00:00.000Z"));
    expect(result.status).toBe("waiting");
    expect(db.batch).not.toHaveBeenCalled();
  });
});
