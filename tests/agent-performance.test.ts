import { afterEach, describe, expect, it } from "vitest";
import { handleRequest } from "../src/app";
import { getAgentPerformance } from "../src/support/agent-performance";
import { applyMigrations } from "../src/db/migrations";
import { migrations } from "../src/db/registry";
import { SQLiteD1 } from "./sqlite-d1";

describe("agent performance analytics", () => {
  let sqlite: SQLiteD1 | undefined;
  afterEach(() => sqlite?.close());

  async function setup() {
    sqlite = new SQLiteD1();
    const db = sqlite as unknown as D1Database;
    await applyMigrations(db, migrations);
    const at = "2026-12-09T10:00:00.000Z";

    const principals = [
      ["customer-1", "customer", "customer"],
      ["agent-1", "agent", "agent"],
      ["agent-2", "agent", "agent"],
      ["supervisor-1", "agent", "supervisor"],
    ] as const;
    for (const [principalId, type, role] of principals) {
      await sqlite.prepare(
        "INSERT INTO support_principals(principal_id,principal_type,status,display_name,created_at,updated_at) VALUES (?,?, 'active',?,?,?)",
      ).bind(principalId, type, principalId, at, at).run();
      if (role !== "customer") {
        await sqlite.prepare(
          "INSERT INTO principal_roles(assignment_id,principal_id,role,granted_at) VALUES (?,?,?,?)",
        ).bind("role-" + principalId, principalId, role, at).run();
      } else {
        await sqlite.prepare(
          "INSERT INTO principal_roles(assignment_id,principal_id,role,granted_at) VALUES (?,?,?,?)",
        ).bind("role-" + principalId, principalId, "customer", at).run();
      }
    }

    await sqlite.prepare(
      "INSERT INTO support_conversations(conversation_id,principal_id,conversation_type,status,title,created_at,updated_at) VALUES ('conv-first','customer-1','human','active','First response ticket',?,?),('conv-open','customer-1','human','active','Open ticket',?,?),('conv-chat','customer-1','human','active','Live chat',?,?)",
    ).bind(at, at, at, at, at, at).run();

    await sqlite.prepare(
      "INSERT INTO support_tickets(ticket_id,ticket_number,customer_principal_id,human_conversation_id,subject,status,priority,assigned_agent_principal_id,first_response_due_at,resolution_due_at,last_activity_at,created_at,updated_at) VALUES ('ticket-first','T-101','customer-1','conv-first','First response','active','normal','agent-1',?,?,?, ?,?),('ticket-open','T-102','customer-1','conv-open','Open work','active','high','agent-1',?,?,?, ?,?),('ticket-closed','T-103','customer-1',NULL,'Closed work','closed','normal','agent-2',NULL,NULL,?,?,?)",
    ).bind(at, at, at, at, at, at, at, at, at, at, at, at, at).run();

    await sqlite.prepare(
      "INSERT INTO support_messages(message_id,conversation_id,ticket_id,conversation_sequence,ticket_sequence,sender_principal_id,sender_type,visibility,message_kind,content,created_at) VALUES ('customer-start','conv-first','ticket-first',1,1,'customer-1','customer','public','message','Initial concern',?),('first-response','conv-first','ticket-first',2,2,'agent-1','agent','public','message','First response',?),('public-reply','conv-first','ticket-first',3,3,'agent-1','agent','public','message','Follow-up reply',?),('internal-note','conv-first','ticket-first',4,4,'agent-1','agent','internal','internal_note','Private note',?)",
    ).bind(
      "2026-12-09T10:00:00.000Z",
      "2026-12-09T10:05:00.000Z",
      "2026-12-09T10:08:00.000Z",
      "2026-12-09T10:09:00.000Z",
    ).run();

    await sqlite.prepare(
      "UPDATE support_tickets SET closed_at=?,closed_by_principal_id='agent-1',resolved_at=? WHERE ticket_id='ticket-closed'",
    ).bind("2026-12-09T11:00:00.000Z", "2026-12-09T11:00:00.000Z").run();

    await sqlite.prepare(
      "INSERT INTO support_ticket_sla_breaches(breach_id,ticket_id,metric,due_at,breached_at,assigned_agent_principal_id,created_at) VALUES ('breach-1','ticket-open','first_response','2026-12-09T10:30:00.000Z','2026-12-09T10:31:00.000Z','agent-1','2026-12-09T10:31:00.000Z')",
    ).run();

    await sqlite.prepare(
      "INSERT INTO support_live_chat_requests(live_chat_id,conversation_id,customer_principal_id,status,assigned_agent_principal_id,requested_at,accepted_at,ended_at,updated_at) VALUES ('chat-ended','conv-chat','customer-1','ended','agent-1','2026-12-09T09:55:00.000Z','2026-12-09T10:00:00.000Z','2026-12-09T10:15:00.000Z','2026-12-09T10:15:00.000Z')",
    ).run();

    async function createSession(principalId: string, sessionId: string, tokenChar: string) {
      const token = tokenChar.repeat(43);
      const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
      const hash = Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
      await sqlite?.prepare(
        "INSERT INTO support_sessions(session_id,token_hash,principal_id,issued_at,expires_at,revoked_at,last_seen_at) VALUES (?,?,?,1790000000,2000000000,NULL,1790000000)",
      ).bind(sessionId, hash, principalId).run();
      return token;
    }
    const supervisorToken = await createSession("supervisor-1", "session-supervisor", "S");
    const agentToken = await createSession("agent-1", "session-agent", "A");
    return { db, supervisorToken, agentToken };
  }

  it("calculates ticket, response, closure, live-chat and SLA metrics from source records", async () => {
    const { db } = await setup();
    const result = await getAgentPerformance(db, {
      days: 7,
      now: new Date("2026-12-10T00:00:00.000Z"),
    });
    expect(result).toMatchObject({ windowDays: 7, items: expect.any(Array) });
    const agent = result.items.find((item) => item.principalId === "agent-1");
    expect(agent).toMatchObject({
      displayName: "agent-1",
      openTickets: 2,
      publicReplies: 2,
      firstResponses: 1,
      averageFirstResponseMinutes: 5,
      ticketsClosed: 1,
      chatsAccepted: 1,
      chatsEnded: 1,
      slaBreaches: 1,
    });
    expect(result.items.find((item) => item.principalId === "agent-2")).toMatchObject({
      openTickets: 0, publicReplies: 0, firstResponses: 0, ticketsClosed: 0,
      chatsAccepted: 0, chatsEnded: 0, slaBreaches: 0,
    });
    sqlite?.close();
  });

  it("accepts only supported analytics windows", async () => {
    const { db } = await setup();
    await expect(getAgentPerformance(db, { days: 14 })).rejects.toMatchObject({
      status: 400, code: "invalid_agent_performance_window",
    });
    sqlite?.close();
  });

  it("requires supervisor or administrator access for the performance endpoint", async () => {
    const { db, supervisorToken, agentToken } = await setup();
    const supervisor = await handleRequest(new Request("https://support.test/v1/admin/agents/performance?days=7", {
      headers: { authorization: `Bearer ${supervisorToken}` },
    }), { DB: db } as never);
    expect(supervisor.status).toBe(200);
    expect(await supervisor.json()).toMatchObject({ data: { windowDays: 7 } });

    const agent = await handleRequest(new Request("https://support.test/v1/admin/agents/performance?days=7", {
      headers: { authorization: `Bearer ${agentToken}` },
    }), { DB: db } as never);
    expect(agent.status).toBe(403);
    sqlite?.close();
  });
});
