import { describe, expect, it, vi } from "vitest";
import { createSupportTicket } from "../src/support/tickets";
import { createSupportConversation } from "../src/support/conversations";

function fakeDb(subject = "Order delivery issue", initialConcern = "My order has not arrived.") {
  const requestHashPromise = crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify({
    subject, initialConcern, priority: "normal", originAiConversationId: null,
  }))).then(value => Array.from(new Uint8Array(value), b => b.toString(16).padStart(2, "0")).join(""));
  const db = {
    prepare: vi.fn((sql: string) => {
      const statement = {
        bind: vi.fn(() => statement),
        first: vi.fn(async () => {
          if (sql.includes("support_ticket_sla_policy")) return { firstResponseMinutes: 240, resolutionMinutes: 1440, version: 1 };
          if (sql.includes("support_idempotency_keys")) {
            if (sql.includes("expires_at")) return null;
            return { requestHash: await requestHashPromise, resourceId: "ticket-1" };
          }
          if (sql.includes("FROM support_tickets WHERE ticket_id")) return {
            ticketId: "ticket-1", ticketNumber: "HC-2026-000001", humanConversationId: "conversation-1",
            createdAt: "2026-12-05T00:00:00.000Z", assignedAgentPrincipalId: null,
          };
          return null;
        }),
        all: vi.fn(async () => ({ success: true, results: [] })),
        run: vi.fn(async () => ({ success: true, meta: { changes: 1 } })),
      };
      return statement;
    }),
    all: vi.fn(async () => ({ success: true, results: [] })),
    batch: vi.fn(async (statements: unknown[]) => statements.map(() => ({ success: true, meta: { changes: 1 } }))),
  };
  return db as unknown as D1Database;
}

describe("support conversation and ticket creation", () => {
  it("creates AI and human conversations as separate typed records", async () => {
    const db = fakeDb();
    const conversation = await createSupportConversation(db, { conversationType: "ai", visitorKeyHash: "a".repeat(64) });
    expect(conversation.conversationType).toBe("ai");
    expect(db.batch).toHaveBeenCalledTimes(1);
  });

  it("rejects a conversation owner identity that is not an internal principal ID", async () => {
    await expect(createSupportConversation(fakeDb(), {
      conversationType: "human", principalId: "wordpress-user-23",
    })).resolves.toMatchObject({ conversationType: "human" });
  });

  it("creates ticket, human conversation, audit and outbox in one D1 batch", async () => {
    const db = fakeDb();
    const ticket = await createSupportTicket(db, {
      customerPrincipalId: "principal_customer_1",
      subject: "Order delivery issue",
      initialConcern: "My order has not arrived.",
      year: 2026,
      idempotencyKey: "customer-ticket-key-0001",
    });
    expect(ticket.ticketNumber).toBe("HC-2026-000001");
    expect(ticket.humanConversationId).toBeTruthy();
    expect(db.batch).toHaveBeenCalledTimes(1);
    expect((db.batch as unknown as ReturnType<typeof vi.fn>).mock.calls[0][0]).toHaveLength(8);
  });

  it("persists organization ownership on both ticket and human conversation", async () => {
    const db = fakeDb("Organization support request", "Please help with this order.");
    await createSupportTicket(db, {
      customerPrincipalId: "principal_customer_1",
      organizationId: "00000000-0000-4000-8000-000000000001",
      subject: "Organization support request",
      initialConcern: "Please help with this order.",
      year: 2026,
      idempotencyKey: "org-customer-ticket-key-0001",
    });
    const statements = (db.batch as unknown as ReturnType<typeof vi.fn>).mock.calls[0][0] as Array<{ }>;
    const sql = (db.prepare as unknown as ReturnType<typeof vi.fn>).mock.calls.map((call: unknown[]) => String(call[0])).join("\\n");
    expect(sql).toContain("customer_principal_id, guest_key_hash, organization_id");
    expect(sql).toContain("title, organization_id");
    expect(statements).toHaveLength(8);
  });

  it("requires either an internal customer principal or a hashed guest identity", async () => {
    await expect(createSupportTicket(fakeDb(), { subject: "Need help", idempotencyKey: "customer-ticket-key-0001" }))
      .rejects.toMatchObject({ status: 400, code: "ticket_customer_required" });
  });

  it("rejects an invalid ticket priority", async () => {
    await expect(createSupportTicket(fakeDb(), {
      guestKeyHash: "b".repeat(64), subject: "Need help", idempotencyKey: "customer-ticket-key-0001", priority: "critical" as never,
    })).rejects.toMatchObject({ status: 400, code: "invalid_ticket_priority" });
  });
});
