import type { Env } from "./env";
import { handleRequest } from "./app";
import { flushSupportOutbox } from "./support/outbox-publisher";

export default {
  fetch(request: Request, env: Env): Promise<Response> {
    return handleRequest(request, env);
  },
  scheduled(_controller: ScheduledController, env: Env, context: ExecutionContext): void {
    context.waitUntil(flushSupportOutbox(env).catch((error) => {
      console.error("support_outbox.flush_failed", error instanceof Error ? error.message : "unknown_error");
    }));
  },
} satisfies ExportedHandler<Env>;
