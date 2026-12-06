import { describe, expect, it } from "vitest";
import type { Env } from "../src/env";
import { getIntegrationReadiness } from "../src/support/integration-readiness";

describe("integration readiness diagnostics", () => {
  it("reports missing external integration configuration without exposing secrets", () => {
    const secret = "ably-key-name:ably-super-secret-value";
    const result = getIntegrationReadiness({ ABLY_API_KEY: secret } as Env);
    const realtime = result.integrations.find(item => item.id === "realtime");
    expect(realtime?.state).toBe("ready");
    expect(JSON.stringify(result)).not.toContain(secret);
    expect(JSON.stringify(result)).not.toContain("ably-super-secret-value");
    expect(result.integrations.find(item => item.id === "attachments")?.state).toBe("needs_configuration");
    expect(result.integrations.find(item => item.id === "background_jobs")?.state).toBe("needs_configuration");
    expect(result.overall).toBe("partial");
  });

  it("requires both private R2 storage and scanner service binding", () => {
    const storageOnly = getIntegrationReadiness({ SUPPORT_ATTACHMENTS: {} as R2Bucket } as Env);
    expect(storageOnly.integrations.find(item => item.id === "attachments")?.state).toBe("partial");
    expect(storageOnly.integrations.find(item => item.id === "attachment_storage")?.state).toBe("ready");
    const scannerOnly = getIntegrationReadiness({ ATTACHMENT_SCANNER: {} as Fetcher } as Env);
    expect(scannerOnly.integrations.find(item => item.id === "attachments")?.state).toBe("partial");
    expect(scannerOnly.integrations.find(item => item.id === "attachment_storage")?.state).toBe("needs_configuration");
  });

  it("accepts a complete external AI configuration or native Workers AI binding", () => {
    const external = getIntegrationReadiness({
      AI_API_BASE_URL: "https://ai.example.test/v1",
      AI_API_KEY: "provider-secret",
      AI_MODEL: "model-1"
    } as Env);
    expect(external.integrations.find(item => item.id === "ai")?.state).toBe("ready");
    expect(JSON.stringify(external)).not.toContain("provider-secret");
    const native = getIntegrationReadiness({ AI: {} as NonNullable<Env["AI"]> } as Env);
    expect(native.integrations.find(item => item.id === "ai")?.state).toBe("ready");
  });

  it("requires all VAPID settings for Web Push readiness", () => {
    const partial = getIntegrationReadiness({ WEB_PUSH_VAPID_PUBLIC_KEY: "public" } as Env);
    expect(partial.integrations.find(item => item.id === "web_push")?.state).toBe("needs_configuration");
    const complete = getIntegrationReadiness({
      WEB_PUSH_VAPID_PUBLIC_KEY: "public",
      WEB_PUSH_VAPID_PRIVATE_KEY: "vapid-secret-value-xyz",
      WEB_PUSH_SUBJECT: "mailto:ops@example.test"
    } as Env);
    expect(complete.integrations.find(item => item.id === "web_push")?.state).toBe("ready");
    expect(JSON.stringify(complete)).not.toContain("vapid-secret-value-xyz");
  });

  it("reports every integration and a timestamp", () => {
    const result = getIntegrationReadiness({} as Env);
    expect(result.checkedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    expect(result.integrations.map(item => item.id)).toEqual([
      "database", "realtime", "attachments", "attachment_storage", "background_jobs", "ai", "web_push"
    ]);
    expect(result.integrations.every(item => item.detail.length > 0)).toBe(true);
  });
});
