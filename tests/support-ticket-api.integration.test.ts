import { afterEach, describe, expect, it } from "vitest";
import { applyMigrations } from "../src/db/migrations";
import { migrations } from "../src/db/registry";
import { handleRequest } from "../src/app";
import { SQLiteD1 } from "./sqlite-d1";

describe("customer ticket creation HTTP endpoint", () => {
  let database: SQLiteD1 | undefined;
  afterEach(() => database?.close());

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
    await database.prepare("INSERT INTO support_sessions (session_id,token_hash,principal_id,issued_at,expires_at,revoked_at,last_seen_at) VALUES ('session-1',?,'customer-1',?,2000000000,NULL,?)").bind(tokenHash, 1790000000, 1790000000).run();
    return { db, token };
  }

  it("requires the idempotency header after authenticating the customer", async () => {
    const { db, token } = await customerSession();
    const response = await handleRequest(new Request("https://support.test/v1/tickets", {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ subject: "Order issue", initialConcern: "Package is late" }),
    }), { DB: db } as never);
    expect(response?.status).toBe(400);
    expect(await response?.json()).toMatchObject({ error: "idempotency_key_required" });
  });

  it("returns 201 for creation, 200 for an identical retry, and 409 for key reuse with different content", async () => {
    const { db, token } = await customerSession();
    const send = (subject: string) => handleRequest(new Request("https://support.test/v1/tickets", {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json", "idempotency-key": "customer-ticket-request-0001" },
      body: JSON.stringify({ subject, initialConcern: "Package is late" }),
    }), { DB: db } as never);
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
