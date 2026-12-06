import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const API = "https://api.cloudflare.com/client/v4";

function required(name) {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`Missing required setup value: ${name}`);
  return value;
}

function validateWorkerName(value) {
  if (typeof value !== "string" || !/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(value)) {
    throw new Error("Invalid Worker name. Use 3–63 lowercase letters, numbers or hyphens.");
  }
  return value;
}

function validateD1Name(value) {
  if (typeof value !== "string" || value.length > 32 || !/^[a-zA-Z0-9][a-zA-Z0-9_-]*$/.test(value)) {
    throw new Error("Invalid D1 database name.");
  }
  return value;
}

function validateR2Name(value) {
  if (typeof value !== "string" || value.length < 3 || value.length > 63 || !/^[a-z0-9][a-z0-9-]*[a-z0-9]$/.test(value)) {
    throw new Error("Invalid R2 bucket name. Use 3–63 lowercase letters, numbers or hyphens.");
  }
  return value;
}

function validateQueueName(value) {
  if (typeof value !== "string" || value.length > 64 || !/^[a-zA-Z0-9_-]+$/.test(value)) {
    throw new Error("Invalid Queue name.");
  }
  return value;
}

function validateSubdomain(value) {
  if (typeof value !== "string" || !/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(value)) {
    throw new Error("Invalid workers.dev subdomain.");
  }
  return value;
}

async function cloudflareRequest(token, method, route, body) {
  const response = await fetch(API + route, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: "application/json",
      ...(body ? { "Content-Type": "application/json" } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok || payload.success !== true) {
    const messages = Array.isArray(payload.errors)
      ? payload.errors.map((item) => item.message).filter(Boolean).join("; ")
      : "";
    throw new Error(`Cloudflare ${method} ${route} failed (HTTP ${response.status})${messages ? ": " + messages : ""}`);
  }
  return payload.result;
}

async function ensureD1(token, accountId, name) {
  const query = new URLSearchParams({ name, per_page: "100" });
  const found = await cloudflareRequest(token, "GET", `/accounts/${accountId}/d1/database?${query}`);
  const existing = Array.isArray(found) ? found.find((item) => item.name === name) : null;
  if (existing?.uuid) return { id: existing.uuid, created: false };
  const created = await cloudflareRequest(token, "POST", `/accounts/${accountId}/d1/database`, { name });
  if (!created?.uuid) throw new Error("Cloudflare created the D1 database but did not return its ID.");
  return { id: created.uuid, created: true };
}

async function ensureR2(token, accountId, name) {
  const query = new URLSearchParams({ name_contains: name, per_page: "100" });
  const found = await cloudflareRequest(token, "GET", `/accounts/${accountId}/r2/buckets?${query}`);
  const buckets = Array.isArray(found?.buckets) ? found.buckets : [];
  const existing = buckets.find((item) => item.name === name);
  if (existing) return { name, created: false };
  await cloudflareRequest(token, "POST", `/accounts/${accountId}/r2/buckets`, { name });
  return { name, created: true };
}

async function ensureQueue(token, accountId, name) {
  let page = 1;
  let existing = null;
  while (page <= 20) {
    const query = new URLSearchParams({ page: String(page), per_page: "100" });
    const result = await cloudflareRequest(token, "GET", `/accounts/${accountId}/queues?${query}`);
    const queues = Array.isArray(result) ? result : [];
    existing = queues.find((item) => item.queue_name === name) || null;
    if (existing || queues.length < 100) break;
    page += 1;
  }
  if (existing) return { name, id: existing.queue_id ?? null, created: false };
  const created = await cloudflareRequest(token, "POST", `/accounts/${accountId}/queues`, {
    queue_name: name,
    settings: { message_retention_period: 86400 },
  });
  return { name, id: created?.queue_id ?? null, created: true };
}

async function ensureWorkersSubdomain(token, accountId, requestedSubdomain) {
  try {
    const current = await cloudflareRequest(token, "GET", `/accounts/${accountId}/workers/subdomain`);
    if (current?.subdomain) return current.subdomain;
  } catch {
    // A missing workers.dev subdomain is created below. Permission errors are
    // surfaced by the create request rather than silently ignored.
  }
  const created = await cloudflareRequest(token, "PUT", `/accounts/${accountId}/workers/subdomain`, {
    subdomain: requestedSubdomain,
  });
  if (!created?.subdomain) throw new Error("Cloudflare did not return the workers.dev subdomain.");
  return created.subdomain;
}

export function buildWranglerConfig(input) {
  const workerName = validateWorkerName(input.workerName);
  const d1Name = validateD1Name(input.d1Name);
  const r2Name = validateR2Name(input.r2Name);
  const queueName = validateQueueName(input.queueName);
  const workersSubdomain = validateSubdomain(input.workersSubdomain);
  if (!/^[A-Za-z0-9_-]{87}$/.test(input.vapidPublicKey)) throw new Error("Invalid Web Push public key.");
  const contactEmail = typeof input.webPushSubject === "string" && input.webPushSubject.startsWith("mailto:")
    ? input.webPushSubject.slice(7)
    : "";
  if (!contactEmail.includes("@") || contactEmail.includes(" ") || contactEmail.startsWith("@") || contactEmail.endsWith("@")) {
    throw new Error("Invalid Web Push contact URI.");
  }
  if (!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(input.d1Id)) {
    throw new Error("Invalid D1 database ID.");
  }
  const workerUrl = `https://${workerName}.${workersSubdomain}.workers.dev`;
  const wordpress = new URL(input.wordpressUrl);
  if (wordpress.protocol !== "https:" || wordpress.username || wordpress.password || wordpress.search || wordpress.hash) {
    throw new Error("WordPress must be configured with a clean HTTPS site URL.");
  }
  const wpOrigin = wordpress.origin;
  const wpHost = wordpress.hostname.toLowerCase();
  if (!/^[a-z0-9.-]+$/.test(wpHost) || wpHost.startsWith(".") || wpHost.endsWith(".")) {
    throw new Error("Invalid WordPress host name.");
  }
  const config = {
    "$schema": "node_modules/wrangler/config-schema.json",
    name: workerName,
    main: "src/index.ts",
    compatibility_date: new Date().toISOString().slice(0, 10),
    workers_dev: true,
    observability: {
      enabled: true,
      logs: { enabled: true, invocation_logs: true },
      traces: { enabled: true, head_sampling_rate: 0.1 },
    },
    assets: {
      directory: "./public",
      binding: "ASSETS",
      run_worker_first: ["/v1/*", "/health"],
      not_found_handling: "single-page-application",
    },
    triggers: { crons: ["* * * * *"] },
    ai: { binding: "AI" },
    vars: {
      APP_ENV: "production",
      LOG_LEVEL: "info",
      ALLOWED_ORIGINS: workerUrl,
      WP_ASSERTION_ISSUER: `wordpress:${wpHost}`,
      WP_ASSERTION_AUDIENCE: "helpcenter-support-api",
      SUPPORT_SESSION_TTL_SECONDS: "3600",
      LIVE_CHAT_QUEUE_TIMEOUT_SECONDS: "900",
      AI_MODEL: "@cf/meta/llama-3.1-8b-instruct",
      WEB_PUSH_VAPID_PUBLIC_KEY: input.vapidPublicKey,
      WEB_PUSH_SUBJECT: input.webPushSubject,
    },
    d1_databases: [{
      binding: "DB",
      database_name: d1Name,
      database_id: input.d1Id,
    }],
    r2_buckets: [{
      binding: "SUPPORT_ATTACHMENTS",
      bucket_name: r2Name,
    }],
    queues: {
      producers: [{ binding: "SUPPORT_JOBS", queue: queueName }],
    },
  };
  return { config, workerUrl, wpOrigin };
}

export async function provisionSelfHosted() {
  const token = required("CLOUDFLARE_API_TOKEN");
  const accountId = required("CLOUDFLARE_ACCOUNT_ID");
  if (!/^[a-f0-9]{32}$/i.test(accountId)) throw new Error("CLOUDFLARE_ACCOUNT_ID must be a 32-character hex ID.");

  const workerName = validateWorkerName(required("HC_WORKER_NAME"));
  const d1Name = validateD1Name(required("HC_D1_NAME"));
  const r2Name = validateR2Name(required("HC_R2_BUCKET_NAME"));
  const queueName = validateQueueName(required("HC_QUEUE_NAME"));
  const requestedSubdomain = validateSubdomain(required("HC_WORKER_SUBDOMAIN"));
  const wordpressUrl = required("HC_WORDPRESS_URL");
  const vapidPublicKey = required("HC_WEB_PUSH_VAPID_PUBLIC_KEY");
  const webPushSubject = required("HC_WEB_PUSH_SUBJECT");
  if (!/^[A-Za-z0-9_-]{87}$/.test(vapidPublicKey)) throw new Error("Invalid generated Web Push public key.");
  const contactEmail = webPushSubject.startsWith("mailto:") ? webPushSubject.slice(7) : "";
  if (!contactEmail.includes("@") || contactEmail.includes(" ") || contactEmail.startsWith("@") || contactEmail.endsWith("@")) {
    throw new Error("Invalid Web Push contact URI.");
  }

  const d1 = await ensureD1(token, accountId, d1Name);
  const r2 = await ensureR2(token, accountId, r2Name);
  const queue = await ensureQueue(token, accountId, queueName);
  const workersSubdomain = await ensureWorkersSubdomain(token, accountId, requestedSubdomain);
  const { config, workerUrl, wpOrigin } = buildWranglerConfig({
    workerName, d1Name, r2Name, queueName, d1Id: d1.id, workersSubdomain, wordpressUrl,
    vapidPublicKey, webPushSubject,
  });

  await fs.writeFile(
    path.resolve("wrangler.self-hosted.generated.jsonc"),
    JSON.stringify(config, null, 2) + "\n",
    { mode: 0o600 },
  );

  const output = {
    workerName,
    workerUrl,
    workersSubdomain,
    accountId,
    d1: { name: d1Name, id: d1.id, created: d1.created },
    r2: { name: r2Name, created: r2.created },
    queue: { name: queueName, id: queue.id, created: queue.created },
    wordpressOrigin: wpOrigin,
    generatedAt: new Date().toISOString(),
  };
  await fs.writeFile(path.resolve(".hc-self-hosted-setup.json"), JSON.stringify(output, null, 2) + "\n", { mode: 0o600 });

  if (process.env.GITHUB_OUTPUT) {
    await fs.appendFile(process.env.GITHUB_OUTPUT, `worker_url=${workerUrl}\nworker_name=${workerName}\n`);
  }
  console.log(JSON.stringify({
    workerUrl,
    workerName,
    d1: { name: d1Name, created: d1.created },
    r2: { name: r2Name, created: r2.created },
    queue: { name: queueName, created: queue.created },
    workersSubdomain,
  }, null, 2));
  return output;
}

const entry = process.argv[1] ? pathToFileURL(path.resolve(process.argv[1])).href : "";
if (entry === import.meta.url) {
  provisionSelfHosted().catch((error) => {
    console.error(error instanceof Error ? error.message : "Self-hosted provisioning failed.");
    process.exitCode = 1;
  });
}
