import type { Env } from "../env";
import { parseAblyApiKey } from "../realtime/ably";

export type IntegrationState = "ready" | "needs_configuration" | "partial";

export interface IntegrationCheck {
  id: string;
  label: string;
  state: IntegrationState;
  detail: string;
  action: string | null;
}

/**
 * Reports configuration presence only. Never returns secret values, endpoints,
 * binding identifiers, or credentials. "ready" means configured, not that an
 * external provider has just passed a live network probe.
 */
export function getIntegrationReadiness(env: Env): {
  overall: IntegrationState;
  checkedAt: string;
  integrations: IntegrationCheck[];
} {
  const ably = parseAblyApiKey(env.ABLY_API_KEY);
  const scannerStorage = Boolean(env.SUPPORT_ATTACHMENTS);
  const scannerService = Boolean(env.ATTACHMENT_SCANNER);
  const scannerState: IntegrationState = scannerStorage && scannerService
    ? "ready" : scannerStorage || scannerService ? "partial" : "needs_configuration";
  const integrations: IntegrationCheck[] = [
    {
      id: "database", label: "D1 database", state: env.DB ? "ready" : "needs_configuration",
      detail: env.DB ? "Database binding is available." : "Database binding is missing.",
      action: env.DB ? null : "Configure the DB D1 binding."
    },
    {
      id: "realtime", label: "Ably real-time messaging",
      state: ably ? "ready" : "needs_configuration",
      detail: ably ? "Server-side Ably API key is configured. Token auth and event publishing are enabled." : "Ably API key is not configured. Customer and agent clients will use polling fallback.",
      action: ably ? null : "Set ABLY_API_KEY as a Worker secret in name:secret format."
    },
    {
      id: "attachments", label: "Private attachment malware scanning",
      state: scannerState,
      detail: scannerState === "ready" ? "Private scanner service and R2 storage bindings are available; uploads remain quarantined until a clean verdict." :
        scannerState === "partial" ? "Only part of the private scanner integration is bound." :
          "The private scanner service binding is not configured. Attachments remain unavailable until a clean scan can be completed.",
      action: scannerState === "ready" ? null : "Deploy the private attachment-scanner Worker, configure its ClamAV gateway and bind ATTACHMENT_SCANNER."
    },
    {
      id: "attachment_storage", label: "Private R2 attachment storage",
      state: scannerStorage ? "ready" : "needs_configuration",
      detail: scannerStorage ? "Private R2 storage binding is available." : "R2 storage binding is missing.",
      action: scannerStorage ? null : "Configure the SUPPORT_ATTACHMENTS R2 binding."
    },
    {
      id: "background_jobs", label: "Background job queue",
      state: env.SUPPORT_JOBS ? "ready" : "needs_configuration",
      detail: env.SUPPORT_JOBS ? "Queue producer binding is available; scheduled processing remains the recovery path." : "Queue producer binding is missing.",
      action: env.SUPPORT_JOBS ? null : "Configure the SUPPORT_JOBS queue producer binding."
    },
    {
      id: "ai", label: "AI response generation",
      state: env.AI || (env.AI_API_BASE_URL && env.AI_API_KEY && env.AI_MODEL) ? "ready" : "needs_configuration",
      detail: env.AI || (env.AI_API_BASE_URL && env.AI_API_KEY && env.AI_MODEL) ? "An AI provider binding or complete external provider configuration is available." : "No complete AI provider configuration is available.",
      action: env.AI || (env.AI_API_BASE_URL && env.AI_API_KEY && env.AI_MODEL) ? null : "Configure Workers AI or AI_API_BASE_URL, AI_API_KEY and AI_MODEL."
    },
    {
      id: "web_push", label: "Web Push notifications",
      state: env.WEB_PUSH_VAPID_PUBLIC_KEY && env.WEB_PUSH_VAPID_PRIVATE_KEY && env.WEB_PUSH_SUBJECT ? "ready" : "needs_configuration",
      detail: env.WEB_PUSH_VAPID_PUBLIC_KEY && env.WEB_PUSH_VAPID_PRIVATE_KEY && env.WEB_PUSH_SUBJECT ? "VAPID public key, private key and subject are configured." : "One or more VAPID settings are missing.",
      action: env.WEB_PUSH_VAPID_PUBLIC_KEY && env.WEB_PUSH_VAPID_PRIVATE_KEY && env.WEB_PUSH_SUBJECT ? null : "Configure the VAPID public key, private key secret and subject."
    }
  ];
  const overall: IntegrationState = integrations.every(item => item.state === "ready") ? "ready" :
    integrations.some(item => item.state === "ready") ? "partial" : "needs_configuration";
  return { overall, checkedAt: new Date().toISOString(), integrations };
}
