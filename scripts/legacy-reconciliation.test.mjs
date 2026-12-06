import { describe, expect, it } from "vitest";
import { buildLegacyReconciliationPlan } from "./legacy-reconciliation.mjs";

function fixture() {
  return {
    conversations: [{ id: 1 }],
    aiMessages: [{ id: 11, conversation_id: 1, conversation_sequence: 1, created_at: "2026-11-03 10:00:00" }],
    escalations: [{ id: 3, conversation_id: 1, status: "closed" }],
    escalationMessages: [
      { id: 21, ticket_id: 3, conversation_id: 0, ticket_sequence: 0, created_at: "2026-11-03 10:00:02", sender_type: "visitor" },
      { id: 22, ticket_id: 3, conversation_id: 1, ticket_sequence: 1, created_at: "2026-11-03 10:00:03", sender_type: "internal_note" },
    ],
    hckTickets: [{ id: 12, hc_ticket_id: 3, status: "closed" }],
    hckMessages: [
      { id: 31, ticket_id: 12, created_at: "2026-11-03 10:00:01", sender_type: "agent", is_admin: 1, is_internal: 0, is_system: 0 },
      { id: 32, ticket_id: 12, created_at: "2026-11-03 10:00:04", sender_type: "", is_admin: 0, is_internal: 0, is_system: 0 },
    ],
    links: [{ hc_ticket_id: 3, hck_ticket_id: 12, conversation_id: 1 }],
  };
}

describe("legacy reconciliation planner", () => {
  it("merges linked HC/HCK records into one canonical ticket", () => {
    const plan = buildLegacyReconciliationPlan(fixture());
    expect(plan.summary.canonicalTickets).toBe(1);
    expect(plan.linkedTicketPairs).toHaveLength(1);
    expect(plan.tickets[0].sourceRecords).toHaveLength(2);
    expect(plan.summary.humanConversations).toBe(1);
  });

  it("orders linked transcript rows by timestamp and assigns positive target sequences", () => {
    const plan = buildLegacyReconciliationPlan(fixture());
    const messages = plan.messages.filter((row) => row.targetTicketKey === "ticket:hc:3");
    expect(messages.map((row) => row.sourceId)).toEqual(["31", "21", "22", "32"]);
    expect(messages.map((row) => row.conversationSequence)).toEqual([1, 2, 3, 4]);
    expect(messages.map((row) => row.ticketSequence)).toEqual([1, 2, 3, 4]);
    expect(messages.find((row) => row.sourceId === "21").legacySequence).toBe(0);
  });

  it("flags mismatched legacy conversation references and zero-based sequences", () => {
    const plan = buildLegacyReconciliationPlan(fixture());
    expect(plan.summary.conversationReferenceMismatches).toBe(1);
    expect(plan.summary.zeroBasedLegacySequences).toBe(1);
    expect(plan.summary.readyForImport).toBe(false);
  });

  it("keeps internal notes internal and flags blank HCK sender types", () => {
    const plan = buildLegacyReconciliationPlan(fixture());
    const note = plan.messages.find((row) => row.sourceId === "22");
    const blank = plan.messages.find((row) => row.sourceId === "32");
    expect(note.senderDisposition).toMatchObject({ visibility: "internal", messageKind: "internal_note" });
    expect(blank.senderDisposition).toMatchObject({ requiresReview: true, reason: "blank_sender_type" });
    expect(plan.summary.senderMappingReviews).toBe(1);
  });

  it("blocks possible mirrored HCK copies of escalation messages without silently deduplicating", () => {
    const input = fixture();
    input.hckMessages[0].source_message_id = "21";
    const plan = buildLegacyReconciliationPlan(input);
    expect(plan.blockingIssues.some((issue) => issue.code === "possible_mirrored_message" && issue.sourceId === "31")).toBe(true);
    expect(plan.messages.filter((row) => row.sourceId === "21" || row.sourceId === "31")).toHaveLength(2);
  });

  it("keeps escalation system messages internal", () => {
    const input = fixture();
    input.escalationMessages.push({
      id: 23, ticket_id: 3, conversation_id: 1, ticket_sequence: 2,
      created_at: "2026-11-03 10:00:05", sender_type: "system",
    });
    const plan = buildLegacyReconciliationPlan(input);
    expect(plan.messages.find((row) => row.sourceId === "23").senderDisposition)
      .toMatchObject({ senderType: "system", visibility: "internal", messageKind: "system_event" });
  });

  it("rejects duplicate or inconsistent HC/HCK links", () => {
    const input = fixture();
    input.links.push({ hc_ticket_id: 3, hck_ticket_id: 12, conversation_id: 1 });
    expect(() => buildLegacyReconciliationPlan(input)).toThrow(/more than one HC\/HCK link/);
  });

  it("rejects orphaned messages rather than dropping them", () => {
    const input = fixture();
    input.hckMessages.push({ id: 99, ticket_id: 404, created_at: "2026-11-03 10:00:05", sender_type: "visitor" });
    expect(() => buildLegacyReconciliationPlan(input)).toThrow(/references missing ticket/);
  });
});
