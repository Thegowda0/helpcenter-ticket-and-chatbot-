import type { Env } from "./env";
import { jsonResponse } from "./http/json";
import { healthRoute } from "./routes/health";

export async function handleRequest(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);

  if (request.method === "GET" && url.pathname === "/health") {
    return healthRoute(request, env);
  }

  if (url.pathname.startsWith("/v1/")) {
    return jsonResponse(
      {
        error: "not_implemented",
        message: "This API endpoint has not been implemented yet.",
      },
      { status: 501 },
    );
  }

  return jsonResponse({ error: "not_found" }, { status: 404 });
}
