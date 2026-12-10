import { describe, expect, it, vi, afterEach } from "vitest";
import scanner from "../src/support/attachment-scanner-service";
import type { Env } from "../src/env";

afterEach(() => vi.unstubAllGlobals());

describe("private attachment scanner service", () => {
  const bytes = new TextEncoder().encode("scanner fixture");
  const hash = "c5b29f7e0e3c2f7c7e95d89d1f2a0c9a7e8f8a9d1e2f3c4b5a69788776655443";

  async function request(contentHash: string) {
    return new Request("https://internal/v1/scan", {
      method: "POST",
      headers: { "X-Content-Length": String(bytes.length), "X-Content-SHA256": contentHash, "X-Attachment-Id": "att_123", "Content-Type": "text/plain" },
      body: bytes,
    });
  }

  it("rejects a mismatched content hash before contacting the gateway", async () => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    const env = { CLAMAV_GATEWAY_URL: "https://scanner.example/v1/scan", CLAMAV_GATEWAY_TOKEN: "secret" } as unknown as Env;
    const response = await scanner.fetch(await request(hash), env);
    expect(response.status).toBe(400);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("accepts only a gateway verdict bound to the same SHA-256", async () => {
    const actualHash = [...new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))].map((b) => b.toString(16).padStart(2, "0")).join("");
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ verdict: "clean", sha256: actualHash }), { status: 200 })));
    const env = { CLAMAV_GATEWAY_URL: "https://scanner.example/v1/scan", CLAMAV_GATEWAY_TOKEN: "secret" } as unknown as Env;
    const response = await scanner.fetch(await request(actualHash), env);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ verdict: "clean", sha256: actualHash });
  });

  it("rejects non-HTTPS gateway configuration", async () => {
    const env = { CLAMAV_GATEWAY_URL: "http://scanner.example/scan", CLAMAV_GATEWAY_TOKEN: "secret" } as unknown as Env;
    const response = await scanner.fetch(await request(hash), env);
    expect(response.status).toBe(503);
  });
});
