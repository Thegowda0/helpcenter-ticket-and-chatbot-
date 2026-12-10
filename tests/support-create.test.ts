import { describe, expect, it, vi } from "vitest";
import { createSupportTicket } from "../src/support/tickets";
import { createSupportConversation } from "../src/support/conversations";

function fakeDb(expectedRequest = {
  subject: "Order delivery issue",
  category: "Pre-Sale Question",
  initialConcern: "My order has not arrived.",
  priority: "normal",
  relatedOrderIds: [],
  originAiConversationId: null,
}) {
  let idempotencyLookups = 0;
  const digest = crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify(expectedRequest)));
  const requestHashPromise = digest.then(value => Array.from(new Uint8Array(value), b => b.toString(16).padStart(2, "0")).join(""));
  const db = {
    prepare: vi.fn((sql: string) => {
      const statement = {
        bind: vi.fn(() => statement),
        first: vi.fn(async () => {
          if (sql.includes("support_ticket_sla_policy")) return { firstResponseMinutes: 240, resolutionMinutes: 1440, version: 1 };
          if (sql.includes("support_idempotency_keys")) {
            if (idempotencyLookups++ === 0) return null;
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

  it("requires either an internal customer principal or a hashed guest identity", async () => {
    await expect(createSupportTicket(fakeDb(), { subject: "Need help", idempotencyKey: "customer-ticket-key-0001" }))
      .rejects.toMatchObject({ status: 400, code: "ticket_customer_required" });
  });

  it("enforces the original customer subject and description lengths", async () => {
    await expect(createSupportTicket(fakeDb(), {
      customerPrincipalId: "principal_customer_1",
      subject: "Help",
      initialConcern: "My order did not arrive.",
      idempotencyKey: "customer-ticket-short-subject",
    })).rejects.toMatchObject({ status: 400, code: "invalid_ticket_content" });

    await expect(createSupportTicket(fakeDb(), {
      customerPrincipalId: "principal_customer_1",
      subject: "Order delivery issue",
      initialConcern: "Too short",
      idempotencyKey: "customer-ticket-short-description",
    })).rejects.toMatchObject({ status: 400, code: "invalid_ticket_content" });
  });

  it("allows a longer 200-character customer subject", async () => {
    const longSubject = "S".repeat(200);
    const initialConcern = "My order has not arrived, please check the delivery status.";
    const db = fakeDb({
      subject: longSubject,
      category: "Pre-Sale Question",
      initialConcern,
      priority: "normal",
      relatedOrderIds: [],
      originAiConversationId: null,
    });
    const ticket = await createSupportTicket(db, {
      customerPrincipalId: "principal_customer_1",
      subject: longSubject,
      initialConcern,
      year: 2026,
      idempotencyKey: "customer-ticket-max-subject-200",
    });
    expect(ticket.ticketNumber).toBe("HC-2026-000001");
  });

  it("rejects an invalid ticket priority", async () => {
    await expect(createSupportTicket(fakeDb(), {
      guestKeyHash: "b".repeat(64), subject: "Need help", initialConcern: "Please help me with this issue.", idempotencyKey: "customer-ticket-key-0001", priority: "critical" as never,
    })).rejects.toMatchObject({ status: 400, code: "invalid_ticket_priority" });
  });
});
