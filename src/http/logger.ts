import type { Env } from "../env";

type LogLevel = "debug" | "info" | "warn" | "error";
const PRIORITY: Record<LogLevel, number> = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
};

export function log(
  env: Env,
  level: LogLevel,
  event: string,
  fields: Record<string, unknown> = {},
): void {
  const configured = env.LOG_LEVEL ?? "info";
  if (PRIORITY[level] < PRIORITY[configured]) return;

  // Do not pass request bodies, credentials, tokens, or customer content here.
  const record = JSON.stringify({
    timestamp: new Date().toISOString(),
    level,
    service: "helpcenter-support-api",
    event,
    ...fields,
  });

  if (level === "error") console.error(record);
  else if (level === "warn") console.warn(record);
  else console.log(record);
}
