import { describe, expect, it, vi } from "vitest";
import { expireStaleWaitingLiveChats, getLiveChatQueueTimeoutSeconds } from "../src/support/live-chat-queue-timeout";

describe("live-chat queue timeout", () => {
  it("uses a bounded configurable wait limit", () => {
    expect(getLiveChatQueueTimeoutSeconds()).toBe(900);
    expect(getLiveChatQueueTimeoutSeconds("300")).toBe(300);
    expect(getLiveChatQueueTimeoutSeconds("1")).toBe(60);
    expect(getLiveChatQueueTimeoutSeconds("999999")).toBe(86400);
    expect(getLiveChatQueueTimeoutSeconds("invalid")).toBe(900);
  });

  it("expires only still-waiting requests and records closure, audit and notification", async () => {
    const sql: string[] = [];
    const db = {
      prepare(query: string) {
        sql.push(query);
        const statement = {
          bind: vi.fn(() => statement),
          all: vi.fn(async () => ({ success: true, results: [{ liveChatId: "chat-old", conversationId: "conv-old", customerPrincipalId: "cust-1" }] })),
          run: vi.fn(async () => ({ success: true, meta: { changes: 1 } })),
        };
        return statement;
      },
      batch: vi.fn(async () => Array.from({ length: 4 }, () => ({ success: true, meta: { changes: 1 } }))),
    } as unknown as D1Database;
    const result = await expireStaleWaitingLiveChats(db, 900, new Date("2026-12-05T12:15:00.000Z"));
    expect(result).toEqual({ scanned: 1, expired: 1 });
    expect(sql[0]).toContain("status='waiting'");
    expect(sql[1]).toContain("status='waiting'");
    expect(db.batch).toHaveBeenCalledTimes(1);
    const batch = (db.batch as unknown as ReturnType<typeof vi.fn>).mock.calls[0][0] as Array<{});
    expect(batch).toHaveLength(4);
  });

  it("does not close a request that changed status before the timeout transition", async () => {
    const db = {
      prepare() {
        const statement = { bind: () => statement, all: async () => ({ success: true, results: [{ liveChatId: "chat", conversationId: "conv", customerPrincipalId: "cust" }] }), run: async () => ({ success: true, meta: { changes: 0 } }) };
        return statement;
      },
      batch: vi.fn(),
    } as unknown as D1Database;
    await expect(expireStaleWaitingLiveChats(db, 900, new Date("2026-12-05T12:15:00.000Z"))).resolves.toEqual({ scanned: 1, expired: 0 });
    expect(db.batch).not.toHaveBeenCalled();
  });
});
