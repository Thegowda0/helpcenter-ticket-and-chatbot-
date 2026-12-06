import { readFileSync, writeFileSync, renameSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const INPUT_ARRAYS = [
  "conversations", "aiMessages", "escalations", "escalationMessages",
  "hckTickets", "hckMessages", "links",
];

function assertArray(value, name) {
  if (!Array.isArray(value)) throw new Error(name + " must be an array.");
  return value;
}
function id(value, label) {
  const result = String(value ?? "").trim();
  if (!result || result === "0" || result === "null" || result === "undefined") {
    throw new Error(label + " must be a nonzero source identifier.");
  }
  return result;
}
function uniqueIndex(rows, key, label) {
  const index = new Map();
  for (const row of rows) {
    const value = id(row[key], label + "." + key);
    if (index.has(value)) throw new Error("Duplicate " + label + " ID " + value + ".");
    index.set(value, row);
  }
  return index;
}
function timestamp(value, label) {
  const raw = String(value ?? "").trim();
  const parsed = Date.parse(raw);
  if (!raw || !Number.isFinite(parsed)) throw new Error(label + " has an invalid created_at timestamp.");
  return { raw, parsed };
}
function stableSortMessages(rows) {
  return [...rows].sort((a, b) =>
    a.createdAt.parsed - b.createdAt.parsed ||
    a.sourceType.localeCompare(b.sourceType) ||
    a.sourceId.localeCompare(b.sourceId, undefined, { numeric: true }));
}
function hckSenderDisposition(row) {
  const sender = String(row.sender_type ?? "").trim().toLowerCase();
  const internal = Number(row.is_internal ?? 0) === 1;
  const system = Number(row.is_system ?? 0) === 1;
  const isAdmin = Number(row.is_admin ?? 0) === 1;

  // System visibility is authoritative even when legacy flags also mark the
  // row as admin-authored.
  if (system || sender === "system") {
    return { senderType: "system", visibility: "internal", messageKind: "system_event", requiresReview: false };
  }
  if (internal || sender === "internal_note") {
    const knownSender = sender === "internal_note" ? "agent"
      : (["agent","customer","visitor"].includes(sender) ? sender : (!sender && isAdmin ? "agent" : null));
    return {
      senderType: knownSender,
      visibility: "internal",
      messageKind: "internal_note",
      requiresReview: knownSender === null,
      ...(knownSender === null ? { reason: sender ? "unsupported_internal_sender_type:" + sender : "ambiguous_blank_internal_sender" } : {}),
    };
  }
  const allowed = new Set(["agent", "customer", "visitor", "ai"]);
  if (!sender) {
    // hck_ajax_send_reply() persists agent/customer explicitly in sender_type;
    // older rows omit it but preserve the same role in is_admin.
    return {
      senderType: isAdmin ? "agent" : "customer",
      visibility: "public",
      messageKind: "message",
      requiresReview: false,
      inferredFrom: "is_admin",
    };
  }
  if (!allowed.has(sender)) {
    return { senderType: null, visibility: null, messageKind: null, requiresReview: true, reason: "unsupported_sender_type:" + sender };
  }
  return {
    senderType: sender === "ai" ? "assistant" : sender,
    visibility: "public",
    messageKind: "message",
    requiresReview: false,
  };
}

/**
 * Build a deterministic, content-free reconciliation plan from a metadata-only
 * source extract. No database is opened and no target/source writes occur.
 *
 * Input arrays contain source IDs and relationship/ordering metadata only;
 * message bodies, email addresses, tokens and attachment paths are not needed.
 */
export function buildLegacyReconciliationPlan(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new Error("Input must be a JSON object.");
  for (const key of INPUT_ARRAYS) assertArray(input[key], key);

  const conversations = uniqueIndex(input.conversations, "id", "conversation");
  const escalations = uniqueIndex(input.escalations, "id", "escalation");
  const hckTickets = uniqueIndex(input.hckTickets, "id", "HCK ticket");
  const aiMessages = uniqueIndex(input.aiMessages, "id", "AI message");
  const escalationMessages = uniqueIndex(input.escalationMessages, "id", "escalation message");
  const hckMessages = uniqueIndex(input.hckMessages, "id", "HCK message");

  const escalationToHck = new Map();
  const hckToEscalation = new Map();
  const linkRows = [];
  for (const link of input.links) {
    const hcId = id(link.hc_ticket_id, "link.hc_ticket_id");
    const hckId = id(link.hck_ticket_id, "link.hck_ticket_id");
    const conversationId = id(link.conversation_id, "link.conversation_id");
    if (!escalations.has(hcId)) throw new Error("Link references missing escalation " + hcId + ".");
    if (!hckTickets.has(hckId)) throw new Error("Link references missing HCK ticket " + hckId + ".");
    if (!conversations.has(conversationId)) throw new Error("Link references missing conversation " + conversationId + ".");
    if (escalationToHck.has(hcId) || hckToEscalation.has(hckId)) throw new Error("A legacy ticket participates in more than one HC/HCK link.");
    const escalation = escalations.get(hcId);
    const hck = hckTickets.get(hckId);
    if (String(escalation.conversation_id ?? "") !== conversationId) throw new Error("Link conversation does not match escalation " + hcId + ".");
    if (String(hck.hc_ticket_id ?? "") !== hcId) throw new Error("HCK ticket back-reference does not match link for ticket " + hckId + ".");
    escalationToHck.set(hcId, hckId);
    hckToEscalation.set(hckId, hcId);
    linkRows.push({ escalationId: hcId, hckTicketId: hckId, conversationId });
  }

  const ticketKeyForEscalation = (sourceId) => "ticket:hc:" + sourceId;
  const ticketKeyForHck = (sourceId) => {
    const linked = hckToEscalation.get(sourceId);
    return linked ? ticketKeyForEscalation(linked) : "ticket:hck:" + sourceId;
  };
  const ticketMap = new Map();
  for (const [sourceId, row] of escalations) {
    const hckId = escalationToHck.get(sourceId) ?? null;
    ticketMap.set(ticketKeyForEscalation(sourceId), {
      targetKey: ticketKeyForEscalation(sourceId),
      canonicalSource: { system: "helpcenter", entityType: "escalation", id: sourceId },
      linkedHckTicketId: hckId,
      sourceStatus: row.status ?? null,
      sourceConversationId: row.conversation_id == null || String(row.conversation_id) === "0" ? null : String(row.conversation_id),
    });
  }
  for (const [sourceId, row] of hckTickets) {
    const targetKey = ticketKeyForHck(sourceId);
    if (hckToEscalation.has(sourceId)) {
      const ticket = ticketMap.get(targetKey);
      ticket.sourceRecords = [
        ...(ticket.sourceRecords ?? [{ system: "helpcenter", entityType: "escalation", id: ticket.canonicalSource.id }]),
        { system: "hck", entityType: "ticket", id: sourceId },
      ];
      ticket.hckStatus = row.status ?? null;
      continue;
    }
    ticketMap.set(targetKey, {
      targetKey,
      canonicalSource: { system: "hck", entityType: "ticket", id: sourceId },
      linkedHckTicketId: null,
      sourceRecords: [{ system: "hck", entityType: "ticket", id: sourceId }],
      sourceStatus: row.status ?? null,
      sourceConversationId: null,
    });
  }

  const aiConversationRows = [...conversations.keys()].map((sourceId) => ({
    sourceId, targetKey: "conversation:ai:" + sourceId, conversationType: "ai",
  }));
  const humanConversationRows = [...ticketMap.values()].map((ticket) => ({
    targetKey: "conversation:human:" + ticket.targetKey,
    ticketKey: ticket.targetKey,
    conversationType: "human",
  }));

  const plannedMessages = [];
  const blockingIssues = [];
  const reconciliationNotes = [];
  for (const [sourceId, row] of aiMessages) {
    const conversationId = id(row.conversation_id, "AI message " + sourceId + ".conversation_id");
    if (!conversations.has(conversationId)) throw new Error("AI message " + sourceId + " references missing conversation " + conversationId + ".");
    const sequence = Number(row.conversation_sequence);
    if (!Number.isSafeInteger(sequence) || sequence < 1) throw new Error("AI message " + sourceId + " has an invalid conversation_sequence.");
    plannedMessages.push({
      sourceType: "ai_message", sourceId,
      targetConversationKey: "conversation:ai:" + conversationId,
      targetTicketKey: null,
      legacyConversationId: conversationId,
      legacySequence: sequence,
      conversationSequence: sequence,
      ticketSequence: null,
      createdAt: timestamp(row.created_at, "AI message " + sourceId),
      senderDisposition: null,
    });
  }

  const ticketMessages = [];
  const escalationByClientMessageId = new Map();
  for (const [sourceId, row] of escalationMessages) {
    const clientId = String(row.client_message_id ?? "").trim();
    if (clientId) {
      if (!escalationByClientMessageId.has(clientId)) escalationByClientMessageId.set(clientId, []);
      escalationByClientMessageId.get(clientId).push(sourceId);
    }
    const escalationId = id(row.ticket_id, "escalation message " + sourceId + ".ticket_id");
    if (!escalations.has(escalationId)) throw new Error("Escalation message " + sourceId + " references missing escalation " + escalationId + ".");
    const ticketKey = ticketKeyForEscalation(escalationId);
    const rawConversationId = row.conversation_id == null ? null : String(row.conversation_id);
    const rawConversation = rawConversationId === null || rawConversationId === "0" ? null : rawConversationId;
    const parentConversation = escalations.get(escalationId).conversation_id == null || String(escalations.get(escalationId).conversation_id) === "0"
      ? null : String(escalations.get(escalationId).conversation_id);
    const isLegacySystemEvent = String(row.sender_type ?? "").trim() === "system";
    const normalizedMissingSystemConversation = rawConversationId === "0" && isLegacySystemEvent && parentConversation !== null;
    const rawLegacySequence = row.ticket_sequence == null || String(row.ticket_sequence).trim() === ""
      ? Number.NaN : Number(row.ticket_sequence);
    const legacySequence = Number.isSafeInteger(rawLegacySequence) ? rawLegacySequence : null;
    ticketMessages.push({
      sourceType: "escalation_message", sourceId, targetTicketKey: ticketKey,
      targetConversationKey: "conversation:human:" + ticketKey,
      legacyConversationId: rawConversationId, parentConversationId: parentConversation,
      normalizedMissingSystemConversation,
      conversationMismatch: rawConversation !== parentConversation && !normalizedMissingSystemConversation,
      legacySequence,
      createdAt: timestamp(row.created_at, "Escalation message " + sourceId),
      clientMessageId: String(row.client_message_id ?? "").trim() || null,
      senderDisposition: String(row.sender_type ?? "").trim() === "internal_note"
        ? { senderType: "agent", visibility: "internal", messageKind: "internal_note", requiresReview: false }
        : String(row.sender_type ?? "").trim() === "system"
          ? { senderType: "system", visibility: "internal", messageKind: "system_event", requiresReview: false }
          : ["agent","visitor"].includes(String(row.sender_type ?? "").trim())
            ? { senderType: String(row.sender_type).trim(), visibility: "public", messageKind: "message", requiresReview: false }
            : { senderType: null, visibility: null, messageKind: null, requiresReview: true, reason: "unsupported_escalation_sender_type:" + String(row.sender_type ?? "").trim() },
    });
  }
  for (const [sourceId, row] of hckMessages) {
    const hckId = id(row.ticket_id, "HCK message " + sourceId + ".ticket_id");
    if (!hckTickets.has(hckId)) throw new Error("HCK message " + sourceId + " references missing ticket " + hckId + ".");
    const ticketKey = ticketKeyForHck(hckId);
    ticketMessages.push({
      sourceType: "hck_message", sourceId, targetTicketKey: ticketKey,
      targetConversationKey: "conversation:human:" + ticketKey,
      legacyConversationId: null, parentConversationId: null,
      conversationMismatch: false, legacySequence: null,
      sourceMessageId: row.source_message_id == null || String(row.source_message_id) === "0" ? null : String(row.source_message_id),
      clientMessageId: String(row.client_message_id ?? "").trim() || null,
      createdAt: timestamp(row.created_at, "HCK message " + sourceId),
      senderDisposition: hckSenderDisposition(row),
    });
  }

  for (const message of ticketMessages.filter((row) => row.sourceType === "hck_message")) {
    const candidates = new Set();
    if (message.sourceMessageId && escalationMessages.has(message.sourceMessageId)) {
      const sourceRow = escalationMessages.get(message.sourceMessageId);
      const sourceTicket = ticketKeyForEscalation(String(sourceRow.ticket_id));
      if (sourceTicket === message.targetTicketKey) candidates.add(message.sourceMessageId);
    }
    if (message.clientMessageId) {
      for (const candidateId of escalationByClientMessageId.get(message.clientMessageId) ?? []) {
        const sourceRow = escalationMessages.get(candidateId);
        if (ticketKeyForEscalation(String(sourceRow.ticket_id)) === message.targetTicketKey) candidates.add(candidateId);
      }
    }
    if (candidates.size) {
      message.possibleMirrorOfEscalationMessageIds = [...candidates].sort((a,b) => a.localeCompare(b, undefined, { numeric: true }));
      blockingIssues.push({
        code: "possible_mirrored_message",
        sourceType: message.sourceType,
        sourceId: message.sourceId,
        detail: "HCK source_message_id or client_message_id matches an escalation message in the same canonical ticket; inspect before importing both rows.",
        candidateEscalationMessageIds: message.possibleMirrorOfEscalationMessageIds,
      });
    }
  }

  // A single AI conversation can legitimately produce multiple historical
  // escalations. Per-request idempotency keys prevent duplicate creation;
  // origin_ai_conversation_id is a non-unique historical relationship.

  const byTicket = new Map();
  for (const message of ticketMessages) {
    if (!byTicket.has(message.targetTicketKey)) byTicket.set(message.targetTicketKey, []);
    byTicket.get(message.targetTicketKey).push(message);
  }
  for (const [ticketKey, messages] of byTicket) {
    const ordered = stableSortMessages(messages);
    ordered.forEach((message, index) => {
      message.conversationSequence = index + 1;
      message.ticketSequence = index + 1;
      if (message.senderDisposition?.requiresReview) {
        blockingIssues.push({
          code: "sender_mapping_review",
          sourceType: message.sourceType,
          sourceId: message.sourceId,
          detail: message.senderDisposition.reason ?? "Sender semantics require review.",
        });
      }
      if (message.conversationMismatch) {
        if (message.legacyConversationId !== null && message.legacyConversationId !== "0") {
          const referencedConversationExists = conversations.has(message.legacyConversationId);
          reconciliationNotes.push({
            code: "legacy_conversation_reference_preserved",
            sourceType: message.sourceType,
            sourceId: message.sourceId,
            ticketId: message.targetTicketKey,
            originalConversationId: message.legacyConversationId,
            parentConversationId: message.parentConversationId,
            disposition: referencedConversationExists ? "preserved_non_parent_reference" : "preserved_orphan_reference",
            detail: "The escalation message remains attached to its source ticket_id. Its original conversation reference is preserved as provenance and is not rewritten.",
          });
        } else {
          blockingIssues.push({
            code: "legacy_conversation_reference_unresolved",
            sourceType: message.sourceType,
            sourceId: message.sourceId,
            detail: "A zero or missing conversation reference on a non-system escalation message cannot be safely inferred.",
          });
        }
      }
      if (message.sourceType === "escalation_message") {
        if (message.legacySequence === null || message.legacySequence < 0) {
          blockingIssues.push({
            code: "invalid_legacy_ticket_sequence",
            sourceType: message.sourceType,
            sourceId: message.sourceId,
            detail: "Legacy escalation ticket sequence is missing, non-integer, or negative; it requires explicit review.",
          });
        } else if (message.legacySequence === 0) {
          reconciliationNotes.push({
            code: "legacy_zero_based_ticket_sequence_resequenced",
            sourceType: message.sourceType,
            sourceId: message.sourceId,
            ticketId: message.targetTicketKey,
            legacySequence: 0,
            targetSequence: message.ticketSequence,
            detail: "Original zero sequence is preserved; target sequence is assigned by deterministic chronological order.",
          });
        }
      }
    });
  }
  for (const ticket of ticketMap.values()) {
    if (!ticket.sourceRecords) ticket.sourceRecords = [ticket.canonicalSource];
  }
  const messageRows = [
    ...plannedMessages.map(({ createdAt, ...row }) => ({ ...row, createdAt: createdAt.raw })),
    ...ticketMessages.map(({ createdAt, ...row }) => ({ ...row, createdAt: createdAt.raw })),
  ];
  messageRows.sort((a,b) =>
    a.targetConversationKey.localeCompare(b.targetConversationKey) ||
    a.conversationSequence - b.conversationSequence ||
    a.sourceType.localeCompare(b.sourceType) ||
    a.sourceId.localeCompare(b.sourceId, undefined, { numeric: true }));

  const conversationReferences = [];
  for (const [sourceId, row] of escalations) {
    const raw = row.conversation_id == null || String(row.conversation_id) === "0" ? null : String(row.conversation_id);
    if (raw && !conversations.has(raw)) throw new Error("Escalation " + sourceId + " references missing conversation " + raw + ".");
    conversationReferences.push({
      escalationId: sourceId,
      originalConversationId: raw,
      targetAiConversationKey: raw ? "conversation:ai:" + raw : null,
      targetHumanConversationKey: "conversation:human:" + ticketKeyForEscalation(sourceId),
    });
  }

  return {
    format: "helpcenter-legacy-reconciliation-plan/v1",
    readOnly: true,
    deterministic: true,
    sourceCounts: Object.fromEntries(INPUT_ARRAYS.map((key) => [key, input[key].length])),
    linkedTicketPairs: linkRows.sort((a,b) => Number(a.escalationId) - Number(b.escalationId)),
    tickets: [...ticketMap.values()].sort((a,b) => a.targetKey.localeCompare(b.targetKey)),
    aiConversations: aiConversationRows.sort((a,b) => Number(a.sourceId) - Number(b.sourceId)),
    humanConversations: humanConversationRows.sort((a,b) => a.targetKey.localeCompare(b.targetKey)),
    escalationConversationReferences: conversationReferences,
    messages: messageRows,
    blockingIssues,
    reconciliationNotes: reconciliationNotes.sort((a,b) =>
      a.code.localeCompare(b.code) ||
      a.sourceType.localeCompare(b.sourceType) ||
      a.sourceId.localeCompare(b.sourceId, undefined, { numeric: true })),
    summary: {
      canonicalTickets: ticketMap.size,
      aiConversations: aiConversationRows.length,
      humanConversations: humanConversationRows.length,
      targetMessages: messageRows.length,
      linkedPairs: linkRows.length,
      senderMappingReviews: blockingIssues.filter((item) => item.code === "sender_mapping_review").length,
      conversationReferenceMismatches: reconciliationNotes.filter((item) => item.code === "legacy_conversation_reference_preserved").length,
      zeroBasedLegacySequences: reconciliationNotes.filter((item) => item.code === "legacy_zero_based_ticket_sequence_resequenced").length,
      preservedConversationReferenceMismatches: reconciliationNotes.filter((item) => item.code === "legacy_conversation_reference_preserved").length,
      resequencedLegacySequences: reconciliationNotes.filter((item) => item.code === "legacy_zero_based_ticket_sequence_resequenced").length,
      readyForImport: blockingIssues.length === 0,
    },
  };
}

function main(args) {
  if (args.length !== 2 || args[0] === "--help" || args[0] === "-h") {
    process.stdout.write("Usage: node scripts/legacy-reconciliation.mjs INPUT.json OUTPUT.json\nInput must contain metadata-only arrays: " + INPUT_ARRAYS.join(", ") + ". No message content, credentials, email addresses or attachment paths are required.\n");
    return args.length === 2 ? 0 : 2;
  }
  try {
    const input = JSON.parse(readFileSync(resolve(args[0]), "utf8"));
    const plan = buildLegacyReconciliationPlan(input);
    const output = resolve(args[1]);
    const temporary = output + ".tmp-" + process.pid;
    writeFileSync(temporary, JSON.stringify(plan, null, 2) + "\n", { mode: 0o600, flag: "wx" });
    renameSync(temporary, output);
    process.stdout.write(JSON.stringify({ output, summary: plan.summary, blockingIssues: plan.blockingIssues.length }) + "\n");
    return 0;
  } catch (error) {
    process.stderr.write("Legacy reconciliation failed: " + (error instanceof Error ? error.message : "invalid input") + "\n");
    return 2;
  }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  process.exitCode = main(process.argv.slice(2));
}
