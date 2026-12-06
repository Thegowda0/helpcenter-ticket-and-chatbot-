import { describe, expect, it } from "vitest";
import { buildLegacyReconciliationPlan } from "./legacy-reconciliation.mjs";

function fixture() {
  return {
    conversations: [{ id: 1 }],
    aiMessages: [{ id: 11, conversation_id: 1, conversation_sequence: 1, created_at: "2026-11-03 10:00:00" }],
    escalations: [{ id: 3, conversation_id: 1, status: "closed" }],
    escalationMessages: [
      { id: 21, ticket_id: 3, conversation_id: 1, ticket_sequence: 0, created_at: "2026-11-03 10:00:02", sender_type: "visitor" },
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

  it("preserves explicit mismatched conversation references and safely resequences legacy zero sequences", () => {
    const baselinePlan = buildLegacyReconciliationPlan(fixture());
    expect(baselinePlan.summary.conversationReferenceMismatches).toBe(0);
    expect(baselinePlan.summary.preservedConversationReferenceMismatches).toBe(0);
    expect(baselinePlan.summary.zeroBasedLegacySequences).toBe(1);
    expect(baselinePlan.summary.resequencedLegacySequences).toBe(1);
    expect(baselinePlan.blockingIssues.some((issue) => issue.code === "invalid_legacy_ticket_sequence" && issue.sourceType === "hck_message")).toBe(false);
    expect(baselinePlan.summary.readyForImport).toBe(true);

    const zeroSequence = baselinePlan.reconciliationNotes.find((note) => note.code === "legacy_zero_based_ticket_sequence_resequenced");
    expect(zeroSequence).toMatchObject({ sourceId: "21", legacySequence: 0, targetSequence: 2 });

    const input = fixture();
    input.conversations.push({ id: 8 });
    input.escalationMessages[0].conversation_id = 8;
    const mismatchPlan = buildLegacyReconciliationPlan(input);
    expect(mismatchPlan.summary.conversationReferenceMismatches).toBe(1);
    expect(mismatchPlan.summary.preservedConversationReferenceMismatches).toBe(1);
    expect(mismatchPlan.summary.readyForImport).toBe(true);
    const mismatch = mismatchPlan.reconciliationNotes.find((note) => note.code === "legacy_conversation_reference_preserved");
    expect(mismatch).toMatchObject({
      sourceId: "21",
      originalConversationId: "8",
      parentConversationId: "1",
      disposition: "preserved_non_parent_reference",
    });
  });

  it("preserves orphan nonzero conversation references without inventing a replacement", () => {
    const input = fixture();
    input.conversations.push({ id: 8 });
    input.escalationMessages[1].conversation_id = 999;
    const plan = buildLegacyReconciliationPlan(input);
    expect(plan.reconciliationNotes.some((note) =>
      note.sourceId === "22" && note.disposition === "preserved_orphan_reference" &&
      note.originalConversationId === "999" && note.parentConversationId === "1"
    )).toBe(true);
    expect(plan.messages.find((row) => row.sourceId === "22").legacyConversationId).toBe("999");
  });

  it("continues to block missing, non-integer, or negative legacy sequences", () => {
    const input = fixture();
    input.escalationMessages[0].ticket_sequence = null;
    const plan = buildLegacyReconciliationPlan(input);
    expect(plan.blockingIssues.some((issue) =>
      issue.code === "invalid_legacy_ticket_sequence" && issue.sourceId === "21"
    )).toBe(true);
    expect(plan.summary.readyForImport).toBe(false);
  });

  it("maps legacy blank HCK sender types from the verified is_admin flag", () => {
    const plan = buildLegacyReconciliationPlan(fixture());
    const note = plan.messages.find((row) => row.sourceId === "22");
    const blank = plan.messages.find((row) => row.sourceId === "32");
    expect(note.senderDisposition).toMatchObject({ visibility: "internal", messageKind: "internal_note" });
    expect(blank.senderDisposition).toMatchObject({ senderType: "customer", visibility: "public", inferredFrom: "is_admin", requiresReview: false });
    expect(plan.summary.senderMappingReviews).toBe(0);
  });

  it("maps blank admin-authored HCK rows to agents and gives system flags precedence", () => {
    const input = fixture();
    input.hckMessages.push(
      { id: 33, ticket_id: 12, created_at: "2026-11-03 10:00:05", sender_type: "", is_admin: 1, is_internal: 0, is_system: 0 },
      { id: 34, ticket_id: 12, created_at: "2026-11-03 10:00:06", sender_type: "", is_admin: 1, is_internal: 0, is_system: 1 },
    );
    const plan = buildLegacyReconciliationPlan(input);
    expect(plan.messages.find((row) => row.sourceId === "33").senderDisposition.senderType).toBe("agent");
    expect(plan.messages.find((row) => row.sourceId === "34").senderDisposition)
      .toMatchObject({ senderType: "system", visibility: "internal", messageKind: "system_event" });
  });

  it("normalizes zero conversation IDs only for system events and preserves the raw value", () => {
    const input = fixture();
    input.escalationMessages.push({
      id: 24, ticket_id: 3, conversation_id: 0, ticket_sequence: 2,
      created_at: "2026-11-03 10:00:06", sender_type: "system",
    });
    const plan = buildLegacyReconciliationPlan(input);
    const event = plan.messages.find((row) => row.sourceId === "24");
    expect(event).toMatchObject({
      legacyConversationId: "0",
      parentConversationId: "1",
      normalizedMissingSystemConversation: true,
      conversationMismatch: false,
    });
  });

  it("allows multiple historical escalations to share an AI origin", () => {
    const input = fixture();
    input.escalations.push(
      { id: 4, conversation_id: 1, status: "closed" },
      { id: 5, conversation_id: 1, status: "active" },
    );
    const plan = buildLegacyReconciliationPlan(input);
    expect(plan.tickets).toHaveLength(3);
    expect(plan.blockingIssues.some((issue) => issue.code === "duplicate_ai_handoff_origin")).toBe(false);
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
