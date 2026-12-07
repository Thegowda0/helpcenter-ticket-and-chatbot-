import { describe, expect, it } from "vitest";
import { assignSupportTicket, listSupportMessages, markSupportConversationRead } from "../src/support/operations";

describe("support operations input and pagination contracts", () => {
  it("rejects invalid assignment references before database access", async () => {
    await expect(assignSupportTicket({} as D1Database, {
      ticketId: "bad id", agentPrincipalId: "agent_1", actorPrincipalId: "admin_1", assignmentType: "manual",
    })).rejects.toMatchObject({ status: 400, code: "invalid_assignment_reference" });
  });

  it("rejects an unsupported assignment type", async () => {
    await expect(assignSupportTicket({} as D1Database, {
      ticketId: "ticket_1", agentPrincipalId: "agent_1", actorPrincipalId: "admin_1",
      assignmentType: "random" as never,
    })).rejects.toMatchObject({ status: 400, code: "invalid_assignment_type" });
  });

  it("bounds history page size and cursor", async () => {
    await expect(listSupportMessages({} as D1Database, {
      conversationId: "conversation_1", limit: 101,
    })).rejects.toMatchObject({ status: 400, code: "invalid_message_cursor" });
    await expect(listSupportMessages({} as D1Database, {
      conversationId: "conversation_1", afterSequence: -1,
    })).rejects.toMatchObject({ status: 400, code: "invalid_message_cursor" });
  });

  it("rejects invalid before-sequence cursors and mixed pagination directions", async () => {
    await expect(listSupportMessages({} as D1Database, {
      conversationId: "conversation_1", beforeSequence: 0,
    })).rejects.toMatchObject({ status: 400, code: "invalid_message_cursor" });
    await expect(listSupportMessages({} as D1Database, {
      conversationId: "conversation_1", afterSequence: 5, beforeSequence: 10,
    })).rejects.toMatchObject({ status: 400, code: "invalid_message_cursor" });
  });

  it("rejects invalid read cursors before database access", async () => {
    await expect(markSupportConversationRead({} as D1Database, "conversation_1", "principal_1", -1))
      .rejects.toMatchObject({ status: 400, code: "invalid_read_cursor" });
  });
});
