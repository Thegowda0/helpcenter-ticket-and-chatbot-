export interface Env {
  APP_ENV?: "local" | "staging" | "production";
  LOG_LEVEL?: "debug" | "info" | "warn" | "error";
  ALLOWED_ORIGINS?: string;
  // Cloudflare bindings and secrets are added per environment after resource approval.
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
