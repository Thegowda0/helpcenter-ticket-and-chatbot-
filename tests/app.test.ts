import { describe, expect, it } from "vitest";
import { handleRequest } from "../src/app";
import { readJson } from "../src/http/body";
import { HttpError } from "../src/http/errors";

const env = { APP_ENV: "local" as const };

describe("Worker HTTP foundation", () => {
  it("returns liveness without claiming integrations are connected", async () => {
    const response = await handleRequest(new Request("https://support.test/health"), env);
    const body = await response.json() as { ok: boolean; status: string; checks: { d1: string; r2: string; queues: string } };
    expect(response.status).toBe(200);
    expect(body.ok).toBe(true);
    expect(body.status).toBe("degraded");
    expect(body.checks.d1).toBe("not_configured");
    expect(body.checks.r2).toBe("not_configured");
    expect(body.checks.queues).toBe("not_configured");
    expect(response.headers.get("x-request-id")).toBeTruthy();
    expect(response.headers.get("x-frame-options")).toBe("DENY");
  });

  it("requires authentication for a known support API route", async () => {
    const response = await handleRequest(new Request("https://support.test/v1/tickets"), env);
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ error: "database_not_configured" });
  });

  it("returns 404 for an unknown versioned API path", async () => {
    const response = await handleRequest(new Request("https://support.test/v1/not-implemented"), env);
    expect(response.status).toBe(404);
    expect(await response.json()).toMatchObject({ error: "not_found" });
  });

  it("returns 404 for unknown paths", async () => {
    const response = await handleRequest(new Request("https://support.test/unknown"), env);
    expect(response.status).toBe(404);
  });

  it("rejects unsupported methods on health", async () => {
    const response = await handleRequest(new Request("https://support.test/health", { method: "POST" }), env);
    expect(response.status).toBe(405);
  });

  it("rejects browser origins unless explicitly allowed", async () => {
    const response = await handleRequest(new Request("https://support.test/health", {
      headers: { Origin: "https://attacker.test" },
    }), env);
    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ error: "origin_not_allowed" });
  });

  it("allows configured origins and adds CORS headers", async () => {
    const response = await handleRequest(new Request("https://support.test/health", {
      headers: { Origin: "https://shop.example" },
    }), { ALLOWED_ORIGINS: "https://shop.example" });
    expect(response.status).toBe(200);
    expect(response.headers.get("access-control-allow-origin")).toBe("https://shop.example");
  });
});

describe("JSON request parsing", () => {
  it("parses JSON request bodies", async () => {
    const request = new Request("https://support.test", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ hello: "world" }),
    });
    await expect(readJson<{ hello: string }>(request)).resolves.toEqual({ hello: "world" });
  });

  it("rejects wrong content type", async () => {
    const request = new Request("https://support.test", { method: "POST", body: "{}" });
    await expect(readJson(request)).rejects.toBeInstanceOf(HttpError);
  });

  it("rejects invalid JSON", async () => {
    const request = new Request("https://support.test", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{",
    });
    await expect(readJson(request)).rejects.toMatchObject({ code: "invalid_json" });
  });

  it("rejects oversized JSON", async () => {
    const request = new Request("https://support.test", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ value: "x".repeat(100) }),
    });
    await expect(readJson(request, 20)).rejects.toMatchObject({ code: "payload_too_large" });
  });
});
