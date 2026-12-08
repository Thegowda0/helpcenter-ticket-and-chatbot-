import { afterEach, describe, expect, it } from "vitest";
import { applyMigrations } from "../src/db/migrations";
import { migrations } from "../src/db/registry";
import { handleRequest } from "../src/app";
import { signWordPressAssertion } from "../src/auth/assertion";
import { SQLiteD1 } from "./sqlite-d1";

const secret = "test-only-customer-identity-secret-at-least-32-characters";
const issuer = "wordpress:test";
const audience = "helpcenter-support-api";
const now = Math.floor(Date.now() / 1000);

describe("customer WordPress identity exchange", () => {
  let database: SQLiteD1 | undefined;
  afterEach(() => database?.close());

  async function setup() {
    database = new SQLiteD1();
    const db = database as unknown as D1Database;
    await applyMigrations(db, migrations);
    return db;
  }

  async function exchange(db: D1Database, subject: string, nonce: string, emailVerified = true) {
    const assertion = await signWordPressAssertion({
      iss: issuer, aud: audience, sub: subject, iat: now, exp: now + 60,
      nonce, email: "customer" + subject + "@example.com", email_verified: emailVerified, name: "Test Customer",
    }, secret);
    return handleRequest(new Request("https://support.test/v1/session/exchange", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ assertion }),
    }), {
      DB: db, APP_ENV: "local", WP_ASSERTION_HMAC_SECRET: secret,
      WP_ASSERTION_ISSUER: issuer, WP_ASSERTION_AUDIENCE: audience,
    } as never);
  }

  it("provisions a customer and session atomically on first verified login", async () => {
    const db = await setup();
    const response = await exchange(db, "101", "nonce-customer-101-first-login");
    expect(response?.status).toBe(201);
    const body = await response?.json() as {data:{principalId:string;expiresAt:number;created:boolean}};
    expect(body.data.created).toBe(true);
    expect(body.data.expiresAt).toBeGreaterThan(now);
    expect(body.data.expiresAt).toBeLessThanOrEqual(Math.floor(Date.now() / 1000) + 3600);
    expect(body.data).not.toHaveProperty("sessionToken");
    const setCookie = response.headers.get("set-cookie") ?? "";
    expect(setCookie).toContain("__Host-hc_session=");
    expect(setCookie).toContain("HttpOnly");
    expect(setCookie).toContain("Secure");
    const cookie = setCookie.split(";")[0];
    const bootstrap = await handleRequest(new Request("https://support.test/v1/session", {
      headers: { Cookie: cookie },
    }), { DB: db, APP_ENV: "local" } as never);
    expect(bootstrap?.status).toBe(200);
    expect(await bootstrap?.json()).toMatchObject({
      data: { principalId: body.data.principalId, principalType: "customer", roles: ["customer"] },
    });
    const principal = await database?.prepare("SELECT principal_type,status,email_normalized FROM support_principals WHERE principal_id=?")
      .bind(body.data.principalId).first<{principal_type:string;status:string;email_normalized:string}>();
    expect(principal).toEqual({principal_type:"customer",status:"active",email_normalized:"customer101@example.com"});
    const role = await database?.prepare("SELECT role FROM principal_roles WHERE principal_id=? AND revoked_at IS NULL")
      .bind(body.data.principalId).first<{role:string}>();
    expect(role?.role).toBe("customer");
    const sessionCount = await database?.prepare("SELECT COUNT(*) AS total FROM support_sessions WHERE principal_id=?")
      .bind(body.data.principalId).first<{total:number}>();
    expect(sessionCount?.total).toBe(1);
  });

  it("reuses the existing customer principal on returning login without duplicating identity", async () => {
    const db = await setup();
    const first = await exchange(db, "102", "nonce-customer-102-first-login");
    const firstBody = await first?.json() as {data:{principalId:string}};
    const second = await exchange(db, "102", "nonce-customer-102-return-login");
    expect(second?.status).toBe(200);
    const secondBody = await second?.json() as {data:{principalId:string;created:boolean}};
    expect(secondBody.data.principalId).toBe(firstBody.data.principalId);
    const firstCookie = first?.headers.get("set-cookie")?.split(";")[0];
    const secondCookie = second?.headers.get("set-cookie")?.split(";")[0];
    expect(firstCookie).toBeTruthy();
    expect(secondCookie).toBeTruthy();
    expect(secondCookie).not.toBe(firstCookie);
    expect(secondBody.data).not.toHaveProperty("sessionToken");
    expect(secondBody.data.created).toBe(false);
    const counts = await database?.prepare(`SELECT
      (SELECT COUNT(*) FROM support_principals WHERE principal_id=?) AS principals,
      (SELECT COUNT(*) FROM external_identities WHERE external_subject='102') AS identities`)
      .bind(firstBody.data.principalId).first<{principals:number;identities:number}>();
    expect(counts).toEqual({principals:1,identities:1});
  });

  it("allows any authenticated WordPress user to create a customer account without email-verification metadata", async () => {
    const db = await setup();
    const response = await exchange(db, "103", "nonce-customer-103-unverified", false);
    expect(response?.status).toBe(201);
    const body = await response?.json() as {data:{principalId:string;created:boolean}};
    expect(body.data.created).toBe(true);
    const principal = await database?.prepare(
      "SELECT principal_type,status,email_normalized FROM support_principals WHERE principal_id=?",
    ).bind(body.data.principalId).first<{principal_type:string;status:string;email_normalized:string}>();
    expect(principal).toEqual({
      principal_type:"customer",status:"active",email_normalized:"customer103@example.com",
    });
    const roles = await database?.prepare(
      "SELECT role FROM principal_roles WHERE principal_id=? AND revoked_at IS NULL",
    ).bind(body.data.principalId).all<{role:string}>();
    expect(roles?.results.map((row)=>row.role)).toEqual(["customer"]);
  });
  it("creates a separate customer identity when the WordPress user already has a staff account", async () => {
    const db = await setup();
    const createdAt = new Date(now * 1000).toISOString();
    await database?.prepare(
      `INSERT INTO support_principals
        (principal_id,principal_type,status,display_name,email_normalized,created_at,updated_at)
        VALUES ('agent-seed','agent','active','Existing Agent','customer106@example.com',?,?)`,
    ).bind(createdAt, createdAt).run();
    await database?.prepare(
      `INSERT INTO principal_roles
        (assignment_id,principal_id,role,granted_by_principal_id,granted_at)
        VALUES ('agent-role-seed','agent-seed','agent',NULL,?)`,
    ).bind(createdAt).run();
    await database?.prepare(
      `INSERT INTO external_identities
        (identity_id,principal_id,provider,external_subject,created_at)
        VALUES ('agent-identity-seed','agent-seed','wordpress','106',?)`,
    ).bind(createdAt).run();

    const response = await exchange(db, "106", "nonce-customer-106-first-customer-login");
    expect(response?.status).toBe(201);
    const body = await response?.json() as {data:{principalId:string;created:boolean}};
    expect(body.data.created).toBe(true);
    expect(body.data.principalId).not.toBe("agent-seed");

    const cookie = response?.headers.get("set-cookie")?.split(";")[0];
    expect(cookie).toBeTruthy();
    const session = await handleRequest(new Request("https://support.test/v1/session", { headers:{Cookie:cookie || ""} }), {
      DB:db, APP_ENV:"local",
    } as never);
    expect(await session?.json()).toMatchObject({
      data:{principalId:body.data.principalId,principalType:"customer",roles:["customer"]},
    });

    const repeated = await exchange(db, "106", "nonce-customer-106-return-login");
    expect(repeated?.status).toBe(200);
    const repeatedBody = await repeated?.json() as {data:{principalId:string;created:boolean}};
    expect(repeatedBody.data.principalId).toBe(body.data.principalId);
    expect(repeatedBody.data.created).toBe(false);

    const staffRoles = await database?.prepare(
      "SELECT role FROM principal_roles WHERE principal_id='agent-seed' AND revoked_at IS NULL",
    ).all<{role:string}>();
    expect(staffRoles?.results.map(row=>row.role)).toEqual(["agent"]);
    const identities = await database?.prepare(
      "SELECT provider,principal_id FROM external_identities WHERE external_subject='106' ORDER BY provider",
    ).all<{provider:string;principal_id:string}>();
    expect(identities?.results).toEqual([
      {provider:"wordpress",principal_id:"agent-seed"},
      {provider:"wordpress_customer",principal_id:body.data.principalId},
    ]);
  });

  it("does not auto-provision a customer when a pending staff invitation exists", async () => {
    const db = await setup();
    const createdAt = new Date(now * 1000).toISOString();
    await database?.prepare(
      `INSERT INTO support_principals
        (principal_id,principal_type,status,display_name,email_normalized,created_at,updated_at)
        VALUES ('admin-seed','admin','active','Seed Admin','admin@example.com',?,?)`,
    ).bind(createdAt, createdAt).run();
    await database?.prepare(
      `INSERT INTO support_staff_invitations
        (invitation_id,email_normalized,display_name,role,token_hash,created_by_principal_id,created_at,expires_at)
        VALUES ('invite-pending','customer104@example.com','New Agent','agent','${"a".repeat(64)}','admin-seed',?,?)`,
    ).bind(createdAt, now + 3600).run();

    const response = await exchange(db, "104", "nonce-customer-104-pending-staff");
    expect(response?.status).toBe(409);
    expect(await response?.json()).toMatchObject({ error: "staff_invitation_pending" });
    const customerCount = await database?.prepare(
      "SELECT COUNT(*) AS total FROM support_principals WHERE principal_type='customer'",
    ).first<{ total: number }>();
    expect(customerCount?.total).toBe(0);
  });
  it("does not let an expired staff invitation block customer sign-in", async () => {
    const db = await setup();
    const createdAt = new Date((now - 7200) * 1000).toISOString();
    await database?.prepare(
      `INSERT INTO support_principals
        (principal_id,principal_type,status,display_name,email_normalized,created_at,updated_at)
        VALUES ('admin-seed-expired','admin','active','Seed Admin','admin-expired@example.com',?,?)`,
    ).bind(createdAt, createdAt).run();
    await database?.prepare(
      `INSERT INTO support_staff_invitations
        (invitation_id,email_normalized,display_name,role,token_hash,created_by_principal_id,created_at,expires_at)
        VALUES ('invite-expired','customer105@example.com','Expired Agent','agent','${"b".repeat(64)}','admin-seed-expired',?,?)`,
    ).bind(createdAt, now - 3600).run();

    const response = await exchange(db, "105", "nonce-customer-105-expired-staff-invite");
    expect(response?.status).toBe(201);
    const body = await response?.json() as { data: { created: boolean } };
    expect(body.data.created).toBe(true);
  });

});
