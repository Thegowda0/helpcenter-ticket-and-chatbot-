export interface Env {
  APP_ENV?: "local" | "staging" | "production";
  LOG_LEVEL?: "debug" | "info" | "warn" | "error";
  ALLOWED_ORIGINS?: string;
  DB?: D1Database;
  // R2, Queues, realtime and secrets are added after resource inventory and approval.
}

export function getAppEnvironment(env: Env): "local" | "staging" | "production" {
  return env.APP_ENV ?? "local";
}

export function getAllowedOrigins(env: Env): Set<string> {
  return new Set(
    (env.ALLOWED_ORIGINS ?? "")
      .split(",")
      .map((origin) => origin.trim())
      .filter(Boolean),
  );
}
