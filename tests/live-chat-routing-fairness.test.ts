import { afterEach, describe, expect, it } from "vitest";
import { applyMigrations } from "../src/db/migrations";
import { migrations } from "../src/db/registry";
import { routeWaitingLiveChat } from "../src/support/live-chat-routing";
import { SQLiteD1 } from "./sqlite-d1";

describe("live-chat routing fairness", () => {
  let database: SQLiteD1 | undefined;
  afterEach(() => database?.close());

  it("prefers the agent whose previous assignment is oldest when active workloads tie", async () => {
    database = new SQLiteD1();
    const d1 = database as unknown as D1Database;
    await applyMigrations(d1, migrations);
    const now = new Date("2026-12-07T12:00:00.000Z");
    const at = now.toISOString();
    const olderAssignment = "2026-12-07T10:00:00.000Z";
    const newerAssignment = "2026-12-07T11:00:00.000Z";
    const endedAt = "2026-12-07T11:30:00.000Z";

    await database.prepare(
      "INSERT INTO support_principals (principal_id,principal_type,status,display_name,created_at,updated_at) VALUES ('customer-1','customer','active','Customer',?,?),( 'agent-a','agent','active','Agent A',?,?),( 'agent-z','agent','active','Agent Z',?,?)",
    ).bind(at,at,at,at,at,at).run();
    await database.prepare(
      "INSERT INTO principal_roles (assignment_id,principal_id,role,granted_at) VALUES ('role-a','agent-a','agent',?),('role-z','agent-z','agent',?)",
    ).bind(at,at).run();
    await database.prepare(
      "INSERT INTO support_agent_presence (principal_id,is_available,last_seen_at,force_logged_out,updated_at,timezone) VALUES ('agent-a',1,?,0,?,'UTC'),('agent-z',1,?,0,?,'UTC')",
    ).bind(at,at,at,at).run();

    await database.prepare(
      "INSERT INTO support_conversations (conversation_id,principal_id,conversation_type,status,title,created_at,updated_at) VALUES ('conversation-old-a','customer-1','human','closed','Old A',?,?),('conversation-old-z','customer-1','human','closed','Old Z',?,?),('conversation-waiting','customer-1','human','active','New request',?,?)",
    ).bind(at,at,at,at,at,at).run();
    await database.prepare(
      "INSERT INTO support_live_chat_requests (live_chat_id,conversation_id,customer_principal_id,status,assigned_agent_principal_id,requested_at,accepted_at,ended_at,updated_at) VALUES ('old-chat-a','conversation-old-a','customer-1','ended','agent-a',?,?,?,?),('old-chat-z','conversation-old-z','customer-1','ended','agent-z',?,?,?,?),('waiting-chat','conversation-waiting','customer-1','waiting',NULL,?,NULL,NULL,?)",
    ).bind(olderAssignment,newerAssignment,endedAt,at,olderAssignment,newerAssignment,endedAt,at,at,at).run();
    await database.prepare(
      "INSERT INTO support_live_chat_assignments (assignment_id,live_chat_id,agent_principal_id,assigned_by_principal_id,assignment_type,assigned_at,ended_at) VALUES ('history-a','old-chat-a','agent-a',NULL,'automatic',?,?),('history-z','old-chat-z','agent-z',NULL,'automatic',?,?)",
    ).bind(newerAssignment,endedAt,olderAssignment,endedAt).run();

    const routed = await routeWaitingLiveChat(d1, "waiting-chat", now);
    expect(routed).toEqual({ status: "accepted", assignedAgentPrincipalId: "agent-z" });
    const assigned = await database.prepare(
      "SELECT assigned_agent_principal_id AS agent,status FROM support_live_chat_requests WHERE live_chat_id='waiting-chat'",
    ).first<{agent:string;status:string}>();
    expect(assigned).toEqual({agent:"agent-z",status:"accepted"});
  });
});
