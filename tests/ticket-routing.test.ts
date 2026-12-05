import { describe, expect, it, vi } from "vitest";
import { routeWaitingSupportTicket } from "../src/support/ticket-routing";

describe("automatic ticket routing", () => {
  it("leaves the ticket unassigned when there are no effectively available agents", async () => {
    const db = {
      prepare: vi.fn((sql: string) => {
        const statement = {
          bind: vi.fn(() => statement),
          first: vi.fn(async () => sql.includes("FROM support_tickets")
            ? { assignedAgentPrincipalId: null, status: "queued" } : null),
          all: vi.fn(async () => ({ success: true, results: [] })),
        };
        return statement;
      }),
      batch: vi.fn(),
    } as unknown as D1Database;
    const result = await routeWaitingSupportTicket(db, "ticket-1", new Date("2026-12-05T12:00:00.000Z"));
    expect(result).toEqual({ status: "unassigned", assignedAgentPrincipalId: null, assignment: null });
    expect(db.batch).not.toHaveBeenCalled();
  });

  it("does not change a ticket already assigned manually", async () => {
    const db = {
      prepare: vi.fn(() => {
        const statement = { bind: vi.fn(() => statement), first: vi.fn(async () => ({ assignedAgentPrincipalId: "agent-manual", status: "queued" })) };
        return statement;
      }),
      batch: vi.fn(),
    } as unknown as D1Database;
    const result = await routeWaitingSupportTicket(db, "ticket-1");
    expect(result).toMatchObject({ status: "assigned", assignedAgentPrincipalId: "agent-manual", assignment: null });
    expect(db.batch).not.toHaveBeenCalled();
  });
});
