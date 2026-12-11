import type { Env } from "../env";
import { createSupportTicket } from "./tickets";
import { sendGuestTicketOtp } from "./guest-ticket-access";

interface StaleGuestLiveChat {
  liveChatId: string;
  conversationId: string;
  customerPrincipalId: string;
  originAiConversationId: string;
  visitorKeyHash: string;
  visitorSessionHash: string;
  guestName: string;
  guestEmail: string;
  initialConcern: string;
}

/**
 * Convert guest conversations only after five minutes without an accepted
 * agent. The ticket reuses the live conversation ID so message sequences,
 * attachments metadata and the private handoff brief remain intact.
 */
export async function convertStaleGuestLiveChatsToTickets(
  env: Env,
  now = new Date(),
  limit = 40,
): Promise<{ scanned: number; converted: number; otpSent: number; retried: number; failed: number }> {
  if (!env.DB) throw new Error("database_not_configured");
  if (!env.SUPPORT_EMAIL || !env.SUPPORT_EMAIL_FROM ||
      !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(env.SUPPORT_EMAIL_FROM)) {
    return { scanned: 0, converted: 0, otpSent: 0, retried: 0, failed: 0 };
  }
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
    throw new Error("invalid_guest_live_chat_conversion_limit");
  }

  const timestamp = now.toISOString();
  const cutoff = new Date(now.getTime() - 5 * 60 * 1000).toISOString();
  const rows = await env.DB.prepare(
    "SELECT r.live_chat_id AS liveChatId,r.conversation_id AS conversationId," +
    "r.customer_principal_id AS customerPrincipalId,r.origin_ai_conversation_id AS originAiConversationId," +
    "g.visitor_key_hash AS visitorKeyHash,g.visitor_session_hash AS visitorSessionHash," +
    "g.guest_name AS guestName,g.guest_email AS guestEmail," +
    "(SELECT m.content FROM support_messages m WHERE m.conversation_id=r.conversation_id " +
    "AND m.sender_type IN ('visitor','customer') AND m.visibility='public' AND m.message_kind='message' " +
    "AND m.deleted_at IS NULL ORDER BY m.conversation_sequence ASC LIMIT 1) AS initialConcern " +
    "FROM support_live_chat_requests r " +
    "JOIN support_guest_identities g ON g.principal_id=r.customer_principal_id " +
    "LEFT JOIN support_tickets t ON t.origin_ai_conversation_id=r.origin_ai_conversation_id " +
    "LEFT JOIN support_guest_ticket_access a ON a.ticket_id=t.ticket_id " +
    "AND a.visitor_key_hash=g.visitor_key_hash AND a.visitor_session_hash=g.visitor_session_hash " +
    "WHERE r.origin_ai_conversation_id IS NOT NULL " +
    "AND ((r.status='waiting' AND r.requested_at<=?) " +
    "OR (r.status='expired' AND t.ticket_id IS NOT NULL AND a.otp_sent_at IS NULL AND a.email_verified_at IS NULL)) " +
    "ORDER BY r.requested_at ASC,r.live_chat_id ASC LIMIT ?",
  ).bind(cutoff, limit).all<StaleGuestLiveChat>();
  if (!rows.success) throw new Error("guest_live_chat_conversion_scan_failed");

  const result = { scanned: rows.results.length, converted: 0, otpSent: 0, retried: 0, failed: 0 };
  for (const row of rows.results) {
    try {
      const issue = String(row.initialConcern ?? "").trim();
      const subjectSuffix = issue.replace(/\s+/g, " ").slice(0, 130);
      const ticket = await createSupportTicket(env.DB, {
        customerPrincipalId: row.customerPrincipalId,
        guestKeyHash: row.visitorKeyHash,
        guestName: row.guestName,
        guestEmail: row.guestEmail,
        guestSessionHash: row.visitorSessionHash,
        originAiConversationId: row.originAiConversationId,
        existingHumanConversationId: row.conversationId,
        subject: subjectSuffix ? "HelpCenter support: " + subjectSuffix : "HelpCenter human support request",
        initialConcern: issue,
        priority: "normal",
        createdAt: timestamp,
        idempotencyKey: "guest-timeout-" + row.liveChatId,
      });
      if (ticket.created) result.converted++;
      else result.retried++;

      const otp = await sendGuestTicketOtp(
        env.DB,
        env,
        ticket.ticketId,
        { visitorKeyHash: row.visitorKeyHash, visitorSessionHash: row.visitorSessionHash },
        now,
      );
      if (otp.sent) result.otpSent++;
    } catch (error) {
      result.failed++;
      console.error(
        "guest_live_chat.ticket_conversion_failed",
        error instanceof Error ? error.message : "unknown_error",
      );
    }
  }
  return result;
}
