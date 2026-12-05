import { describe, expect, it, vi } from "vitest";
import { handleScannerRequest } from "./src/index";

const bytes = new TextEncoder().encode("scanner test fixture");
async function hash(data: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", data);
  return [...new Uint8Array(digest)].map((v) => v.toString(16).padStart(2, "0")).join("");
}
function request(data: Uint8Array, overrides: Record<string, string> = {}) {
  return new Request("https://internal/v1/scan", {
    method: "POST",
    headers: {
      "Content-Type": "image/png",
      "X-Attachment-Id": "att_test_01",
      "X-Content-Length": String(data.byteLength),
      "X-Content-SHA256": overrides["X-Content-SHA256"] ?? "0".repeat(64),
    },
    body: data,
  });
}

describe("private attachment scanner Worker", () => {
  it("rejects a bad digest before forwarding to the gateway", async () => {
    const fetcher = vi.spyOn(globalThis, "fetch");
    const response = await handleScannerRequest(request(bytes), {
      CLAMAV_GATEWAY_URL: "https://scanner.example.test",
      SCANNER_GATEWAY_TOKEN: "secret",
    });
    expect(response.status).toBe(400);
    expect(fetcher).not.toHaveBeenCalled();
    fetcher.mockRestore();
  });

  it("forwards verified bytes with the gateway secret and validates the verdict digest", async () => {
    const digest = await hash(bytes);
    const fetcher = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      Response.json({ verdict: "clean", sha256: digest }),
    );
    const response = await handleScannerRequest(request(bytes, { "X-Content-SHA256": digest }), {
      CLAMAV_GATEWAY_URL: "https://scanner.example.test/base",
      SCANNER_GATEWAY_TOKEN: "secret",
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ verdict: "clean", sha256: digest });
    const [url, init] = fetcher.mock.calls[0];
    expect(String(url)).toBe("https://scanner.example.test/v1/scan");
    expect(new Headers(init?.headers).get("Authorization")).toBe("Bearer secret");
    fetcher.mockRestore();
  });

  it("fails closed on a gateway digest mismatch", async () => {
    const digest = await hash(bytes);
    const fetcher = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      Response.json({ verdict: "clean", sha256: "f".repeat(64) }),
    );
    const response = await handleScannerRequest(request(bytes, { "X-Content-SHA256": digest }), {
      CLAMAV_GATEWAY_URL: "https://scanner.example.test",
      SCANNER_GATEWAY_TOKEN: "secret",
    });
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ error: "scanner_invalid_response" });
    fetcher.mockRestore();
  });

  it("refuses non-HTTPS gateway URLs", async () => {
    const digest = await hash(bytes);
    const response = await handleScannerRequest(request(bytes, { "X-Content-SHA256": digest }), {
      CLAMAV_GATEWAY_URL: "http://scanner.example.test",
      SCANNER_GATEWAY_TOKEN: "secret",
    });
    expect(response.status).toBe(503);
  });
});
