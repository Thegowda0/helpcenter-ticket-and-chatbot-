import type { Env } from "../env";
import { jsonResponse } from "../http/json";

export function healthRoute(_request: Request, _env: Env): Response {
  return jsonResponse({
    ok: true,
    service: "helpcenter-support-api",
    status: "scaffold",
    checks: {
      worker: "ok",
      d1: "not_configured",
      r2: "not_configured",
      queues: "not_configured",
      realtime: "not_configured",
      ai: "not_configured",
    },
  });
}
