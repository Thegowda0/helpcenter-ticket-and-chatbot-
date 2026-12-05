import type { Env } from "./env";
import { jsonResponse } from "./http/json";
import { HttpError, normalizeError } from "./http/errors";
import { getRequestId } from "./http/request-id";
import { log } from "./http/logger";
import { applyCors, applySecurityHeaders, validateOrigin } from "./http/security";
import { healthRoute } from "./routes/health";
import { supportApiRoute } from "./routes/support";

const ALLOWED_METHODS = "GET, POST, PATCH, PUT, DELETE, OPTIONS";

function finalize(response: Response, request: Request, env: Env, requestId: string): Response {
  return applySecurityHeaders(applyCors(response, request, env), requestId);
}

export async function handleRequest(request: Request, env: Env): Promise<Response> {
  const requestId = getRequestId(request);
  const started = Date.now();
  try {
    validateOrigin(request, env);
    if (request.method === "OPTIONS") {
      return finalize(new Response(null, { status: 204, headers: {
        "access-control-allow-methods": ALLOWED_METHODS,
        "access-control-allow-headers": "Content-Type, Authorization, X-Request-Id, Idempotency-Key",
      }}), request, env, requestId);
    }
    const url = new URL(request.url);
    if (url.pathname === "/health") {
      if (request.method !== "GET") throw new HttpError(405, "method_not_allowed", "This method is not supported for this endpoint.");
      return finalize(await healthRoute(request, env), request, env, requestId);
    }
    if (url.pathname.startsWith("/v1/")) {
      const response = await supportApiRoute(request, env);
      if (response) return finalize(response, request, env, requestId);
      return finalize(jsonResponse({ error: "not_found", request_id: requestId }, { status: 404 }), request, env, requestId);
    }
    return finalize(jsonResponse({ error: "not_found", request_id: requestId }, { status: 404 }), request, env, requestId);
  } catch (error) {
    const normalized = normalizeError(error);
    log(env, normalized.status >= 500 ? "error" : "warn", "request.failed", {
      request_id: requestId, status: normalized.status, error_code: normalized.code,
      duration_ms: Date.now() - started,
    });
    const response = jsonResponse({
      error: normalized.code, message: normalized.message,
      ...(normalized.details === undefined ? {} : { details: normalized.details }),
      request_id: requestId,
    }, { status: normalized.status });
    return finalize(response, request, env, requestId);
  } finally {
    log(env, "info", "request.completed", {
      request_id: requestId, method: request.method,
      path: new URL(request.url).pathname, duration_ms: Date.now() - started,
    });
  }
}
