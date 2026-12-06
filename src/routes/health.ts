import type { Env } from "../env";
import { checkDatabase } from "../db/health";
import { jsonResponse } from "../http/json";

type IntegrationState = "ok" | "configured" | "not_configured" | "unavailable";

async function checkSchema(database?: D1Database): Promise<{
  status: "ok" | "not_configured" | "not_applied" | "unavailable";
  migrationCount: number;
  latestMigration: string | null;
}> {
  if (!database) {
    return { status: "not_configured", migrationCount: 0, latestMigration: null };
  }
  try {
    const row = await database.prepare(
      "SELECT COUNT(*) AS migration_count, MAX(id) AS latest_migration FROM hc_schema_migrations",
    ).first<{ migration_count: number; latest_migration: string | null }>();
    const migrationCount = Number(row?.migration_count ?? 0);
    const latestMigration = row?.latest_migration ?? null;
    return {
      status: migrationCount > 0 && latestMigration ? "ok" : "not_applied",
      migrationCount,
      latestMigration,
    };
  } catch {
    return { status: "unavailable", migrationCount: 0, latestMigration: null };
  }
}

async function checkAttachmentBucket(bucket?: R2Bucket): Promise<IntegrationState> {
  if (!bucket) return "not_configured";
  try {
    // A HEAD for a reserved, non-existent key verifies the bucket binding without writing data.
    await bucket.head("__helpcenter_health_probe__/never-created");
    return "ok";
  } catch {
    return "unavailable";
  }
}

export async function healthRoute(_request: Request, env: Env): Promise<Response> {
  const [database, schema, attachments] = await Promise.all([
    checkDatabase(env.DB),
    checkSchema(env.DB),
    checkAttachmentBucket(env.SUPPORT_ATTACHMENTS),
  ]);
  const queues: IntegrationState = env.SUPPORT_JOBS ? "configured" : "not_configured";
  const infrastructureReady =
    database === "ok" && schema.status === "ok" &&
    attachments === "ok" && queues === "configured";

  return jsonResponse({
    ok: true,
    service: "helpcenter-support-api",
    status: infrastructureReady ? "infrastructure_ready" : "degraded",
    checks: {
      worker: "ok",
      d1: database,
      schema,
      r2: attachments,
      queues,
      authentication: env.WP_ASSERTION_HMAC_SECRET ? "configured" : "not_configured",
      attachment_scanner: env.ATTACHMENT_SCANNER ? "configured" : "not_configured",
      realtime: env.ABLY_API_KEY ? "configured" : "not_configured",
      ai: env.AI || (env.AI_API_BASE_URL && env.AI_API_KEY) ? "configured" : "not_configured",
      web_push: env.WEB_PUSH_VAPID_PUBLIC_KEY && env.WEB_PUSH_VAPID_PRIVATE_KEY && env.WEB_PUSH_SUBJECT
        ? "configured"
        : "not_configured",
    },
  });
}
