import { afterEach, describe, expect, it } from "vitest";
import { applyMigrations } from "../src/db/migrations";
import { migrations } from "../src/db/registry";
import { handleRequest } from "../src/app";
import { SQLiteD1 } from "./sqlite-d1";

type Actor = "customer" | "agent" | "supervisor" | "admin";

describe("admin ticket management authorization", () => {
  let database: SQLiteD1 | undefined;
  afterEach(() => database?.close());

  async function setup() {
    database = new SQLiteD1();
    const db = database as unknown as D1Database;
    await applyMigrations(db, migrations);
    const now = Math.floor(Date.now() / 1000);
    const at = new Date(now * 1000).toISOString();
    const actors: Record<Actor, { principalId: string; token: string; principalType: "customer" | "agent" | "admin"; role: Actor }> = {
      customer: { principalId: "customer-1", token: "C".repeat(43), principalType: "customer", role: "customer" },
      agent: { principalId: "agent-1", token: "A".repeat(43), principalType: "agent", role: "agent" },
      supervisor: { principalId: "supervisor-1", token: "S".repeat(43), principalType: "admin", role: "supervisor" },
      admin: { principalId: "admin-1", token: "D".repeat(43), principalType: "admin", role: "admin" },
    };

    for (const actor of Object.values(actors)) {
      const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(actor.token));
      const tokenHash = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
      await database.prepare(
        "INSERT INTO support_principals (principal_id,principal_type,status,display_name,created_at,updated_at) VALUES (?,?, 'active', ?, ?, ?)",
      ).bind(actor.principalId, actor.principalType, actor.role, at, at).run();
      await database.prepare(
        "INSERT INTO principal_roles (assignment_id,principal_id,role,granted_at) VALUES (?,?,?,?)",
      ).bind("role-" + actor.principalId, actor.principalId, actor.role, at).run();
      await database.prepare(
        "INSERT INTO support_sessions (session_id,token_hash,principal_id,issued_at,expires_at,revoked_at,last_seen_at) VALUES (?,?,?,?,?,NULL,?)",
      ).bind("session-" + actor.principalId, tokenHash, actor.principalId, now - 30, now + 3600, now).run();
    }
    return { db, actors };
  }

  async function call(db: D1Database, token: string, method: "GET" | "POST", path: string, body?: unknown) {
    const response = await handleRequest(new Request("https://support.test" + path, {
      method,
      headers: {
        authorization: "Bearer " + token,
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }), { APP_ENV: "local", DB: db } as never);
    return { response, body: await response?.json() as { error?: string; data?: { items?: Array<{ principalId: string }> } } };
  }

  it("restricts agent assignment target discovery to supervisors and administrators", async () => {
    const { db, actors } = await setup();
    for (const role of ["customer", "agent"] as const) {
      const result = await call(db, actors[role].token, "GET", "/v1/agent/ticket-assignment-targets");
      expect(result.response?.status).toBe(403);
      expect(result.body.error).toBe("insufficient_permissions");
    }

    for (const role of ["supervisor", "admin"] as const) {
      const result = await call(db, actors[role].token, "GET", "/v1/agent/ticket-assignment-targets");
      expect(result.response?.status).toBe(200);
      expect(result.body.data?.items?.map(item => item.principalId)).toEqual(["admin-1", "agent-1", "supervisor-1"]);
    }
  });

  it("prevents customers and ordinary agents from using manual assignment", async () => {
    const { db, actors } = await setup();
    for (const role of ["customer", "agent"] as const) {
      const result = await call(db, actors[role].token, "POST", "/v1/tickets/ticket-1/assignment", {
        agentPrincipalId: "agent-target",
        assignmentType: "manual",
      });
      expect(result.response?.status).toBe(403);
      expect(result.body.error).toBe("insufficient_permissions");
    }
  });

  it("allows supervisor and administrator roles to reach the assignment service", async () => {
    const { db, actors } = await setup();
    for (const role of ["supervisor", "admin"] as const) {
      const result = await call(db, actors[role].token, "POST", "/v1/tickets/ticket-1/assignment", {
        agentPrincipalId: "agent-target",
        assignmentType: "manual",
      });
      // A 404 from the assignment service proves the request passed the role gate.
      expect(result.response?.status).toBe(404);
      expect(result.body.error).toBe("ticket_not_found");
    }
  });
});
