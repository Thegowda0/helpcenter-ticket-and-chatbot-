import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const API = "https://api.cloudflare.com/client/v4";

class CloudflareApiError extends Error {
  constructor(method, route, status, message, codes = []) {
    super("Cloudflare " + method + " " + route + " failed (HTTP " + status + ")" + (message ? ": " + message : ""));
    this.name = "CloudflareApiError";
    this.method = method;
    this.route = route;
    this.status = status;
    this.codes = codes;
  }
}

function required(name) {
  const value = process.env[name]?.trim();
  if (!value) throw new Error("Missing required setup value: " + name);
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

export function permissionFor(method, route) {
  if (route.includes("/d1/database")) return "D1: Write";
  if (route.includes("/r2/buckets")) return "Workers R2 Storage: Write";
  if (route.includes("/queues")) return "Queues: Write (or Workers Admin)";
  if (route.includes("/workers/subdomain") || route.includes("/workers/scripts")) {
    return "Workers Scripts: Write (or Workers Admin)";
  }
  return "the corresponding Cloudflare Account API permission";
}

async function cloudflareRequest(token, method, route, body) {
  let response;
  try {
    response = await fetch(API + route, {
      method,
      headers: {
        Authorization: "Bearer " + token,
        Accept: "application/json",
        ...(body ? { "Content-Type": "application/json" } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
  } catch (error) {
    throw new Error("Could not reach Cloudflare for " + method + " " + route + ": " +
      (error instanceof Error ? error.message : "network error"));
  }

  const payload = await response.json().catch(() => ({}));
  if (!response.ok || payload.success !== true) {
    const messages = Array.isArray(payload.errors)
      ? payload.errors.map((item) => item.message).filter(Boolean).join("; ")
      : "";
    const codes = Array.isArray(payload.errors) ? payload.errors.map((item) => item.code).filter(Number.isFinite) : [];
    const error = new CloudflareApiError(method, route, response.status, messages, codes);
    if (response.status === 401 || response.status === 403) {
      error.message += ". Check that the API token is active, scoped to the selected account, and has " +
        permissionFor(method, route) + ".";
    }
    throw error;
  }
  return payload.result;
}

function isNotFound(error) {
  return error instanceof CloudflareApiError && error.status === 404;
}

function isAlreadyExists(error) {
  return error instanceof CloudflareApiError &&
    (error.status === 409 || error.codes.some((code) => [1001, 1002, 1003].includes(code)));
}

async function ensureD1(token, accountId, name) {
  const route = "/accounts/" + accountId + "/d1/database";
  const find = async () => {
    const query = new URLSearchParams({ name, per_page: "100" });
    const found = await cloudflareRequest(token, "GET", route + "?" + query);
    return Array.isArray(found) ? found.find((item) => item.name === name) : null;
  };

  const existing = await find();
  if (existing?.uuid) return { id: existing.uuid, created: false, action: "reused" };

  try {
    const created = await cloudflareRequest(token, "POST", route, { name });
    if (!created?.uuid) throw new Error("Cloudflare accepted the D1 create request but did not return its database ID.");
    return { id: created.uuid, created: true, action: "created" };
  } catch (error) {
    if (!isAlreadyExists(error)) throw error;
    const raced = await find();
    if (raced?.uuid) return { id: raced.uuid, created: false, action: "reused-after-create-race" };
    throw error;
  }
}

async function ensureR2(token, accountId, name) {
  const route = "/accounts/" + accountId + "/r2/buckets";
  const find = async () => {
    let cursor;
    let pages = 0;
    do {
      const query = new URLSearchParams({ name_contains: name, per_page: "1000" });
      if (cursor) query.set("cursor", cursor);
      const result = await cloudflareRequest(token, "GET", route + "?" + query);
      const bucket = Array.isArray(result?.buckets)
        ? result.buckets.find((item) => item.name === name)
        : null;
      if (bucket) return bucket;
      cursor = result?.cursor || result?.result_info?.cursor || null;
      pages += 1;
    } while (cursor && pages < 100);
    return null;
  };

  const existing = await find();
  if (existing) return { name, created: false, action: "reused" };

  try {
    await cloudflareRequest(token, "POST", route, { name });
    return { name, created: true, action: "created" };
  } catch (error) {
    if (!isAlreadyExists(error)) throw error;
    const raced = await find();
    if (raced) return { name, created: false, action: "reused-after-create-race" };
    throw error;
  }
}

async function ensureQueue(token, accountId, name) {
  const route = "/accounts/" + accountId + "/queues";
  const find = async () => {
    let page = 1;
    while (page <= 100) {
      const query = new URLSearchParams({ page: String(page), per_page: "500" });
      const result = await cloudflareRequest(token, "GET", route + "?" + query);
      const queues = Array.isArray(result) ? result : [];
      const found = queues.find((item) => item.queue_name === name);
      if (found) return found;
      const totalPages = Number(result?.result_info?.total_pages || 0);
      if (queues.length < 500 || (totalPages > 0 && page >= totalPages)) break;
      page += 1;
    }
    return null;
  };

  const existing = await find();
  if (existing) return { name, id: existing.queue_id ?? null, created: false, action: "reused" };

  try {
    const created = await cloudflareRequest(token, "POST", route, {
      queue_name: name,
      settings: { message_retention_period: 86400 },
    });
    return { name, id: created?.queue_id ?? null, created: true, action: "created" };
  } catch (error) {
    if (!isAlreadyExists(error)) throw error;
    const raced = await find();
    if (raced) return { name, id: raced.queue_id ?? null, created: false, action: "reused-after-create-race" };
    throw error;
  }
}

async function ensureWorkersSubdomain(token, accountId, requestedSubdomain) {
  const route = "/accounts/" + accountId + "/workers/subdomain";
  let current;
  try {
    current = await cloudflareRequest(token, "GET", route);
  } catch (error) {
    if (!isNotFound(error)) throw error;
  }
  if (current?.subdomain) return { name: current.subdomain, created: false, action: "reused" };

  try {
    const created = await cloudflareRequest(token, "PUT", route, { subdomain: requestedSubdomain });
    if (!created?.subdomain) throw new Error("Cloudflare did not return the workers.dev subdomain after creation.");
    return { name: created.subdomain, created: true, action: "created" };
  } catch (error) {
    if (isAlreadyExists(error)) {
      const raced = await cloudflareRequest(token, "GET", route);
      if (raced?.subdomain) return { name: raced.subdomain, created: false, action: "reused-after-create-race" };
    }
    throw error;
  }
}

async function findWorker(token, accountId, name) {
  const scripts = await cloudflareRequest(token, "GET", "/accounts/" + accountId + "/workers/scripts");
  const list = Array.isArray(scripts) ? scripts : [];
  return list.find((item) => item.id === name || item.name === name) || null;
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
  const workerUrl = "https://" + workerName + "." + workersSubdomain + ".workers.dev";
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
      WP_ASSERTION_ISSUER: "wordpress:" + wpHost,
      WP_COMMERCE_API_URL: new URL("wp-json/hc-support/v1/customer/orders", wordpress.href.endsWith("/") ? wordpress.href : wordpress.href + "/").toString(),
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
  const previouslyReady = /^(1|true|yes)$/i.test(process.env.HC_SETUP_PREVIOUSLY_READY || "false");

  if (!/^[A-Za-z0-9_-]{87}$/.test(vapidPublicKey)) throw new Error("Invalid generated Web Push public key.");
  const contactEmail = webPushSubject.startsWith("mailto:") ? webPushSubject.slice(7) : "";
  if (!contactEmail.includes("@") || contactEmail.includes(" ") || contactEmail.startsWith("@") || contactEmail.endsWith("@")) {
    throw new Error("Invalid Web Push contact URI.");
  }

  // Reconcile each independently. Missing resources are created; existing ones
  // are reused. Permission failures are never mistaken for missing resources.
  const [d1, r2, queue, subdomain, worker] = await Promise.all([
    ensureD1(token, accountId, d1Name),
    ensureR2(token, accountId, r2Name),
    ensureQueue(token, accountId, queueName),
    ensureWorkersSubdomain(token, accountId, requestedSubdomain),
    findWorker(token, accountId, workerName),
  ]);

  const { config, workerUrl, wpOrigin } = buildWranglerConfig({
    workerName, d1Name, r2Name, queueName, d1Id: d1.id, workersSubdomain: subdomain.name,
    wordpressUrl, vapidPublicKey, webPushSubject,
  });

  await fs.writeFile(
    path.resolve("wrangler.self-hosted.generated.jsonc"),
    JSON.stringify(config, null, 2) + "\n",
    { mode: 0o600 },
  );

  const recreated = {
    d1: d1.created && previouslyReady,
    r2: r2.created && previouslyReady,
    queue: queue.created && previouslyReady,
    worker: !worker && previouslyReady,
    workersSubdomain: subdomain.created && previouslyReady,
  };
  const warnings = [];
  if (recreated.d1) warnings.push("The D1 database was missing and has been recreated. Its previous tickets, users, settings and message data cannot be recovered from this new database.");
  if (recreated.r2) warnings.push("The R2 bucket was missing and has been recreated empty. Previously uploaded attachments cannot be recovered from this new bucket.");
  if (recreated.queue) warnings.push("The Queue was missing and has been recreated. Messages waiting in the deleted queue cannot be recovered.");
  if (recreated.workersSubdomain) warnings.push("The workers.dev subdomain was missing and has been recreated. Confirm the resulting Worker URL.");
  if (recreated.worker) warnings.push("The Worker script was missing and will be redeployed from this repository.");

  const output = {
    workerName,
    workerUrl,
    workersSubdomain: subdomain.name,
    accountId,
    d1: { name: d1Name, id: d1.id, created: d1.created, action: d1.action },
    r2: { name: r2Name, created: r2.created, action: r2.action },
    queue: { name: queueName, id: queue.id, created: queue.created, action: queue.action },
    worker: { name: workerName, existed: Boolean(worker), action: worker ? "reused-for-deploy" : "missing-will-deploy" },
    workersSubdomainState: subdomain,
    wordpressOrigin: wpOrigin,
    previouslyReady,
    recreated,
    warnings,
    generatedAt: new Date().toISOString(),
  };
  await fs.writeFile(path.resolve(".hc-self-hosted-setup.json"), JSON.stringify(output, null, 2) + "\n", { mode: 0o600 });

  const needsDeploy = d1.created || r2.created || queue.created || subdomain.created || !worker;
  if (process.env.GITHUB_OUTPUT) {
    await fs.appendFile(process.env.GITHUB_OUTPUT, [
      "worker_url=" + workerUrl,
      "worker_name=" + workerName,
      "d1_id=" + d1.id,
      "d1_created=" + String(d1.created),
      "r2_created=" + String(r2.created),
      "queue_created=" + String(queue.created),
      "worker_existed=" + String(Boolean(worker)),
      "needs_deploy=" + String(needsDeploy),
      "recreated_resources=" + String(Object.values(recreated).some(Boolean)),
    ].join("\n") + "\n");
  }

  console.log(JSON.stringify({
    workerUrl,
    workerName,
    d1: { name: d1Name, action: d1.action, id: d1.id },
    r2: { name: r2Name, action: r2.action },
    queue: { name: queueName, action: queue.action, id: queue.id },
    workersSubdomain: subdomain.name,
    workerScript: worker ? "exists; will be redeployed" : "missing; deployment will create it",
  }, null, 2));

  if (process.env.GITHUB_STEP_SUMMARY) {
    const lines = [
      "## HelpCenter infrastructure reconciliation",
      "",
      "- D1 " + d1Name + ": **" + d1.action + "**",
      "- R2 " + r2Name + ": **" + r2.action + "**",
      "- Queue " + queueName + ": **" + queue.action + "**",
      "- Worker " + workerName + ": " + (worker ? "exists and will be redeployed" : "missing; deployment will create it"),
      "- workers.dev subdomain: " + subdomain.name + " (" + subdomain.action + ")",
      "",
    ];
    if (warnings.length) {
      lines.push("### Resource recovery warnings", "", ...warnings.map((warning) => "- WARNING: " + warning), "");
    }
    lines.push("Missing resources were created and existing resources were reused. No Cloudflare resources were deleted.");
    await fs.appendFile(process.env.GITHUB_STEP_SUMMARY, lines.join("\n") + "\n");
  }
  return output;
}

const entry = process.argv[1] ? pathToFileURL(path.resolve(process.argv[1])).href : "";
if (entry === import.meta.url) {
  provisionSelfHosted().catch((error) => {
    console.error(error instanceof Error ? error.message : "Self-hosted provisioning failed.");
    process.exitCode = 1;
  });
}
