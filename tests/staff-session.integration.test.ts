import { afterEach, describe, expect, it } from "vitest";
import { applyMigrations } from "../src/db/migrations";
import { migrations } from "../src/db/registry";
import { handleRequest } from "../src/app";
import { signWordPressAssertion } from "../src/auth/assertion";
import { SQLiteD1 } from "./sqlite-d1";

const secret = "test-only-staff-identity-secret-at-least-32-characters";
const issuer = "wordpress:test";
const audience = "helpcenter-support-api";
const now = Math.floor(Date.now() / 1000);

describe("staff WordPress session exchange", () => {
  let database: SQLiteD1 | undefined;
  afterEach(() => database?.close());

  async function setup() {
    database = new SQLiteD1();
    const db = database as unknown as D1Database;
    await applyMigrations(db, migrations);
    const createdAt = new Date(now * 1000).toISOString();
    await database.prepare(
      `INSERT INTO support_principals
        (principal_id,principal_type,status,display_name,email_normalized,created_at,updated_at)
        VALUES ('agent-1','agent','active','Test Agent','agent@example.com',?,?)`,
    ).bind(createdAt, createdAt).run();
    await database.prepare(
      `INSERT INTO external_identities
        (identity_id,principal_id,provider,external_subject,created_at)
        VALUES ('identity-agent-1','agent-1','wordpress','901',?)`,
    ).bind(createdAt).run();
    await database.prepare(
      `INSERT INTO principal_roles (assignment_id,principal_id,role,granted_at)
        VALUES ('role-agent-1','agent-1','agent',?)`,
    ).bind(createdAt).run();
    return db;
  }

  async function exchange(db: D1Database, subject: string, nonce: string) {
    const assertion = await signWordPressAssertion({
      iss: issuer, aud: audience, sub: subject, iat: now, exp: now + 60,
      nonce, email: "agent" + subject + "@example.com", email_verified: false, name: "Test Staff",
    }, secret);
    return handleRequest(new Request("https://support.test/v1/session/staff-exchange", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ assertion }),
    }), {
      DB: db, APP_ENV: "local", WP_ASSERTION_HMAC_SECRET: secret,
      WP_ASSERTION_ISSUER: issuer, WP_ASSERTION_AUDIENCE: audience,
    } as never);
  }

  it("issues an HttpOnly session only for an existing active staff identity", async () => {
    const db = await setup();
    const response = await exchange(db, "901", "nonce-staff-901-first-login");
    expect(response?.status).toBe(200);
    const body = await response?.json() as { data: { principalId: string; expiresAt: number } };
    expect(body.data.principalId).toBe("agent-1");
    expect(body.data).not.toHaveProperty("sessionToken");
    const setCookie = response?.headers.get("set-cookie") ?? "";
    expect(setCookie).toContain("__Host-hc_session=");
    expect(setCookie).toContain("HttpOnly");
    const session = await handleRequest(new Request("https://support.test/v1/session", {
      headers: { Cookie: setCookie.split(";")[0] },
    }), { DB: db, APP_ENV: "local" } as never);
    expect(await session?.json()).toMatchObject({
      data: { principalId: "agent-1", principalType: "agent", roles: ["agent"] },
    });
  });

  it("loads all active staff roles in the same authenticated session context", async () => {
    const db = await setup();
    const response = await exchange(db, "901", "nonce-staff-901-multiple-roles");
    const cookie = response.headers.get("set-cookie")?.split(";")[0];
    if (!cookie) throw new Error("Staff session cookie was not issued.");
    await database?.prepare(
      `INSERT INTO principal_roles (assignment_id,principal_id,role,granted_at)
        VALUES ('role-supervisor-1','agent-1','supervisor',?)`,
    ).bind(new Date(now * 1000).toISOString()).run();
    const session = await handleRequest(new Request("https://support.test/v1/session", {
      headers: { Cookie: cookie },
    }), { DB: db, APP_ENV: "local" } as never);
    expect(await session?.json()).toMatchObject({
      data: { principalId: "agent-1", principalType: "agent", roles: ["agent", "supervisor"] },
    });
  });

  it("does not provision an uninvited WordPress user as staff", async () => {
    const db = await setup();
    const response = await exchange(db, "902", "nonce-staff-902-uninvited-user");
    expect(response?.status).toBe(403);
    expect(await response?.json()).toMatchObject({ error: "staff_identity_not_active" });
    const principals = await database?.prepare("SELECT COUNT(*) AS total FROM support_principals")
      .first<{ total: number }>();
    expect(principals?.total).toBe(1);
  });
});
