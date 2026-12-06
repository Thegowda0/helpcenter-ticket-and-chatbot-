import { describe, expect, it, vi } from "vitest";
import type { Env } from "../src/env";
import {
  enqueueSupportWork,
  isSupportWorkMessage,
  processSupportQueueBatch,
  type SupportWorkMessage,
} from "../src/support/queue-worker";

function queueMessage(body: unknown) {
  return {
    body,
    ack: vi.fn(),
    retry: vi.fn(),
  };
}

describe("support queue worker", () => {
  it("validates versioned wake-up messages", () => {
    expect(isSupportWorkMessage({
      type: "support.work.requested",
      version: 1,
      requestedAt: "2026-12-06T12:00:00.000Z",
    })).toBe(true);
    expect(isSupportWorkMessage({ type: "support.work.requested", version: 2, requestedAt: "2026-12-06T12:00:00.000Z" })).toBe(false);
    expect(isSupportWorkMessage({ type: "support.work.requested", version: 1, requestedAt: "invalid" })).toBe(false);
    expect(isSupportWorkMessage(null)).toBe(false);
  });

  it("enqueues a wake-up signal without exposing work payloads", async () => {
    const send = vi.fn(async () => undefined);
    const env = { SUPPORT_JOBS: { send } } as unknown as Env;
    const queued = await enqueueSupportWork(env, "2026-12-06T12:00:00.000Z");
    expect(queued).toBe(true);
    expect(send).toHaveBeenCalledWith({
      type: "support.work.requested",
      version: 1,
      requestedAt: "2026-12-06T12:00:00.000Z",
    } satisfies SupportWorkMessage);
  });

  it("returns false when the queue binding is absent", async () => {
    expect(await enqueueSupportWork({} as Env, "2026-12-06T12:00:00.000Z")).toBe(false);
  });

  it("runs durable work once and acknowledges valid messages", async () => {
    const first = queueMessage({
      type: "support.work.requested",
      version: 1,
      requestedAt: "2026-12-06T12:00:00.000Z",
    });
    const invalid = queueMessage({ type: "unknown", version: 1 });
    const runner = vi.fn(async () => undefined);
    await processSupportQueueBatch({ messages: [first, invalid] }, {} as Env, runner);

    expect(runner).toHaveBeenCalledTimes(1);
    expect(first.ack).toHaveBeenCalledOnce();
    expect(first.retry).not.toHaveBeenCalled();
    expect(invalid.ack).toHaveBeenCalledOnce();
    expect(invalid.retry).not.toHaveBeenCalled();
  });

  it("retries valid wake-up messages after a transient processing failure", async () => {
    const message = queueMessage({
      type: "support.work.requested",
      version: 1,
      requestedAt: "2026-12-06T12:00:00.000Z",
    });
    const runner = vi.fn(async () => { throw new Error("temporary database failure"); });
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      await processSupportQueueBatch({ messages: [message] }, {} as Env, runner);
      expect(message.ack).not.toHaveBeenCalled();
      expect(message.retry).toHaveBeenCalledWith({ delaySeconds: 30 });
    } finally {
      error.mockRestore();
    }
  });
});
