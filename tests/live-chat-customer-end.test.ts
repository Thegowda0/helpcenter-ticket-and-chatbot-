import { describe, expect, it, vi } from "vitest";
import { endCustomerLiveChat } from "../src/support/live-chat-lifecycle";

function makeDb(changes = 1) {
  const statements: Array<{ sql: string; values: unknown[] }> = [];
  const database = {
    prepare(sql: string) {
      const statement = { bind(...values: unknown[]) { statements.push({ sql, values }); return statement; } };
      return statement;
    },
    async batch(items: unknown[]) {
      return items.map((_, index) => ({ success: true, meta: { changes: index === 0 ? changes : 1 } }));
    },
  } as unknown as D1Database;
  return { database, statements };
}

describe("customer live-chat ending", () => {
  it("ends only a chat owned by the customer and writes audit/outbox records", async () => {
    const { database, statements } = makeDb();
    const result = await endCustomerLiveChat(database, { liveChatId: "chat-1", customerPrincipalId: "customer-1" }, new Date("2026-12-05T00:00:00.000Z"));
    expect(result.status).toBe("ended");
    expect(statements).toHaveLength(6);
    expect(statements[0].values).toEqual(["2026-12-05T00:00:00.000Z", "2026-12-05T00:00:00.000Z", "chat-1", "customer-1"]);
    expect(statements[4].sql).toContain("support_audit_events");
    expect(statements[5].sql).toContain("support_outbox");
  });
  it("rejects a chat that is no longer active or is not owned by the customer", async () => {
    const { database } = makeDb(0);
    await expect(endCustomerLiveChat(database, { liveChatId: "chat-1", customerPrincipalId: "customer-1" })).rejects.toMatchObject({ code: "live_chat_not_endable" });
  });
});
