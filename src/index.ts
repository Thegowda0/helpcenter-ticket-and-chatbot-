import type { Env } from "./env";
import PostalMime from "postal-mime";
import { handleRequest } from "./app";
import { flushSupportOutbox } from "./support/outbox-publisher";
import { drainAiResponseJobs } from "./support/ai-response-worker";
import { expireStaleWaitingLiveChats, liveChatQueueTimeoutFromEnv } from "./support/live-chat-queue-timeout";
import { detectSupportTicketSlaBreaches } from "./support/ticket-sla";
import { processSupportTicketSlaEscalations } from "./support/ticket-sla-escalations";
import { flushWebPushDeliveries } from "./support/web-push-delivery";
import { purgeExpiredStagedAttachments } from "./support/attachments";
import { scanPendingSupportAttachments } from "./support/attachment-scanner";
import { enqueueSupportWork, processSupportQueueBatch } from "./support/queue-worker";
import { dispatchWaitingSupportTickets } from "./support/ticket-routing";
import { dispatchWaitingLiveChats } from "./support/live-chat-routing";
import { convertStaleGuestLiveChatsToTickets } from "./support/guest-live-chat-conversion";
import { ingestInboundEmail, scanPendingEmailAttachments } from "./support/email-inbox";
import { purgeExpiredStagedTeamAttachments, scanPendingTeamAttachments } from "./support/team-attachments";

function mayReleaseTicketCapacity(request: Request): boolean {
  if (request.method !== "POST") return false;
  const path = new URL(request.url).pathname;
  return /^\/v1\/tickets\/[A-Za-z0-9._:-]{1,128}\/(close|archive|transfer|assignment)$/.test(path);
}

function mayReleaseLiveChatCapacity(request: Request): boolean {
  if (request.method !== "POST") return false;
  const path = new URL(request.url).pathname;
  return /^\/v1\/live-chats\/[A-Za-z0-9._:-]{1,128}\/(end|decline|transfer)$/.test(path) ||
    /^\/v1\/agent\/live-chats\/[A-Za-z0-9._:-]{1,128}\/handoff$/.test(path);
}

function mayCreateOutboxEvent(request: Request): boolean {
  if (request.method !== "POST" && request.method !== "PUT") return false;
  const path = new URL(request.url).pathname;
  return path === "/v1/live-chats" || path === "/v1/tickets" ||
    /^\/v1\/ai-conversations\/[A-Za-z0-9._:-]{1,128}\/escalate$/.test(path) ||
    /^\/v1\/ai-conversations\/[A-Za-z0-9._:-]{1,128}\/messages$/.test(path) ||
    /^\/v1\/public\/ai-conversations\/[A-Za-z0-9._:-]{1,128}\/messages$/.test(path) ||
    /^\/v1\/public\/ai-conversations\/[A-Za-z0-9._:-]{1,128}\/escalate$/.test(path) ||
    /^\/v1\/public\/live-chats\/[A-Za-z0-9._:-]{1,128}\/messages$/.test(path) ||
    /^\/v1\/public\/guest-tickets\/[A-Za-z0-9._:-]{1,128}\/messages$/.test(path) ||
    /^\/v1\/conversations\/[A-Za-z0-9._:-]{1,128}\/messages$/.test(path) ||
    /^\/v1\/tickets\/[A-Za-z0-9._:-]{1,128}\/assignment$/.test(path) ||
    /^\/v1\/live-chats\/[A-Za-z0-9._:-]{1,128}\/(accept|decline|end|transfer)$/.test(path) ||
    /^\/v1\/tickets\/[A-Za-z0-9._:-]{1,128}\/transfer$/.test(path) ||
    /^\/v1\/agent\/live-chats\/[A-Za-z0-9._:-]{1,128}\/handoff$/.test(path) ||
    /^\/v1\/tickets\/([A-Za-z0-9._:-]{1,128})\/close$/.test(path) ||
    /^\/v1\/tickets\/([A-Za-z0-9._:-]{1,128})\/reopen$/.test(path) ||
    /^\/v1\/tickets\/([A-Za-z0-9._:-]{1,128})\/archive$/.test(path)
}

export default {
  async fetch(request: Request, env: Env, context: ExecutionContext): Promise<Response> {
    const response = await handleRequest(request, env);
    // handleRequest resolves only after the route's D1 batch/commit has completed.
    // Dispatch in the background so the client response is not held open.
    if (response.ok && mayReleaseTicketCapacity(request) && env.DB) {
      // The lifecycle/transfer route has committed before this background dispatch.
      // D1 remains authoritative; the scheduled sweep recovers missed wake-ups.
      context.waitUntil(dispatchWaitingSupportTickets(env.DB, new Date(), 40).then((result) => {
        if (result.assigned > 0) console.info("support_ticket.capacity_released_dispatch", result);
      }).catch((error) => {
        console.error("support_ticket.capacity_released_dispatch_failed", error instanceof Error ? error.message : "unknown_error");
      }));
    }
    if (response.ok && mayReleaseLiveChatCapacity(request) && env.DB) {
      context.waitUntil(dispatchWaitingLiveChats(env.DB, new Date(), 40).then((result) => {
        if (result.accepted > 0) console.info("live_chat.capacity_released_dispatch", result);
      }).catch((error) => {
        console.error("live_chat.capacity_released_dispatch_failed", error instanceof Error ? error.message : "unknown_error");
      }));
    }
    if (response.ok && mayCreateOutboxEvent(request)) {
      context.waitUntil((async () => {
        try {
          if (await enqueueSupportWork(env)) return;
        } catch (error) {
          console.error("support_queue.enqueue_failed_falling_back", error instanceof Error ? error.message : "unknown_error");
        }
        // Preserve immediate delivery when queues are not configured or unavailable.
        try { await flushSupportOutbox(env, { batchSize: 40 }); } catch (error) { console.error("support_outbox.request_dispatch_failed", error instanceof Error ? error.message : "unknown_error"); }
        try { await flushWebPushDeliveries(env, { limit: 30 }); } catch (error) { console.error("support_web_push.request_dispatch_failed", error instanceof Error ? error.message : "unknown_error"); }
      })());
    }
    return response;
  },
  scheduled(_controller: ScheduledController, env: Env, context: ExecutionContext): void {
    context.waitUntil((async () => {
      try {
        if (env.DB) {
          const dispatchResult = await dispatchWaitingSupportTickets(env.DB, new Date(), 40);
          if (dispatchResult.assigned > 0) console.info("support_ticket.scheduled_queue_dispatch", dispatchResult);
        }
      } catch (error) {
        console.error("support_ticket.scheduled_queue_dispatch_failed", error instanceof Error ? error.message : "unknown_error");
      }
      try {
        const conversion = await convertStaleGuestLiveChatsToTickets(env, new Date(), 40);
        if (conversion.converted || conversion.otpSent || conversion.failed) {
          console.info("guest_live_chat.timeout_conversion", conversion);
        }
      } catch (error) {
        console.error("guest_live_chat.timeout_conversion_failed", error instanceof Error ? error.message : "unknown_error");
      }
      try {
        if (env.DB) {
          const queueResult = await expireStaleWaitingLiveChats(env.DB, liveChatQueueTimeoutFromEnv(env));
          if (queueResult.expired > 0) console.info("live_chat.queue_expired", queueResult);
          const dispatchResult = await dispatchWaitingLiveChats(env.DB, new Date(), 40);
          if (dispatchResult.accepted > 0) console.info("live_chat.scheduled_queue_dispatch", dispatchResult);
        }
      } catch (error) {
        console.error("live_chat.queue_timeout_failed", error instanceof Error ? error.message : "unknown_error");
      }
      try {
        if (env.DB) {
          const slaResult = await detectSupportTicketSlaBreaches(env.DB, new Date(), 500);
          if (slaResult.breachesRecorded > 0) console.info("support_ticket.sla_breaches_recorded", slaResult);
          const escalationResult = await processSupportTicketSlaEscalations(env.DB, new Date(), 500);
          if (escalationResult.escalationsCreated > 0) console.info("support_ticket.sla_escalations_created", escalationResult);
        }
      } catch (error) {
        console.error("support_ticket.sla_scan_failed", error instanceof Error ? error.message : "unknown_error");
      }
      try {
        const result = await drainAiResponseJobs(env, { batchSize: 5 });
        if (result.processed > 0) await flushSupportOutbox(env);
      } catch (error) {
        console.error("ai_response_jobs.drain_failed", error instanceof Error ? error.message : "unknown_error");
      }
      await flushSupportOutbox(env).catch((error) => {
        console.error("support_outbox.flush_failed", error instanceof Error ? error.message : "unknown_error");
      });
      try {
        const pushResult = await flushWebPushDeliveries(env, { limit: 50 });
        if (pushResult.processed > 0 || pushResult.failed > 0 || pushResult.retried > 0 || pushResult.expired > 0) {
          console.info("support_web_push.scheduled_flush", pushResult);
        }
      } catch (error) {
        console.error("support_web_push.flush_failed", error instanceof Error ? error.message : "unknown_error");
      }
      await scanPendingSupportAttachments(env, 10).then((result) => {
        if (!result.scannerConfigured) {
          console.error("support_attachments.scanner_not_configured", "quarantine_remains_enabled");
        } else if (result.examined || result.failed) {
          console.info("support_attachments.scan_batch", result);
        }
      }).catch((error) => {
        console.error("support_attachments.scan_failed", error instanceof Error ? error.message : "unknown_error");
      });
      await scanPendingEmailAttachments(env, 10).then((result) => {
        if (result.examined || result.failed) console.info("support_email.attachment_scan_batch", result);
      }).catch((error) => {
        console.error("support_email.attachment_scan_failed", error instanceof Error ? error.message : "unknown_error");
      });
      await scanPendingTeamAttachments(env, 10).then((result) => {
        if (result.examined || result.failed) console.info("support_team.attachment_scan_batch", result);
      }).catch((error) => {
        console.error("support_team.attachment_scan_failed", error instanceof Error ? error.message : "unknown_error");
      });
      await purgeExpiredStagedTeamAttachments(env, new Date(), 100).catch((error) => {
        console.error("support_team.attachment_cleanup_failed", error instanceof Error ? error.message : "unknown_error");
      });
      await purgeExpiredStagedAttachments(env, new Date(), 100).catch((error) => {
        console.error("support_attachments.cleanup_failed", error instanceof Error ? error.message : "unknown_error");
      });
    })());
  },
  async email(message, env): Promise<void> {
    if (!env.DB) {
      message.setReject("The support mailbox is temporarily unavailable. Please retry later.");
      return;
    }
    if (message.rawSize > 25 * 1024 * 1024) {
      message.setReject("This email is larger than the support mailbox limit.");
      return;
    }
    try {
      const parsed = await PostalMime.parse(message.raw);
      const email = parsed as unknown as {
        from?: { name?: string; address?: string };
        subject?: string;
        text?: string;
        html?: string;
        messageId?: string;
        to?: Array<{ address?: string }>;
        cc?: Array<{ address?: string }>;
        attachments?: Array<{ filename?: string; mimeType?: string; content: Uint8Array | ArrayBuffer }>;
      };
      const header = (name: string) => message.headers.get(name) ?? "";
      const referencesHeader = header("references");
      const references = referencesHeader.match(/<[^>]+>/g) ?? [];
      const attachments = (email.attachments ?? []).map(attachment => ({
        fileName: attachment.filename ?? "email-attachment",
        contentType: attachment.mimeType ?? "application/octet-stream",
        content: attachment.content instanceof Uint8Array
          ? attachment.content
          : new Uint8Array(attachment.content),
      }));
      const result = await ingestInboundEmail(env, {
        // The SMTP envelope sender and recipient are authoritative for routing
        // and sender identity; MIME From/To headers are display metadata only.
        envelopeFrom: message.from,
        envelopeTo: message.to,
        messageId: header("message-id") || email.messageId || null,
        inReplyTo: header("in-reply-to") || null,
        references,
        senderName: email.from?.name ?? null,
        subject: email.subject ?? header("subject"),
        text: email.text ?? "",
        html: email.html ?? "",
        to: (email.to ?? []).map(item => item.address ?? "").filter(Boolean),
        cc: (email.cc ?? []).map(item => item.address ?? "").filter(Boolean),
        attachments,
      });
      if (!result.matched) {
        message.setReject("This recipient is not configured as an active HelpCenter mailbox.");
      }
    } catch (error) {
      console.error("support_email.inbound_failed", error instanceof Error ? error.message : "unknown_error");
      message.setReject("The support mailbox could not store this email. Please retry later.");
    }
  },
  queue(batch: MessageBatch<unknown>, env: Env): Promise<void> {
    return processSupportQueueBatch(batch, env);
  },
} satisfies ExportedHandler<Env>;
