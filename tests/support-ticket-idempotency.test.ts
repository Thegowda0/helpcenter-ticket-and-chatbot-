import { afterEach, describe, expect, it } from "vitest";
import { applyMigrations } from "../src/db/migrations";
import { migrations } from "../src/db/registry";
import { createSupportTicket } from "../src/support/tickets";
import { SQLiteD1 } from "./sqlite-d1";

describe("customer ticket creation idempotency against SQLite", () => {
  let database: SQLiteD1 | undefined;
  afterEach(() => database?.close());

  it("creates one ticket and returns it for retries with the same key", async () => {
    database = new SQLiteD1();
    const d1 = database as unknown as D1Database;
    await applyMigrations(d1, migrations);
    const at = "2026-12-05T12:00:00.000Z";
    await database.prepare("INSERT INTO support_principals (principal_id,principal_type,status,created_at,updated_at) VALUES ('customer-1','customer','active',?,?)").bind(at, at).run();
    const input = { customerPrincipalId: "customer-1", subject: "Order issue", initialConcern: "Package is late", idempotencyKey: "ticket-create-request-0001", year: 2026, createdAt: at };
    const first = await createSupportTicket(d1, input);
    expect(first.created).toBe(true);
    expect(first.ticketNumber).toBe("HC-2026-000001");
    const retry = await createSupportTicket(d1, input);
    expect(retry.created).toBe(false);
    expect(retry.ticketId).toBe(first.ticketId);
    expect(retry.humanConversationId).toBe(first.humanConversationId);
    await expect(createSupportTicket(d1, { ...input, subject: "Different request" })).rejects.toMatchObject({ status: 409, code: "idempotency_key_conflict" });
    const counts = await database.prepare("SELECT (SELECT COUNT(*) FROM support_tickets) AS tickets, (SELECT COUNT(*) FROM support_outbox WHERE event_type='ticket.created') AS events").first<{tickets:number;events:number}>();
    expect(counts).toEqual({ tickets: 1, events: 1 });
  });
});
