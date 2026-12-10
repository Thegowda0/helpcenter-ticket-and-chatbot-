import { afterEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { handleRequest } from "../src/app";
import { applyMigrations } from "../src/db/migrations";
import { migrations } from "../src/db/registry";
import { SQLiteD1 } from "./sqlite-d1";

const secret = "wp-worker-signing-secret-".padEnd(48, "x");
const envBase = {
  APP_ENV: "local" as const,
  WP_ASSERTION_ISSUER: "wordpress:shop.example.com",
  WP_ASSERTION_HMAC_SECRET: secret,
  WP_COMMERCE_API_URL: "https://shop.example.com/wp-json/hc-support/v1/customer/orders",
};

const sampleCategories = [
  { value: "pre-sale-question", label: "Pre-Sale Question" },
  { value: "order-related", label: "Order Related" },
  { value: "delivery-delay", label: "Delivery Delay" },
];

const sampleAttachmentPolicy = {
  maxFileSizeMb: 8,
  allowedExtensions: ["jpg", "jpeg", "png", "webp", "pdf", "zip", "doc", "docx"],
};

const sampleOrder = {
  id: "8201",
  number: "8201",
  status: "processing",
  date: "2026-12-08T09:30:00+05:30",
  total: "799.00",
  currency: "INR",
  itemName: "Amul Buffalo Milk",
  itemImage: "https://shop.example.com/uploads/product.jpg",
  items: [
    { name: "Amul Buffalo Milk", quantity: 2, image: "https://shop.example.com/uploads/product.jpg" },
    { name: "Whole Wheat Bread", quantity: 1, image: null },
  ],
};

function base64Url(value: Uint8Array): string {
  let binary = "";
  for (const byte of value) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

async function sha256(value: string): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value)));
  return Array.from(digest, byte => byte.toString(16).padStart(2, "0")).join("");
}

async function expectedSignature(body: string, timestamp: string, nonce: string): Promise<string> {
  const canonical = ["POST", "/hc-support/v1/customer/orders", timestamp, nonce, await sha256(body)].join("\n");
  const key = await crypto.subtle.importKey(
    "raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"],
  );
  return base64Url(new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(canonical))));
}

describe("WordPress-backed customer order lookup", () => {
  let sqlite: SQLiteD1 | undefined;
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    sqlite?.close();
    sqlite = undefined;
  });

  async function setup() {
    sqlite = new SQLiteD1();
    const db = sqlite as unknown as D1Database;
    await applyMigrations(db, migrations);
    const now = Math.floor(Date.now() / 1000);
    const at = new Date(now * 1000).toISOString();
    for (const [principalId, externalSubject, tokenChar] of [
      ["customer-1", "42", "A"],
      ["customer-2", "77", "B"],
    ] as const) {
      await sqlite.prepare(
        "INSERT INTO support_principals(principal_id,principal_type,status,created_at,updated_at) VALUES (?,'customer','active',?,?)",
      ).bind(principalId, at, at).run();
      await sqlite.prepare(
        "INSERT INTO principal_roles(assignment_id,principal_id,role,granted_at) VALUES (?,?, 'customer', ?)",
      ).bind("role-" + principalId, principalId, at).run();
      await sqlite.prepare(
        "INSERT INTO external_identities(identity_id,principal_id,provider,external_subject,created_at) VALUES (?,?, 'wordpress_customer', ?, ?)",
      ).bind("identity-" + principalId, principalId, externalSubject, at).run();
      const token = tokenChar.repeat(43);
      const tokenHash = await sha256(token);
      await sqlite.prepare(
        "INSERT INTO support_sessions(session_id,token_hash,principal_id,issued_at,expires_at,revoked_at,last_seen_at) VALUES (?,?,?,?,?,NULL,?)",
      ).bind("session-" + principalId, tokenHash, principalId, now, now + 3600, now).run();
    }
    return { db, ownerToken: "A".repeat(43), otherToken: "B".repeat(43) };
  }

  it("maps the customer principal to its WordPress user ID and signs the server-to-server request", async () => {
    const { db, ownerToken } = await setup();
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      const headers = new Headers(init?.headers);
      const body = String(init?.body ?? "");
      expect(init?.method).toBe("POST");
      expect(new URL(String(_input)).hostname).toBe("shop.example.com");
      expect(JSON.parse(body)).toEqual({ userId: "42" });
      expect(headers.get("x-hc-signature")).toBe(await expectedSignature(
        body,
        headers.get("x-hc-timestamp") ?? "",
        headers.get("x-hc-nonce") ?? "",
      ));
      return new Response(JSON.stringify({ orders: [sampleOrder], categories: sampleCategories, attachmentPolicy: sampleAttachmentPolicy }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    });
    vi.stubGlobal("fetch", fetchMock);

    const response = await handleRequest(new Request("https://support.test/v1/customer/orders", {
      headers: { authorization: "Bearer " + ownerToken },
    }), { ...envBase, DB: db } as never);

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ data: { items: [sampleOrder], categories: [...sampleCategories, { value: "helpcenter", label: "HelpCenter" }], attachmentPolicy: sampleAttachmentPolicy } });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("validates selected order IDs against the fresh WordPress-owned order list before ticket creation", async () => {
    const { db, ownerToken } = await setup();
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ orders: [sampleOrder], categories: sampleCategories }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    })));

    const response = await handleRequest(new Request("https://support.test/v1/tickets", {
      method: "POST",
      headers: {
        authorization: "Bearer " + ownerToken,
        "Content-Type": "application/json",
        "Idempotency-Key": "customer-order-ticket-0001",
      },
      body: JSON.stringify({
        subject: "Question about my order",
        category: "order-related",
        initialConcern: "Please help me with this recent order.",
        priority: "normal",
        relatedOrderIds: ["99999"],
      }),
    }), { ...envBase, DB: db } as never);

    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: "ticket_order_not_owned" });
    const count = await db.prepare("SELECT COUNT(*) AS total FROM support_tickets").first<{ total: number }>();
    expect(count?.total).toBe(0);
  });

  it("stores only a selected verified order snapshot on the ticket", async () => {
    const { db, ownerToken } = await setup();
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ orders: [sampleOrder], categories: sampleCategories }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    })));

    const response = await handleRequest(new Request("https://support.test/v1/tickets", {
      method: "POST",
      headers: {
        authorization: "Bearer " + ownerToken,
        "Content-Type": "application/json",
        "Idempotency-Key": "customer-order-ticket-0002",
      },
      body: JSON.stringify({
        subject: "Question about my order",
        category: "order-related",
        initialConcern: "Please help me with this recent order.",
        priority: "normal",
        relatedOrderIds: ["8201"],
      }),
    }), { ...envBase, DB: db } as never);

    expect(response.status).toBe(201);
    const created = await response.json() as { data: { ticketId: string } };
    const orders = await db.prepare(
      "SELECT order_id AS id, order_number AS number, item_name AS itemName, order_total AS total, currency, items_json AS itemsJson FROM support_ticket_orders WHERE ticket_id=?",
    ).bind(created.data.ticketId).all();
    expect(orders.results).toEqual([{
      id: "8201", number: "8201", itemName: "Amul Buffalo Milk", total: "799.00", currency: "INR",
      itemsJson: JSON.stringify(sampleOrder.items),
    }]);

    const detail = await handleRequest(new Request("https://support.test/v1/tickets/" + created.data.ticketId, {
      headers: { authorization: "Bearer " + ownerToken },
    }), { ...envBase, DB: db } as never);
    expect(detail.status).toBe(200);
    expect(await detail.json()).toMatchObject({ data: { relatedOrders: [{ id: "8201", number: "8201", items: sampleOrder.items }] } });
  });

  it("accepts and stores a category configured in WordPress by its slug and canonical label", async () => {
    const { db, ownerToken } = await setup();
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({
      orders: [],
      categories: [{ value: "delivery-delay", label: "Delivery Delay" }],
    }), { status: 200, headers: { "Content-Type": "application/json" } })));

    const response = await handleRequest(new Request("https://support.test/v1/tickets", {
      method: "POST",
      headers: {
        authorization: "Bearer " + ownerToken,
        "Content-Type": "application/json",
        "Idempotency-Key": "customer-order-ticket-custom-category",
      },
      body: JSON.stringify({
        subject: "Delayed order",
        category: "delivery-delay",
        initialConcern: "My order is delayed and I need an update.",
        priority: "normal",
      }),
    }), { ...envBase, DB: db } as never);

    expect(response.status).toBe(201);
    const created = await response.json() as { data: { ticketId: string } };
    const row = await db.prepare("SELECT category FROM support_tickets WHERE ticket_id=?")
      .bind(created.data.ticketId).first<{ category: string }>();
    expect(row?.category).toBe("Delivery Delay");
  });

  it("rejects a stale or forged category that is no longer configured in WordPress", async () => {
    const { db, ownerToken } = await setup();
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({
      orders: [],
      categories: sampleCategories,
    }), { status: 200, headers: { "Content-Type": "application/json" } })));

    const response = await handleRequest(new Request("https://support.test/v1/tickets", {
      method: "POST",
      headers: {
        authorization: "Bearer " + ownerToken,
        "Content-Type": "application/json",
        "Idempotency-Key": "customer-order-ticket-stale-category",
      },
      body: JSON.stringify({
        subject: "Help with my order",
        category: "removed-category",
        initialConcern: "Please check my support category selection.",
        priority: "normal",
      }),
    }), { ...envBase, DB: db } as never);

    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: "invalid_ticket_category" });
    const count = await db.prepare("SELECT COUNT(*) AS total FROM support_tickets").first<{ total: number }>();
    expect(count?.total).toBe(0);
  });

  it("does not expose another customer's order list to a different session", async () => {
    const { db, otherToken } = await setup();
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      expect(JSON.parse(String(init?.body ?? ""))).toEqual({ userId: "77" });
      return new Response(JSON.stringify({ orders: [], categories: sampleCategories }), { status: 200 });
    });
    vi.stubGlobal("fetch", fetchMock);
    const response = await handleRequest(new Request("https://support.test/v1/customer/orders", {
      headers: { authorization: "Bearer " + otherToken },
    }), { ...envBase, DB: db } as never);
    expect(response.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("clamps WordPress attachment limits and filters unsafe or unsupported extensions", async () => {
    const { db, ownerToken } = await setup();
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({
      orders: [],
      categories: sampleCategories,
      attachmentPolicy: {
        maxFileSizeMb: 100,
        allowedExtensions: ["PDF", "zip", "php", "exe", "svg", "csv", "docx", "zip"],
      },
    }), { status: 200, headers: { "Content-Type": "application/json" } })));
    const response = await handleRequest(new Request("https://support.test/v1/customer/orders", {
      headers: { authorization: "Bearer " + ownerToken },
    }), { ...envBase, DB: db } as never);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      data: {
        attachmentPolicy: { maxFileSizeMb: 10, allowedExtensions: ["pdf", "zip", "docx"] },
      },
    });
  });

  it("requires the configured HTTPS WordPress host and server signing secret", async () => {
    const { db, ownerToken } = await setup();
    const response = await handleRequest(new Request("https://support.test/v1/customer/orders", {
      headers: { authorization: "Bearer " + ownerToken },
    }), {
      ...envBase,
      WP_COMMERCE_API_URL: "http://attacker.example/collect",
      DB: db,
    } as never);
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ error: "commerce_integration_unavailable" });
  });

  it("protects the WordPress REST route with HMAC, timestamp and one-time nonce verification", () => {
    const bridge = readFileSync(new URL("../wordpress-plugin/helpcenter-cloudflare-bridge.php", import.meta.url), "utf8");
    expect(bridge).toContain("register_rest_route('hc-support/v1', '/customer/orders'");
    expect(bridge).toContain("authorize_customer_orders_request");
    expect(bridge).toContain("customer_ticket_categories");
    expect(bridge).toContain("customer_ticket_attachment_policy");
    expect(bridge).toContain("hck_max_attachment_size");
    expect(bridge).toContain("hck_allowed_file_types");
    expect(bridge).toContain("'docx'");
    expect(bridge).toContain("'zip'");
    expect(bridge).toContain("hck_ticket_categories");
    expect(bridge).toContain("sanitize_title($label)");
    expect(bridge).toContain("'categories' => self::customer_ticket_categories()");
    expect(bridge).toContain("hash_equals($expected, $signature)");
    expect(bridge).toContain("add_option($nonce_option");
    expect(bridge).toContain("'customer_id' => (int) $user_id");
    expect(bridge).toContain("(int) $order->get_customer_id() !== (int) $user_id");
    expect(bridge).toContain("'limit' => 30");
    expect(bridge).toContain("'items' => $line_items");
    expect(bridge).toContain("get_quantity()");
  });
});
