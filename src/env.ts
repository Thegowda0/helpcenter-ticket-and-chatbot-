import type { WorkersAiBinding } from "./support/ai-provider";

export interface SupportEmailBinding {
  send(message: {
    from: string;
    to: string;
    subject: string;
    text: string;
    html: string;
  }): Promise<{ messageId?: string }>;
}

export interface Env {
  /** Native Cloudflare Workers AI binding used by the default support assistant. */
  AI?: WorkersAiBinding;
  APP_ENV?: "local" | "staging" | "production";
  LOG_LEVEL?: "debug" | "info" | "warn" | "error";
  ALLOWED_ORIGINS?: string;
  DB?: D1Database;
  /** Staging and production background-job queue producer. */
  SUPPORT_JOBS?: Queue;
  /** Cloudflare Email Service binding used for guest ticket access codes. */
  SUPPORT_EMAIL?: SupportEmailBinding;
  /** SMTP2GO API key; keep in a Worker secret, never in source control. */
  SMTP2GO_API_KEY?: string;
  /** Optional SMTP2GO region base URL; defaults to the global v3 endpoint. */
  SMTP2GO_API_BASE_URL?: string;
  /** Verified sender address onboarded with Cloudflare Email Service. */
  SUPPORT_EMAIL_FROM?: string;
  /** Private R2 bucket used for support attachments; never expose objects publicly. */
  SUPPORT_ATTACHMENTS?: R2Bucket;
  /** Private service binding to the attachment-scanner Worker; no public route. */
  ATTACHMENT_SCANNER?: Fetcher;
  /** Server-only HMAC key; configure as a Worker secret, never in wrangler.toml. */
  WP_ASSERTION_HMAC_SECRET?: string;
  WP_ASSERTION_ISSUER?: string;
  WP_ASSERTION_AUDIENCE?: string;
  /** HTTPS WordPress/OIDC bridge login URL; its callback must return the signed assertion fragment. */
  STAFF_SSO_LOGIN_URL?: string;
  SUPPORT_SESSION_TTL_SECONDS?: string;
  /** Maximum time a customer live-chat request may wait before expiring (60–86400 seconds; default 900). */
  LIVE_CHAT_QUEUE_TIMEOUT_SECONDS?: string;
  /** Ably REST API key (name:secret), stored as a Worker secret. */
  ABLY_API_KEY?: string;
  /** VAPID public key (base64url uncompressed P-256 point) for browser push. */
  WEB_PUSH_VAPID_PUBLIC_KEY?: string;
  /** VAPID private key (base64url 32-byte P-256 scalar), stored as a Worker secret. */
  WEB_PUSH_VAPID_PRIVATE_KEY?: string;
  /** Contact URI included in VAPID JWTs. */
  WEB_PUSH_SUBJECT?: string;
  /** HTTPS OpenAI-compatible endpoint; configure explicitly, never expose to browser. */
  AI_API_BASE_URL?: string;
  /** Provider credential stored only as a Worker secret. */
  AI_API_KEY?: string;
  /** Model identifier selected by the operator. */
  AI_MODEL?: string;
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
