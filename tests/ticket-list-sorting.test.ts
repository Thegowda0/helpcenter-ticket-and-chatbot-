import { afterEach, describe, expect, it } from "vitest";
import { applyMigrations } from "../src/db/migrations";
import { migrations } from "../src/db/registry";
import { handleRequest } from "../src/app";
import { SQLiteD1 } from "./sqlite-d1";

describe("support ticket list sorting", () => {
  let database: SQLiteD1 | undefined;
  afterEach(() => { database?.close(); });

  async function staffSession() {
    database = new SQLiteD1();
    const db = database as unknown as D1Database;
    await applyMigrations(db, migrations);
    const at = "2026-12-10T10:00:00.000Z";
    const token = "A".repeat(43);
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
    const tokenHash = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
    await database.prepare(
      "INSERT INTO support_principals (principal_id,principal_type,status,display_name,created_at,updated_at) VALUES ('agent-1','agent','active','Agent One',?,?)",
    ).bind(at, at).run();
    await database.prepare(
      "INSERT INTO principal_roles (assignment_id,principal_id,role,granted_at) VALUES ('role-agent-1','agent-1','agent',?)",
    ).bind(at).run();
    await database.prepare(
      "INSERT INTO support_sessions (session_id,token_hash,principal_id,issued_at,expires_at,revoked_at,last_seen_at) VALUES ('session-agent-1',?,'agent-1',1700000000,2000000000,NULL,1700000000)",
    ).bind(tokenHash).run();

    const tickets = [
      { id: "ticket-1", number: "HC-2026-000001", created: "2026-12-01T09:00:00.000Z", activity: "2026-12-01T10:00:00.000Z" },
      { id: "ticket-2", number: "HC-2026-000002", created: "2026-12-03T09:00:00.000Z", activity: "2026-12-04T10:00:00.000Z" },
      { id: "ticket-3", number: "HC-2026-000003", created: "2026-12-02T09:00:00.000Z", activity: "2026-12-03T10:00:00.000Z" },
      { id: "ticket-4", number: "HC-2026-000004", created: "2026-12-04T09:00:00.000Z", activity: "2026-12-04T10:00:00.000Z" },
    ];
    for (const ticket of tickets) {
      await database.prepare(
        "INSERT INTO support_tickets (ticket_id,ticket_number,subject,status,priority,last_activity_at,created_at,updated_at) VALUES (?,?,?,'active','normal',?,?,?)",
      ).bind(ticket.id, ticket.number, "Ticket " + ticket.id, ticket.activity, ticket.created, at).run();
    }
    return { db, token };
  }

  async function list(db: D1Database, token: string, query = "") {
    const response = await handleRequest(new Request("https://support.test/v1/tickets" + query, {
      headers: { authorization: "Bearer " + token },
    }), { APP_ENV: "local", DB: db } as never);
    return {
      response,
      body: await response.json() as {
        data?: {
          items: Array<{ ticketId: string; createdAt: string; lastActivityAt: string }>;
          nextCursor?: { before: string; beforeId: string } | null;
        };
        error?: string;
      },
    };
  }

  it("preserves recent activity ordering by default and supports both directions", async () => {
    const { db, token } = await staffSession();
    const defaults = await list(db, token);
    expect(defaults.response.status).toBe(200);
    expect(defaults.body.data?.items.map(ticket => ticket.ticketId)).toEqual(["ticket-4", "ticket-2", "ticket-3", "ticket-1"]);

    const oldest = await list(db, token, "?sort=activity_asc");
    expect(oldest.response.status).toBe(200);
    expect(oldest.body.data?.items.map(ticket => ticket.ticketId)).toEqual(["ticket-1", "ticket-3", "ticket-2", "ticket-4"]);
  });

  it("sorts by creation date and uses the selected sort for cursor pagination", async () => {
    const { db, token } = await staffSession();
    const created = await list(db, token, "?sort=created_desc");
    expect(created.body.data?.items.map(ticket => ticket.ticketId)).toEqual(["ticket-4", "ticket-2", "ticket-3", "ticket-1"]);

    const firstPage = await list(db, token, "?sort=activity_asc&limit=2");
    expect(firstPage.body.data?.items.map(ticket => ticket.ticketId)).toEqual(["ticket-1", "ticket-3"]);
    expect(firstPage.body.data?.nextCursor).toMatchObject({
      before: "2026-12-03T10:00:00.000Z",
      beforeId: "ticket-3",
    });
    const cursor = firstPage.body.data?.nextCursor;
    expect(cursor).toBeTruthy();
    const secondPage = await list(db, token, "?sort=activity_asc&limit=2&before=" + encodeURIComponent(cursor!.before) + "&beforeId=" + encodeURIComponent(cursor!.beforeId));
    expect(secondPage.body.data?.items.map(ticket => ticket.ticketId)).toEqual(["ticket-2", "ticket-4"]);
  });

  it("rejects unknown sort values", async () => {
    const { db, token } = await staffSession();
    const response = await list(db, token, "?sort=priority_desc");
    expect(response.response.status).toBe(400);
    expect(response.body.error).toBe("invalid_ticket_sort");
  });
});
