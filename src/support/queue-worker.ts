import type { Env } from "../env";
import { drainAiResponseJobs } from "./ai-response-worker";
import { flushSupportOutbox } from "./outbox-publisher";
import { flushWebPushDeliveries } from "./web-push-delivery";
import { scanPendingSupportAttachments } from "./attachment-scanner";
import { purgeExpiredStagedAttachments } from "./attachments";

export interface SupportWorkMessage {
  type: "support.work.requested";
  version: 1;
  requestedAt: string;
}

interface QueueMessageLike {
  body: unknown;
  ack(): void;
  retry(options?: { delaySeconds?: number }): void;
}

interface QueueBatchLike {
  messages: readonly QueueMessageLike[];
}

export function isSupportWorkMessage(value: unknown): value is SupportWorkMessage {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const message = value as Record<string, unknown>;
  return message.type === "support.work.requested" &&
    message.version === 1 &&
    typeof message.requestedAt === "string" &&
    !Number.isNaN(Date.parse(message.requestedAt));
}

/**
 * Enqueue a wake-up signal after the request's D1 transaction has committed.
 * The durable work itself remains in D1; duplicate queue signals are harmless.
 */
export async function enqueueSupportWork(env: Env, now = new Date().toISOString()): Promise<boolean> {
  if (!env.SUPPORT_JOBS) return false;
  await env.SUPPORT_JOBS.send({
    type: "support.work.requested",
    version: 1,
    requestedAt: now,
  } satisfies SupportWorkMessage);
  return true;
}

/** Run bounded, idempotent drains. D1 leases and outbox delivery records are authoritative. */
export async function runSupportWork(env: Env): Promise<void> {
  if (!env.DB) throw new Error("database_not_configured");
  const ai = await drainAiResponseJobs(env, { batchSize: 10 });
  if (ai.processed > 0) {
    await flushSupportOutbox(env, { batchSize: 40 });
  }
  await flushSupportOutbox(env, { batchSize: 40 });
  await flushWebPushDeliveries(env, { limit: 50 });
  await scanPendingSupportAttachments(env, 10);
  await purgeExpiredStagedAttachments(env, new Date(), 100);
}

/**
 * A queue message is only a wake-up signal, never the source of truth.
 * Invalid/unknown messages are acknowledged; transient worker failures retry
 * valid signals so durable D1 work can be picked up again.
 */
export async function processSupportQueueBatch(
  batch: QueueBatchLike,
  env: Env,
  runner: (env: Env) => Promise<void> = runSupportWork,
): Promise<void> {
  const valid: QueueMessageLike[] = [];
  for (const message of batch.messages) {
    if (isSupportWorkMessage(message.body)) valid.push(message);
    else message.ack();
  }
  if (!valid.length) return;

  try {
    await runner(env);
    for (const message of valid) message.ack();
  } catch (error) {
    console.error("support_queue.batch_failed", error instanceof Error ? error.message : "unknown_error");
    for (const message of valid) message.retry({ delaySeconds: 30 });
  }
}
