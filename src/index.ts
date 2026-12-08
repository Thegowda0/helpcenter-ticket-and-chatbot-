import type { Env } from "./env";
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
import { dispatchWaitingOrganizationSupportTickets, dispatchWaitingSupportTickets } from "./support/ticket-routing";
import { dispatchWaitingLiveChats } from "./support/live-chat-routing";

function mayReleaseTicketCapacity(request: Request): boolean {
  if (request.method !== "POST") return false;
  const path = new URL(request.url).pathname;
  return /^\/v1\/tickets\/[A-Za-z0-9._:-]{1,128}\/(close|archive|transfer|assignment)$/.test(path) ||
    /^\/v1\/organizations\/[A-Za-z0-9-]{36}\/tickets(?:\/[A-Za-z0-9._:-]{1,128}\/(close|transfer|assignment))?$/.test(path);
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
    /^\/v1\/conversations\/[A-Za-z0-9._:-]{1,128}\/messages$/.test(path) ||
    /^\/v1\/tickets\/[A-Za-z0-9._:-]{1,128}\/assignment$/.test(path) ||
    /^\/v1\/live-chats\/[A-Za-z0-9._:-]{1,128}\/(accept|decline|end|transfer)$/.test(path) ||
    /^\/v1\/tickets\/[A-Za-z0-9._:-]{1,128}\/transfer$/.test(path) ||
    /^\/v1\/agent\/live-chats\/[A-Za-z0-9._:-]{1,128}\/handoff$/.test(path) ||
    /^\/v1\/tickets\/([A-Za-z0-9._:-]{1,128})\/close$/.test(path) ||
    /^\/v1\/tickets\/([A-Za-z0-9._:-]{1,128})\/reopen$/.test(path) ||
    /^\/v1\/tickets\/([A-Za-z0-9._:-]{1,128})\/archive$/.test(path) ||
    /^\/v1\/organizations\/[A-Za-z0-9-]{36}\/tickets$/.test(path) ||
    /^\/v1\/organizations\/[A-Za-z0-9-]{36}\/tickets\/[A-Za-z0-9._:-]{1,128}\/(assignment|claim|transfer|close|reopen|priority|tags)$/.test(path) ||
    /^\/v1\/organizations\/[A-Za-z0-9-]{36}\/conversations\/[A-Za-z0-9._:-]{1,128}\/messages$/.test(path)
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
      context.waitUntil(dispatchWaitingOrganizationSupportTickets(env.DB, new Date(), 40).then((result) => {
        if (result.assigned > 0) console.info("support_ticket.organization_capacity_released_dispatch", result);
      }).catch((error) => {
        console.error("support_ticket.organization_capacity_released_dispatch_failed", error instanceof Error ? error.message : "unknown_error");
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
        if (env.DB) {
          const tenantDispatch = await dispatchWaitingOrganizationSupportTickets(env.DB, new Date(), 40);
          if (tenantDispatch.assigned > 0) console.info("support_ticket.scheduled_organization_queue_dispatch", tenantDispatch);
        }
      } catch (error) {
        console.error("support_ticket.scheduled_organization_queue_dispatch_failed", error instanceof Error ? error.message : "unknown_error");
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
      await purgeExpiredStagedAttachments(env, new Date(), 100).catch((error) => {
        console.error("support_attachments.cleanup_failed", error instanceof Error ? error.message : "unknown_error");
      });
    })());
  },
  queue(batch: MessageBatch<unknown>, env: Env): Promise<void> {
    return processSupportQueueBatch(batch, env);
  },
} satisfies ExportedHandler<Env>;
