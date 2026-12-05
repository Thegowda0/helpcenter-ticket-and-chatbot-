import { HttpError } from "../http/errors";

const MAX_ENDPOINT_LENGTH = 2048;
const BASE64URL = /^[A-Za-z0-9_-]+$/;

function validKey(value: unknown, min: number, max: number): value is string {
  return typeof value === "string" && value.length >= min && value.length <= max && BASE64URL.test(value);
}

export async function upsertPushSubscription(database: D1Database, principalId: string, input: {
  endpoint?: unknown; p256dh?: unknown; auth?: unknown; expirationTime?: unknown; userAgent?: string | null;
}, now = new Date()) {
  if (typeof input.endpoint !== "string" || input.endpoint.length > MAX_ENDPOINT_LENGTH) throw new HttpError(400, "invalid_push_endpoint", "The browser push endpoint is invalid.");
  let endpoint: URL;
  try { endpoint = new URL(input.endpoint); } catch { throw new HttpError(400, "invalid_push_endpoint", "The browser push endpoint is invalid."); }
  const host = endpoint.hostname.toLowerCase();
  const trustedPushHost = host === "fcm.googleapis.com" || host.endsWith(".push.services.mozilla.com") || host.endsWith(".notify.windows.com") || host.endsWith(".push.apple.com");
  if (endpoint.protocol !== "https:" || endpoint.port !== "" || endpoint.username || endpoint.password || endpoint.hash || !trustedPushHost || !validKey(input.p256dh, 80, 100) || !validKey(input.auth, 16, 64)) {
    throw new HttpError(400, "invalid_push_subscription", "The browser push subscription is invalid.");
  }
  const expirationTime = typeof input.expirationTime === "number" && Number.isFinite(input.expirationTime) ? Math.trunc(input.expirationTime) : null;
  if (expirationTime !== null && expirationTime <= now.getTime()) throw new HttpError(400, "expired_push_subscription", "The browser push subscription has expired.");
  const nowIso = now.toISOString();
  const result = await database.prepare(`INSERT INTO support_push_subscriptions
    (subscription_id,principal_id,endpoint,p256dh,auth_secret,expiration_time,user_agent,created_at,updated_at,revoked_at)
    VALUES (?,?,?,?,?,?,?,?,?,NULL)
    ON CONFLICT(endpoint) DO UPDATE SET principal_id=excluded.principal_id,p256dh=excluded.p256dh,
    auth_secret=excluded.auth_secret,expiration_time=excluded.expiration_time,user_agent=excluded.user_agent,
    updated_at=excluded.updated_at,revoked_at=NULL,failure_count=0`)
    .bind(crypto.randomUUID(),principalId,endpoint.toString(),input.p256dh,input.auth,expirationTime,(input.userAgent??"").slice(0,300),nowIso,nowIso).run();
  if (!result.success) throw new HttpError(503, "push_subscription_unavailable", "The browser could not be registered for push notifications.");
  return { registered: true };
}

export async function revokePushSubscription(database: D1Database, principalId: string, endpoint: string, now = new Date()) {
  if (endpoint.length > MAX_ENDPOINT_LENGTH) throw new HttpError(400, "invalid_push_endpoint", "The browser push endpoint is invalid.");
  const result = await database.prepare("UPDATE support_push_subscriptions SET revoked_at=?,updated_at=? WHERE principal_id=? AND endpoint=? AND revoked_at IS NULL")
    .bind(now.toISOString(),now.toISOString(),principalId,endpoint).run();
  if (!result.success) throw new HttpError(503, "push_subscription_unavailable", "The browser push subscription could not be removed.");
  return { revoked: result.meta.changes > 0 };
}
