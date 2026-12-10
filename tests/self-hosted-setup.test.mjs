import { describe, expect, it } from "vitest";
import { buildWranglerConfig, permissionFor } from "../scripts/provision-self-hosted.mjs";

describe("self-hosted Worker configuration", () => {
  const input = {
    workerName: "helpcenter-store-a1b2c3",
    d1Name: "hc_store_a1b2c3",
    r2Name: "hc-store-a1b2c3-attachments",
    queueName: "hc-store-a1b2c3-jobs",
    d1Id: "12345678-1234-1234-1234-123456789abc",
    workersSubdomain: "shop-support-123456",
    wordpressUrl: "https://shop.example.com/",
    vapidPublicKey: "A".repeat(87),
    webPushSubject: "mailto:admin@shop.example.com",
  };

  it("builds an account-independent Wrangler config with only supplied resource identifiers", () => {
    const { config, workerUrl, wpOrigin } = buildWranglerConfig(input);
    expect(workerUrl).toBe("https://helpcenter-store-a1b2c3.shop-support-123456.workers.dev");
    expect(wpOrigin).toBe("https://shop.example.com");
    expect(config.name).toBe(input.workerName);
    expect(config.d1_databases).toEqual([{
      binding: "DB", database_name: input.d1Name, database_id: input.d1Id,
    }]);
    expect(config.r2_buckets).toEqual([{
      binding: "SUPPORT_ATTACHMENTS", bucket_name: input.r2Name,
    }]);
    expect(config.queues.producers).toEqual([{
      binding: "SUPPORT_JOBS", queue: input.queueName,
    }]);
    expect(config.vars.APP_ENV).toBe("production");
    expect(config.ai).toEqual({ binding: "AI" });
    expect(config.vars.AI_MODEL).toBe("@cf/meta/llama-3.1-8b-instruct");
    expect(config.vars.WP_ASSERTION_ISSUER).toBe("wordpress:shop.example.com");
    expect(config.vars.WP_COMMERCE_API_URL).toBe("https://shop.example.com/wp-json/hc-support/v1/customer/orders");
    expect(config.vars.ALLOWED_ORIGINS).toBe(workerUrl);
    expect(config.vars.WEB_PUSH_VAPID_PUBLIC_KEY).toBe(input.vapidPublicKey);
    expect(config.vars.WEB_PUSH_SUBJECT).toBe(input.webPushSubject);
    expect(config.assets.directory).toBe("./public");
    expect(config.triggers.crons).toContain("* * * * *");
    expect(config.observability.enabled).toBe(true);
  });

  it("rejects malformed resource names and database identifiers", () => {
    expect(() => buildWranglerConfig({ ...input, workerName: "Bad Worker" })).toThrow();
    expect(() => buildWranglerConfig({ ...input, d1Id: "not-a-database-id" })).toThrow();
    expect(() => buildWranglerConfig({ ...input, r2Name: "UpperCase" })).toThrow();
    expect(() => buildWranglerConfig({ ...input, r2Name: "invalid_bucket" })).toThrow();
    expect(() => buildWranglerConfig({ ...input, vapidPublicKey: "bad" })).toThrow();
    expect(() => buildWranglerConfig({ ...input, webPushSubject: "https://shop.example.com" })).toThrow();
    expect(() => buildWranglerConfig({ ...input, d1Name: "d".repeat(33) })).toThrow();
  });

  it("preserves a WordPress subdirectory when building the signed commerce endpoint", () => {
    const { config } = buildWranglerConfig({ ...input, wordpressUrl: "https://shop.example.com/store/" });
    expect(config.vars.WP_COMMERCE_API_URL).toBe("https://shop.example.com/store/wp-json/hc-support/v1/customer/orders");
  });

  it("rejects non-HTTPS or invalid WordPress base URLs", () => {
    expect(() => buildWranglerConfig({ ...input, wordpressUrl: "javascript:alert(1)" })).toThrow();
  });
});


describe("Cloudflare resource permission diagnostics", () => {
  it("reports the exact write permission required for each provisioned resource", () => {
    expect(permissionFor("POST", "/accounts/a/d1/database")).toBe("D1: Write");
    expect(permissionFor("POST", "/accounts/a/r2/buckets")).toBe("Workers R2 Storage: Write");
    expect(permissionFor("POST", "/accounts/a/queues")).toBe("Queues: Write (or Workers Admin)");
    expect(permissionFor("PUT", "/accounts/a/workers/subdomain")).toBe("Workers Scripts: Write (or Workers Admin)");
    expect(permissionFor("GET", "/accounts/a/workers/scripts")).toBe("Workers Scripts: Write (or Workers Admin)");
  });
});
