import type { Env } from "../env";
import { checkDatabase } from "../db/health";
import { jsonResponse } from "../http/json";

export async function healthRoute(_request: Request, env: Env): Promise<Response> {
  const database = await checkDatabase(env.DB);
  return jsonResponse({
    ok: true,
    service: "helpcenter-support-api",
    status: "scaffold",
    checks: {
      worker: "ok",
      d1: database,
      r2: "not_configured",
      queues: "not_configured",
      realtime: "not_configured",
      ai: "not_configured",
    },
  });
}
