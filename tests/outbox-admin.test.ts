import { describe, expect, it, vi } from "vitest";
import { getOutboxOperationsSummary, replayDeadOutboxEvent } from "../src/support/outbox-admin";

function fakeDatabase() {
  const calls: Array<{ sql: string; values: unknown[] }> = [];
  const database = {
    prepare(sql: string) {
      return {
        bind(...values: unknown[]) {
          return {
            async first() {
              calls.push({ sql, values });
              if (sql.includes("FROM support_outbox WHERE event_id")) return { status: "dead" };
              if (sql.includes("MIN(created_at)")) return { oldestPendingAt: "2026-12-05T10:00:00.000Z" };
              if (sql.includes("FROM support_outbox_deliveries")) return { pending: 2, delivered: 7, dead: 1, attempts: 13 };
              return { pending: 3, processing: 1, delivered: 7, dead: 1, total: 12 };
            },
            async all() {
              calls.push({ sql, values });
              return { success: true, results: [{ eventId: "evt-1", eventType: "message.created", deadRecipients: 1, pendingRecipients: 0 }] };
            },
            async run() {
              calls.push({ sql, values });
              return { success: true, meta: { changes: sql.includes("UPDATE support_outbox\n") ? 1 : 1 } };
            },
          };
        },
      };
    },
    async batch(items: Array<{ run(): Promise<unknown> }>) {
      return Promise.all(items.map((item) => item.run()));
    },
  };
  return { database: database as unknown as D1Database, calls };
}

describe("admin outbox operations", () => {
  it("returns aggregate event and recipient metrics plus recent dead letters", async () => {
    const { database } = fakeDatabase();
    const result = await getOutboxOperationsSummary(database);
    expect(result.events).toMatchObject({ pending: 3, processing: 1, dead: 1 });
    expect(result.recipients).toMatchObject({ pending: 2, delivered: 7, dead: 1 });
    expect(result.oldestPendingAt).toBe("2026-12-05T10:00:00.000Z");
    expect(result.deadLetters).toHaveLength(1);
  });

  it("resets only dead recipient deliveries and the dead parent event for replay", async () => {
    const { database, calls } = fakeDatabase();
    const result = await replayDeadOutboxEvent(database, {
      eventId: "evt-1",
      actorPrincipalId: "admin-1",
      now: new Date("2026-12-05T12:00:00.000Z"),
    });
    expect(result).toMatchObject({ eventId: "evt-1", status: "pending" });
    expect(calls.some((call) => call.sql.includes("UPDATE support_outbox_deliveries") && call.sql.includes("status = 'dead'"))).toBe(true);
    expect(calls.some((call) => call.sql.includes("UPDATE support_outbox") && call.sql.includes("status = 'dead'"))).toBe(true);
    expect(calls.some((call) => call.sql.includes("outbox.dead_letter_replayed"))).toBe(true);
  });
});
