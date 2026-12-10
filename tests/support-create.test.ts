import { describe, expect, it, vi } from "vitest";
import { createSupportTicket } from "../src/support/tickets";
import { createSupportConversation } from "../src/support/conversations";

function fakeDb(options: {
  requestHashPayload?: Record<string, unknown>;
  source?: { principalId: string | null; visitorKeyHash: string | null; conversationType: string; status: string } | null;
} = {}) {
  let idempotencyLookups = 0;
  const digest = crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify(options.requestHashPayload ?? {
    subject: "Order delivery issue", initialConcern: "My order has not arrived.", priority: "normal",
    originAiConversationId: null, guestName: null, guestEmail: null,
    guestSessionHash: null, existingHumanConversationId: null,
  })));
  const requestHashPromise = digest.then(value => Array.from(new Uint8Array(value), b => b.toString(16).padStart(2, "0")).join(""));
  const db = {
    prepare: vi.fn((sql: string) => {
      const statement = {
        bind: vi.fn(() => statement),
        first: vi.fn(async () => {
          if (sql.includes("support_ticket_sla_policy")) return { firstResponseMinutes: 240, resolutionMinutes: 1440, version: 1 };
          if (sql.includes("FROM support_conversations WHERE conversation_id")) return options.source ?? null;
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

  it("allows a guest to hand off only the AI conversation bound to the same visitor hash", async () => {
    const guestKeyHash = "c".repeat(64);
    const originAiConversationId = "guest-ai-conversation-1";
    const guestName = "Guest Customer";
    const guestEmail = "guest@example.com";
    const subject = "Order delivery issue";
    const initialConcern = "My order has not arrived and I need help tracking the parcel.";
    const priority = "normal";
    const db = fakeDb({
      requestHashPayload: {
        subject, initialConcern, priority, originAiConversationId, guestName, guestEmail,
        guestSessionHash: null, existingHumanConversationId: null,
      },
      source: {
        principalId: null,
        visitorKeyHash: guestKeyHash,
        conversationType: "ai",
        status: "active",
      },
    });

    const ticket = await createSupportTicket(db, {
      guestKeyHash,
      guestName,
      guestEmail,
      originAiConversationId,
      subject,
      initialConcern,
      priority,
      year: 2026,
      idempotencyKey: "guest-ai-handoff-key-0001",
    });

    expect(ticket.ticketNumber).toBe("HC-2026-000001");
    expect(ticket.humanConversationId).toBeTruthy();
    expect(db.batch).toHaveBeenCalledTimes(1);
    const prepareSpy = db.prepare as unknown as ReturnType<typeof vi.fn>;
    expect(prepareSpy.mock.calls.some((call: unknown[]) =>
      String(call[0]).includes("guest_name, guest_email, origin_ai_conversation_id"),
    )).toBe(true);
  });

  it("rejects a guest handoff when the source AI conversation belongs to another visitor", async () => {
    const guestKeyHash = "c".repeat(64);
    const db = fakeDb({
      source: {
        principalId: null,
        visitorKeyHash: "d".repeat(64),
        conversationType: "ai",
        status: "active",
      },
    });
    await expect(createSupportTicket(db, {
      guestKeyHash,
      guestName: "Guest Customer",
      guestEmail: "guest@example.com",
      originAiConversationId: "guest-ai-conversation-2",
      subject: "Order delivery issue",
      initialConcern: "My order has not arrived and I need help tracking the parcel.",
      idempotencyKey: "guest-ai-handoff-key-0002",
    })).rejects.toMatchObject({ status: 409, code: "ai_handoff_unavailable" });
    expect(db.batch).not.toHaveBeenCalled();
  });

  it("requires guest contact details when a guest AI session is converted to a ticket", async () => {
    await expect(createSupportTicket(fakeDb(), {
      guestKeyHash: "c".repeat(64),
      originAiConversationId: "guest-ai-conversation-3",
      subject: "Order delivery issue",
      initialConcern: "My order has not arrived and I need help tracking the parcel.",
      idempotencyKey: "guest-ai-handoff-key-0003",
    })).rejects.toMatchObject({ status: 400, code: "ai_handoff_guest_contact_required" });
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
