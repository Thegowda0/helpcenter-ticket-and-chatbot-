import { describe, expect, it } from "vitest";
import { healthRoute } from "../src/routes/health";

function databaseStub(): D1Database {
  return {
    prepare(sql: string) {
      return {
        first: async () => sql.includes("hc_schema_migrations")
          ? { migration_count: 30, latest_migration: "0030_allow_multiple_historical_handoffs" }
          : { healthy: 1 },
      };
    },
  } as unknown as D1Database;
}

function bucketStub(shouldFail = false): R2Bucket {
  return {
    head: async () => {
      if (shouldFail) throw new Error("R2 unavailable");
      return null;
    },
  } as unknown as R2Bucket;
}

describe("health readiness checks", () => {
  it("reports infrastructure ready only when D1 schema, R2 and queue are configured", async () => {
    const response = await healthRoute(new Request("https://support.test/health"), {
      DB: databaseStub(),
      SUPPORT_ATTACHMENTS: bucketStub(),
      SUPPORT_JOBS: {} as Queue,
      WP_ASSERTION_HMAC_SECRET: "configured-secret",
    });
    const body = await response.json() as {
      ok: boolean;
      status: string;
      checks: {
        d1: string;
        schema: { status: string; migrationCount: number; latestMigration: string | null };
        r2: string;
        queues: string;
        authentication: string;
      };
    };

    expect(body.ok).toBe(true);
    expect(body.status).toBe("infrastructure_ready");
    expect(body.checks.d1).toBe("ok");
    expect(body.checks.schema).toEqual({
      status: "ok",
      migrationCount: 30,
      latestMigration: "0030_allow_multiple_historical_handoffs",
    });
    expect(body.checks.r2).toBe("ok");
    expect(body.checks.queues).toBe("configured");
    expect(body.checks.authentication).toBe("configured");
  });

  it("reports degraded when R2 is unavailable", async () => {
    const response = await healthRoute(new Request("https://support.test/health"), {
      DB: databaseStub(),
      SUPPORT_ATTACHMENTS: bucketStub(true),
      SUPPORT_JOBS: {} as Queue,
    });
    const body = await response.json() as { status: string; checks: { r2: string } };

    expect(body.status).toBe("degraded");
    expect(body.checks.r2).toBe("unavailable");
  });

  it("reports degraded when schema migrations have not been applied", async () => {
    const database = {
      prepare(sql: string) {
        return { first: async () => sql.includes("hc_schema_migrations")
          ? { migration_count: 0, latest_migration: null }
          : { healthy: 1 } };
      },
    } as unknown as D1Database;
    const response = await healthRoute(new Request("https://support.test/health"), {
      DB: database,
      SUPPORT_ATTACHMENTS: bucketStub(),
      SUPPORT_JOBS: {} as Queue,
    });
    const body = await response.json() as { status: string; checks: { schema: { status: string } } };

    expect(body.status).toBe("degraded");
    expect(body.checks.schema.status).toBe("not_applied");
  });
});
