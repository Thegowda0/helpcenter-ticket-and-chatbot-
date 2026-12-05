import { describe, expect, it, vi } from "vitest";
import { createOpenAiCompatibleGenerator, isAiProviderConfigured } from "../src/support/ai-provider";

describe("OpenAI-compatible AI provider adapter", () => {
  it("requires explicit provider configuration and HTTPS endpoint", () => {
    expect(isAiProviderConfigured({})).toBe(false);
    expect(isAiProviderConfigured({ AI_API_BASE_URL: "https://api.example.com/v1/chat/completions", AI_API_KEY: "secret", AI_MODEL: "model-1" })).toBe(true);
    expect(() => createOpenAiCompatibleGenerator({
      endpoint: "http://127.0.0.1/private", apiKey: "secret", model: "model-1",
    })).toThrow();
  });

  it("sends credentials only in the server-side authorization header and parses the generated answer", async () => {
    const fetcher = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      expect(new Headers(init?.headers).get("authorization")).toBe("Bearer server-secret");
      return new Response(JSON.stringify({ choices: [{ message: { content: "Hello from support." } }] }), { status: 200 });
    });
    const generator = createOpenAiCompatibleGenerator({
      endpoint: "https://provider.example/v1/chat/completions", apiKey: "server-secret", model: "support-model",
    }, fetcher as typeof fetch);
    await expect(generator.generate([{ role: "user", content: "Hi" }])).resolves.toBe("Hello from support.");
    expect(fetcher).toHaveBeenCalledOnce();
  });

  it("maps rate limiting and malformed provider responses to safe error codes", async () => {
    const rateLimited = createOpenAiCompatibleGenerator({
      endpoint: "https://provider.example/chat", apiKey: "secret", model: "m",
    }, vi.fn(async () => new Response("", { status: 429 })) as typeof fetch);
    await expect(rateLimited.generate([])).rejects.toMatchObject({ code: "provider_rate_limited" });
    const malformed = createOpenAiCompatibleGenerator({
      endpoint: "https://provider.example/chat", apiKey: "secret", model: "m",
    }, vi.fn(async () => new Response(JSON.stringify({ choices: [] }), { status: 200 })) as typeof fetch);
    await expect(malformed.generate([])).rejects.toMatchObject({ code: "provider_invalid_response" });
  });
});
