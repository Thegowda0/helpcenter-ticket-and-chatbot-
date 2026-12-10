import { afterEach, describe, expect, it, vi } from "vitest";
import { applyMigrations } from "../src/db/migrations";
import { migrations } from "../src/db/registry";
import { handleRequest } from "../src/app";
import { SQLiteD1 } from "./sqlite-d1";

describe("customer ticket creation HTTP endpoint", () => {
  let database: SQLiteD1 | undefined;
  const wordpressCategories = [
    { value: "pre-sale-question", label: "Pre-Sale Question" },
    { value: "order-related", label: "Order Related" },
  ];
  const commerceEnv = (db: D1Database) => ({
    APP_ENV: "local" as const,
    DB: db,
    WP_ASSERTION_ISSUER: "wordpress:shop.example.com",
    WP_ASSERTION_HMAC_SECRET: "integration-test-wordpress-signing-secret-32bytes",
    WP_COMMERCE_API_URL: "https://shop.example.com/wp-json/hc-support/v1/customer/orders",
  }) as never;
  afterEach(() => { vi.unstubAllGlobals(); database?.close(); });

  async function customerSession(): Promise<{ db: D1Database; token: string }> {
    database = new SQLiteD1();
    const db = database as unknown as D1Database;
    await applyMigrations(db, migrations);
    const at = "2026-12-05T12:00:00.000Z";
    const token = "A".repeat(43);
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
    const tokenHash = Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, "0")).join("");
    await database.prepare("INSERT INTO support_principals (principal_id,principal_type,status,created_at,updated_at) VALUES ('customer-1','customer','active',?,?)").bind(at, at).run();
    await database.prepare("INSERT INTO principal_roles (assignment_id,principal_id,role,granted_at) VALUES ('role-1','customer-1','customer',?)").bind(at).run();
    await database.prepare("INSERT INTO external_identities(identity_id,principal_id,provider,external_subject,created_at) VALUES ('wp-identity-1','customer-1','wordpress_customer','42',?)").bind(at).run();
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ orders: [], categories: wordpressCategories }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    })));
    await database.prepare("INSERT INTO support_sessions (session_id,token_hash,principal_id,issued_at,expires_at,revoked_at,last_seen_at) VALUES ('session-1',?,'customer-1',?,2000000000,NULL,?)").bind(tokenHash, 1790000000, 1790000000).run();
    return { db, token };
  }

  it("does not expose staff-only customer profile metadata to the customer ticket detail API", async () => {
    const { db, token } = await customerSession();
    await database?.prepare("UPDATE support_principals SET display_name='Customer One',email_normalized='customer@example.test' WHERE principal_id='customer-1'").run();
    const create = await handleRequest(new Request("https://support.test/v1/tickets", {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json", "idempotency-key": "customer-ticket-request-privacy-0001" },
      body: JSON.stringify({ subject: "Order issue", initialConcern: "Package is late" }),
    }), commerceEnv(db));
    const created = await create?.json() as { data: { ticketId: string } };
    const detail = await handleRequest(new Request("https://support.test/v1/tickets/"+created.data.ticketId, {
      headers: { authorization: `Bearer ${token}` },
    }), commerceEnv(db));
    const body = await detail?.json() as { data: Record<string, unknown> };
    expect(detail?.status).toBe(200);
    expect(body.data).not.toHaveProperty("customer");
    expect(body.data).not.toHaveProperty("customerPrincipalId");
  });

  it("requires the idempotency header after authenticating the customer", async () => {
    const { db, token } = await customerSession();
    const response = await handleRequest(new Request("https://support.test/v1/tickets", {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ subject: "Order issue", initialConcern: "Package is late" }),
    }), commerceEnv(db));
    expect(response?.status).toBe(400);
    expect(await response?.json()).toMatchObject({ error: "idempotency_key_required" });
  });

  it("returns 201 for creation, 200 for an identical retry, and 409 for key reuse with different content", async () => {
    const { db, token } = await customerSession();
    const send = (subject: string) => handleRequest(new Request("https://support.test/v1/tickets", {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json", "idempotency-key": "customer-ticket-request-0001" },
      body: JSON.stringify({ subject, initialConcern: "Package is late" }),
    }), commerceEnv(db));
    const first = await send("Order issue");
    const firstBody = await first?.json() as { data: { ticketId: string; humanConversationId: string; created: boolean } };
    expect(first?.status).toBe(201);
    expect(firstBody.data.created).toBe(true);
    const retry = await send("Order issue");
    const retryBody = await retry?.json() as { data: { ticketId: string; created: boolean } };
    expect(retry?.status).toBe(200);
    expect(retryBody.data.created).toBe(false);
    expect(retryBody.data.ticketId).toBe(firstBody.data.ticketId);
    const conflict = await send("Different issue");
    expect(conflict?.status).toBe(409);
    expect(await conflict?.json()).toMatchObject({ error: "idempotency_key_conflict" });
    const count = await database?.prepare("SELECT COUNT(*) AS total FROM support_tickets").first<{ total: number }>();
    expect(count?.total).toBe(1);
  });
});
