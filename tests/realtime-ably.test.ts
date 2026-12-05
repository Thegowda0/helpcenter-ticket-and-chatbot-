import { ABLY_SUPPORT_TOKEN_TTL_MS } from "../src/realtime/ably";
import { describe, expect, it, vi } from "vitest";
import { parseAblyApiKey, publishAblyEvent, type RealtimeEnvelope } from "../src/realtime/ably";
import { outboxRetryDelaySeconds } from "../src/support/outbox-publisher";

const event: RealtimeEnvelope = {
  eventId: "event-123",
  eventType: "message.created",
  aggregateId: "conversation-1",
  occurredAt: "2026-12-05T00:00:00.000Z",
  data: { messageId: "message-1", conversationSequence: 7 },
};

describe("Ably server publisher", () => {
  it("parses the server-side API key without exposing it", () => {
    expect(parseAblyApiKey("app:key-secret")).toEqual({ name: "app", secret: "key-secret" });
    expect(parseAblyApiKey(undefined)).toBeNull();
    expect(parseAblyApiKey("missing-separator")).toBeNull();
  });

  it("publishes an envelope to only the requested principal channel", async () => {
    const fetcher = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) =>
      new Response(null, { status: 201 }));
    await publishAblyEvent({ ABLY_API_KEY: "app:key-secret" }, "principal-9", event, fetcher);
    expect(fetcher).toHaveBeenCalledOnce();
    const [url, init] = fetcher.mock.calls[0];
    expect(String(url)).toContain("support%3Aprincipal%3Aprincipal-9");
    expect(init?.method).toBe("POST");
    const payload = JSON.parse(String(init?.body));
    expect(payload[0].name).toBe("message.created");
    expect(payload[0].data.data.messageId).toBe("message-1");
    expect(JSON.stringify(payload)).not.toContain("secret");
  });

  it("surfaces provider failures so the outbox can retry", async () => {
    const fetcher = vi.fn(async () => new Response("temporarily unavailable", { status: 503 }));
    await expect(publishAblyEvent({ ABLY_API_KEY: "app:key-secret" }, "principal-9", event, fetcher))
      .rejects.toThrow("Ably publish failed (503)");
  });
});

describe("outbox retry schedule", () => {
  it("uses bounded exponential backoff", () => {
    expect(outboxRetryDelaySeconds(1)).toBe(5);
    expect(outboxRetryDelaySeconds(2)).toBe(10);
    expect(outboxRetryDelaySeconds(10)).toBe(2560);
    expect(outboxRetryDelaySeconds(99)).toBe(2560);
  });
});


describe("Ably support token lifetime", () => {
  it("keeps revocation exposure bounded to one minute", () => {
    expect(ABLY_SUPPORT_TOKEN_TTL_MS).toBe(60_000);
  });
});
