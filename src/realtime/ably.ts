import type { Env } from "../env";

export const ABLY_SUPPORT_TOKEN_TTL_MS = 60_000;

export interface RealtimeEnvelope {
  eventId: string;
  eventType: string;
  aggregateId: string;
  occurredAt: string;
  data: Record<string, unknown>;
}

export function parseAblyApiKey(value?: string): { name: string; secret: string } | null {
  if (!value) return null;
  const separator = value.indexOf(":");
  if (separator < 1 || separator === value.length - 1) return null;
  return { name: value.slice(0, separator), secret: value.slice(separator + 1) };
}

export async function publishAblyEvent(
  env: Env,
  principalId: string,
  envelope: RealtimeEnvelope,
  fetcher: typeof fetch = fetch,
): Promise<void> {
  const key = parseAblyApiKey(env.ABLY_API_KEY);
  if (!key) throw new Error("Ably publisher is not configured");
  const channel = "support:principal:" + principalId;
  const response = await fetcher(
    "https://rest.ably.io/channels/" + encodeURIComponent(channel) + "/messages",
    {
      method: "POST",
      headers: {
        authorization: "Basic " + btoa(key.name + ":" + key.secret),
        "content-type": "application/json",
      },
      body: JSON.stringify([{ name: envelope.eventType, data: envelope }]),
    },
  );
  if (!response.ok) {
    const detail = (await response.text()).slice(0, 300);
    throw new Error("Ably publish failed (" + response.status + "): " + detail);
  }
}
