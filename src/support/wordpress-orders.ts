import type { Env } from "../env";
import { HttpError } from "../http/errors";

export interface WordPressTicketCategory {
  value: string;
  label: string;
}


export interface WordPressAttachmentPolicy {
  maxFileSizeMb: number;
  allowedExtensions: string[];
}

export const DEFAULT_WORDPRESS_ATTACHMENT_POLICY: WordPressAttachmentPolicy = {
  maxFileSizeMb: 10,
  allowedExtensions: ["jpg", "jpeg", "png", "webp", "pdf", "zip", "doc", "docx"],
};

const SUPPORTED_ATTACHMENT_EXTENSIONS = new Set([
  "jpg", "jpeg", "png", "gif", "webp", "pdf", "zip", "doc", "docx", "txt",
]);

function normalizeAttachmentPolicy(value: unknown): WordPressAttachmentPolicy {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return { ...DEFAULT_WORDPRESS_ATTACHMENT_POLICY, allowedExtensions: [...DEFAULT_WORDPRESS_ATTACHMENT_POLICY.allowedExtensions] };
  }
  const item = value as Record<string, unknown>;
  const rawMax = Number(item.maxFileSizeMb);
  const maxFileSizeMb = Number.isFinite(rawMax)
    ? Math.max(1, Math.min(10, Math.floor(rawMax)))
    : DEFAULT_WORDPRESS_ATTACHMENT_POLICY.maxFileSizeMb;
  const allowedExtensions = Array.isArray(item.allowedExtensions)
    ? [...new Set(item.allowedExtensions
        .filter((extension): extension is string => typeof extension === "string")
        .map(extension => extension.trim().toLowerCase())
        .filter(extension => /^[a-z0-9]{1,10}$/.test(extension) && SUPPORTED_ATTACHMENT_EXTENSIONS.has(extension))
        .slice(0, 50))]
    : [...DEFAULT_WORDPRESS_ATTACHMENT_POLICY.allowedExtensions];
  return { maxFileSizeMb, allowedExtensions };
}

export interface WordPressCustomerOrderLineItem {
  name: string;
  quantity: number;
  image: string | null;
}

export interface WordPressCustomerOrder {
  id: string;
  number: string;
  status: string;
  date: string | null;
  total: string;
  currency: string;
  itemName: string;
  itemImage: string | null;
  items: WordPressCustomerOrderLineItem[];
}

function base64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

async function sha256(value: string): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value)));
  return Array.from(digest, byte => byte.toString(16).padStart(2, "0")).join("");
}

async function signRequest(canonical: string, secret: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  return base64Url(new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(canonical))));
}

function commerceEndpoint(env: Env): URL {
  if (!env.WP_COMMERCE_API_URL || !env.WP_ASSERTION_ISSUER || !env.WP_ASSERTION_HMAC_SECRET) {
    throw new HttpError(503, "commerce_integration_unavailable", "Your store order connection is not configured yet.");
  }
  let endpoint: URL;
  try {
    endpoint = new URL(env.WP_COMMERCE_API_URL);
  } catch {
    throw new HttpError(503, "commerce_integration_unavailable", "Your store order connection is not configured yet.");
  }
  const issuerHost = env.WP_ASSERTION_ISSUER.replace(/^wordpress:/, "").toLowerCase();
  if (
    !/^wordpress:[a-z0-9.-]{1,253}$/.test(env.WP_ASSERTION_ISSUER) ||
    endpoint.protocol !== "https:" ||
    endpoint.hostname.toLowerCase() !== issuerHost ||
    endpoint.username !== "" ||
    endpoint.password !== "" ||
    endpoint.search !== "" ||
    endpoint.hash !== "" ||
    !endpoint.pathname.endsWith("/wp-json/hc-support/v1/customer/orders")
  ) {
    throw new HttpError(503, "commerce_integration_unavailable", "Your store order connection is not configured correctly.");
  }
  return endpoint;
}


const DEFAULT_TICKET_CATEGORIES: WordPressTicketCategory[] = [
  { value: "pre-sale-question", label: "Pre-Sale Question" },
  { value: "order-related", label: "Order Related" },
  { value: "technical-issue", label: "Technical Issue" },
  { value: "return-refund", label: "Return / Refund" },
  { value: "other", label: "Other" },
  { value: "helpcenter", label: "HelpCenter" },
];

function normalizeTicketCategories(value: unknown): WordPressTicketCategory[] {
  if (!Array.isArray(value)) return DEFAULT_TICKET_CATEGORIES;
  const categories: WordPressTicketCategory[] = [];
  const seen = new Set<string>();
  for (const candidate of value.slice(0, 50)) {
    if (!candidate || typeof candidate !== "object" || Array.isArray(candidate)) continue;
    const item = candidate as Record<string, unknown>;
    if (
      typeof item.value !== "string" ||
      !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(item.value) ||
      typeof item.label !== "string"
    ) continue;
    const valueSlug = item.value.slice(0, 80);
    const label = item.label.trim().slice(0, 80);
    if (label.length < 2 || seen.has(valueSlug)) continue;
    seen.add(valueSlug);
    categories.push({ value: valueSlug, label });
  }
  if (!categories.length) return DEFAULT_TICKET_CATEGORIES;
  if (!seen.has("helpcenter")) {
    if (categories.length >= 50) categories.pop();
    categories.push({ value: "helpcenter", label: "HelpCenter" });
  }
  return categories;
}

function normalizeOrder(value: unknown): WordPressCustomerOrder | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const item = value as Record<string, unknown>;
  if (
    typeof item.id !== "string" ||
    !/^[1-9][0-9]{0,17}$/.test(item.id) ||
    typeof item.number !== "string" ||
    typeof item.status !== "string" ||
    typeof item.total !== "string" ||
    typeof item.currency !== "string" ||
    typeof item.itemName !== "string"
  ) return null;

  let itemImage: string | null = null;
  if (typeof item.itemImage === "string" && item.itemImage.length <= 2048) {
    try {
      const image = new URL(item.itemImage);
      if (image.protocol === "https:" && !image.username && !image.password) itemImage = image.toString();
    } catch {
      itemImage = null;
    }
  }
  const date = typeof item.date === "string" && item.date.length <= 40 && !Number.isNaN(Date.parse(item.date))
    ? item.date
    : null;
  const items: WordPressCustomerOrderLineItem[] = [];
  if (Array.isArray(item.items)) {
    for (const candidate of item.items.slice(0, 30)) {
      if (!candidate || typeof candidate !== "object" || Array.isArray(candidate)) continue;
      const line = candidate as Record<string, unknown>;
      if (typeof line.name !== "string" || !line.name.trim()) continue;
      const rawQuantity = Number(line.quantity);
      const quantity = Number.isSafeInteger(rawQuantity) ? Math.max(1, Math.min(999, rawQuantity)) : 1;
      let image: string | null = null;
      if (typeof line.image === "string" && line.image.length <= 2048) {
        try {
          const parsedImage = new URL(line.image);
          if (parsedImage.protocol === "https:" && !parsedImage.username && !parsedImage.password) image = parsedImage.toString();
        } catch {
          image = null;
        }
      }
      items.push({ name: line.name.trim().slice(0, 240), quantity, image });
    }
  }

  return {
    id: item.id,
    number: item.number.slice(0, 80),
    status: item.status.slice(0, 40),
    date,
    total: item.total.slice(0, 40),
    currency: item.currency.slice(0, 8),
    itemName: item.itemName.slice(0, 240),
    itemImage,
    items,
  };
}

/**
 * Requests only the authenticated customer's WooCommerce orders. The WordPress
 * user ID is resolved from the server-side identity link and the request is
 * authenticated independently of any browser-supplied order identifier.
 */
export async function listWordPressCustomerOrders(
  database: D1Database,
  env: Env,
  customerPrincipalId: string,
): Promise<{ items: WordPressCustomerOrder[]; categories: WordPressTicketCategory[]; attachmentPolicy: WordPressAttachmentPolicy }> {
  const identity = await database.prepare(
    `SELECT external_subject AS externalSubject
       FROM external_identities
      WHERE principal_id = ?
        AND provider IN ('wordpress_customer', 'wordpress')
      ORDER BY CASE provider WHEN 'wordpress_customer' THEN 0 ELSE 1 END
      LIMIT 1`,
  ).bind(customerPrincipalId).first<{ externalSubject: string }>();

  if (!identity || !/^[1-9][0-9]{0,17}$/.test(identity.externalSubject)) {
    throw new HttpError(409, "commerce_identity_missing", "Your store account could not be linked to its order history.");
  }

  const endpoint = commerceEndpoint(env);
  const secret = env.WP_ASSERTION_HMAC_SECRET!;
  const body = JSON.stringify({ userId: identity.externalSubject });
  const timestamp = String(Math.floor(Date.now() / 1000));
  const nonceBytes = crypto.getRandomValues(new Uint8Array(24));
  const nonce = base64Url(nonceBytes);
  const route = "/hc-support/v1/customer/orders";
  const canonical = ["POST", route, timestamp, nonce, await sha256(body)].join("\n");
  const signature = await signRequest(canonical, secret);

  let response: Response;
  try {
    response = await fetch(endpoint.toString(), {
      method: "POST",
      redirect: "error",
      headers: {
        "Content-Type": "application/json",
        "Accept": "application/json",
        "X-HC-Timestamp": timestamp,
        "X-HC-Nonce": nonce,
        "X-HC-Signature": signature,
      },
      body,
    });
  } catch {
    throw new HttpError(503, "commerce_service_unavailable", "Your store order history is temporarily unavailable.");
  }

  const contentLength = Number(response.headers.get("content-length") ?? "0");
  if (contentLength > 128 * 1024) {
    throw new HttpError(502, "commerce_response_too_large", "The store returned an invalid order response.");
  }
  const result = await response.json().catch(() => null) as { orders?: unknown; categories?: unknown; attachmentPolicy?: unknown } | null;
  if (!response.ok || !result || !Array.isArray(result.orders)) {
    throw new HttpError(503, "commerce_service_unavailable", "Your store order history could not be loaded.");
  }

  const items = result.orders
    .slice(0, 30)
    .map(normalizeOrder)
    .filter((order): order is WordPressCustomerOrder => order !== null);
  return { items, categories: normalizeTicketCategories(result.categories), attachmentPolicy: normalizeAttachmentPolicy(result.attachmentPolicy) };
}
