import { describe, expect, it } from "vitest";
import { handleRequest } from "../src/app";

const env = {};

describe("Worker HTTP foundation", () => {
  it("returns a liveness response without claiming integrations are connected", async () => {
    const response = await handleRequest(new Request("https://support.test/health"), env);
    const body = await response.json() as {
      ok: boolean;
      checks: Record<string, string>;
    };

    expect(response.status).toBe(200);
    expect(body.ok).toBe(true);
    expect(body.checks.d1).toBe("not_configured");
    expect(body.checks.r2).toBe("not_configured");
    expect(body.checks.realtime).toBe("not_configured");
  });

  it("does not pretend unimplemented business APIs work", async () => {
    const response = await handleRequest(
      new Request("https://support.test/v1/tickets"),
      env,
    );

    expect(response.status).toBe(501);
    expect(await response.json()).toMatchObject({ error: "not_implemented" });
  });

  it("returns 404 for unknown paths", async () => {
    const response = await handleRequest(new Request("https://support.test/unknown"), env);
    expect(response.status).toBe(404);
  });
});
