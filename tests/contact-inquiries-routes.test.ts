import { afterEach, describe, expect, it } from "vitest";
import { handleRequest } from "../src/app";
import { applyMigrations } from "../src/db/migrations";
import { migrations } from "../src/db/registry";
import { SQLiteD1 } from "./sqlite-d1";

describe("public Contact inquiry HTTP routes", () => {
  let database: SQLiteD1 | undefined;
  afterEach(() => database?.close());

  async function setup() {
    database = new SQLiteD1();
    const db = database as unknown as D1Database;
    await applyMigrations(db, migrations);
    return db;
  }

  it("accepts a public contact inquiry without a customer session", async () => {
    const db = await setup();
    const response = await handleRequest(new Request("https://support.test/v1/public/contact-inquiries", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Idempotency-Key": "contact-route-key-00000001",
      },
      body: JSON.stringify({
        name: "Asha Customer",
        email: "asha@example.com",
        subject: "Delivery question",
        message: "Please help me check the delivery status.",
      }),
    }), { APP_ENV: "local", DB: db } as never);

    expect(response.status).toBe(201);
    const body = await response.json() as { data: { referenceCode: string; status: string } };
    expect(body.data).toMatchObject({
      referenceCode: /^HC-\d{6}-[A-F0-9]{6}$/,
      status: "new",
    });
  });

  it("issues a hashed, short-lived upload session without requiring a customer account", async () => {
    const db = await setup();
    const response = await handleRequest(new Request("https://support.test/v1/public/contact-inquiries/upload-session", {
      method: "POST",
      headers: { "CF-Connecting-IP": "192.0.2.20" },
    }), { APP_ENV: "local", DB: db } as never);

    expect(response.status).toBe(201);
    const body = await response.json() as { data: { uploadToken: string; expiresAt: string } };
    expect(body.data.uploadToken).toMatch(/^[a-f0-9]{64}$/);
    expect(Date.parse(body.data.expiresAt)).toBeGreaterThan(Date.now());
  });

  it("requires an administrator session to download a Contact attachment", async () => {
    const db = await setup();
    const response = await handleRequest(
      new Request("https://support.test/v1/admin/contact-inquiries/00000000-0000-4000-8000-000000000001/attachments/00000000-0000-4000-8000-000000000002"),
      { APP_ENV: "local", DB: db } as never,
    );
    expect(response.status).toBe(401);
  });

  it("rejects public submissions without an idempotency key", async () => {
    const db = await setup();
    const response = await handleRequest(new Request("https://support.test/v1/public/contact-inquiries", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "Asha Customer",
        email: "asha@example.com",
        subject: "Delivery question",
        message: "Please help me check the delivery status.",
      }),
    }), { APP_ENV: "local", DB: db } as never);

    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: "contact_idempotency_required" });
  });

  it("rejects unsupported methods on the public submission endpoint", async () => {
    const db = await setup();
    const response = await handleRequest(
      new Request("https://support.test/v1/public/contact-inquiries"),
      { APP_ENV: "local", DB: db } as never,
    );
    expect(response.status).toBe(405);
    expect(await response.json()).toMatchObject({ error: "method_not_allowed" });
  });

  it("does not expose the administrator inquiry inbox without an authenticated staff session", async () => {
    const db = await setup();
    const response = await handleRequest(
      new Request("https://support.test/v1/admin/contact-inquiries"),
      { APP_ENV: "local", DB: db } as never,
    );
    expect(response.status).toBe(401);
  });
});
