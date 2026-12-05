import type { Env } from "../env";
import { getAllowedOrigins } from "../env";
import { HttpError } from "./errors";

const BASE_HEADERS: Record<string, string> = {
  "x-content-type-options": "nosniff",
  "x-frame-options": "DENY",
  "referrer-policy": "no-referrer",
  "permissions-policy": "camera=(), microphone=(), geolocation=()",
  "cache-control": "no-store",
};

export function applySecurityHeaders(response: Response, requestId: string): Response {
  const headers = new Headers(response.headers);
  for (const [key, value] of Object.entries(BASE_HEADERS)) {
    if (!headers.has(key)) headers.set(key, value);
  }
  headers.set("x-request-id", requestId);
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

export function validateOrigin(request: Request, env: Env): void {
  const origin = request.headers.get("origin");
  if (!origin) return; // Non-browser clients are handled by authentication at protected routes.

  const allowed = getAllowedOrigins(env);
  if (!allowed.has(origin)) {
    throw new HttpError(403, "origin_not_allowed", "This origin is not allowed.");
  }
}

export function applyCors(response: Response, request: Request, env: Env): Response {
  const origin = request.headers.get("origin");
  if (!origin || !getAllowedOrigins(env).has(origin)) return response;

  const headers = new Headers(response.headers);
  headers.set("access-control-allow-origin", origin);
  headers.set("access-control-allow-methods", "GET, POST, PATCH, PUT, DELETE, OPTIONS");
  headers.set("access-control-allow-headers", "Content-Type, Authorization, X-Request-Id, Idempotency-Key");
  headers.set("access-control-max-age", "600");
  headers.append("vary", "Origin");
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}
