import { afterEach, describe, expect, it } from "vitest";
import { applyMigrations } from "../src/db/migrations";
import { migrations } from "../src/db/registry";
import { declineLiveChat } from "../src/support/live-chat-decline";
import { acceptLiveChat } from "../src/support/live-chat-accept";
import { routeWaitingLiveChat } from "../src/support/live-chat-routing";
import { getCustomerCurrentLiveChat } from "../src/support/live-chat-customer";
import { endCustomerLiveChat, endLiveChat } from "../src/support/live-chat-lifecycle";
import { SQLiteD1 } from "./sqlite-d1";

describe("live-chat decline and rerouting against SQLite", () => {
  let database: SQLiteD1 | undefined;

  afterEach(() => database?.close());

  it("reroutes supervisor-declined chat and counts each active chat once for multi-role agents", async () => {
    database = new SQLiteD1();
    const d1 = database as unknown as D1Database;
    const migrated = await applyMigrations(d1, migrations);
    expect(migrated.applied).toHaveLength(migrations.length);

    const now = new Date("2026-12-05T12:00:00.000Z");
    const at = now.toISOString();
    const insertPrincipal = database.prepare(
      "INSERT INTO support_principals (principal_id,principal_type,status,display_name,created_at,updated_at) VALUES (?,?,'active',?,?,?)",
    );
    await insertPrincipal.bind("customer-1", "customer", "Customer", at, at).run();
    await insertPrincipal.bind("agent-a", "agent", "Agent A", at, at).run();
    await insertPrincipal.bind("agent-b", "agent", "Agent B", at, at).run();
    await insertPrincipal.bind("agent-c", "agent", "Agent C", at, at).run();
    await insertPrincipal.bind("supervisor-1", "agent", "Supervisor", at, at).run();

    const role = database.prepare(
      "INSERT INTO principal_roles (assignment_id,principal_id,role,granted_at) VALUES (?,?,?,?)",
    );
    await role.bind("role-a", "agent-a", "agent", at).run();
    await role.bind("role-b", "agent-b", "agent", at).run();
    await role.bind("role-b-supervisor", "agent-b", "supervisor", at).run();
    await role.bind("role-supervisor", "supervisor-1", "supervisor", at).run();

    const presence = database.prepare(
      "INSERT INTO support_agent_presence (principal_id,is_available,last_seen_at,force_logged_out,updated_at,timezone) VALUES (?,1,?,0,?,'UTC')",
    );
    await presence.bind("agent-a", at, at).run();
    await presence.bind("agent-b", at, at).run();

    await database.prepare(
      "INSERT INTO support_conversations (conversation_id,principal_id,conversation_type,status,title,created_at,updated_at) VALUES ('conversation-1','customer-1','human','active','Live chat',?,?)",
    ).bind(at, at).run();
    await database.prepare(
      "INSERT INTO support_live_chat_requests (live_chat_id,conversation_id,customer_principal_id,status,assigned_agent_principal_id,requested_at,accepted_at,updated_at) VALUES ('chat-1','conversation-1','customer-1','accepted','agent-a',?,?,?)",
    ).bind(at, at, at).run();
    await database.prepare(
      "INSERT INTO support_conversation_participants (conversation_id,principal_id,participant_role,joined_at) VALUES ('conversation-1','agent-a','agent',?)",
    ).bind(at).run();
    await database.prepare(
      "INSERT INTO support_conversation_participants (conversation_id,principal_id,participant_role,joined_at) VALUES ('conversation-1','agent-c','agent',?)",
    ).bind(at).run();
    const restoredAcceptedChat = await getCustomerCurrentLiveChat(d1, "customer-1");
    expect(restoredAcceptedChat).toMatchObject({
      liveChatId: "chat-1",
      conversationId: "conversation-1",
      status: "accepted",
      assignedAgentPrincipalId: "agent-a",
      assignedAgentName: "Agent A",
      acceptedAt: at,
    });

    // Agent B has two genuinely active chats and two active roles. The role
    // join used by the old candidate query multiplied these rows to four,
    // incorrectly making B appear over capacity.
    for (const suffix of ["x", "y"]) {
      await database.prepare(
        "INSERT INTO support_conversations (conversation_id,principal_id,conversation_type,status,title,created_at,updated_at) VALUES (?,?, 'human','active','Existing chat',?,?)",
      ).bind("conversation-"+suffix, "customer-1", at, at).run();
      await database.prepare(
        "INSERT INTO support_live_chat_requests (live_chat_id,conversation_id,customer_principal_id,status,assigned_agent_principal_id,requested_at,accepted_at,updated_at) VALUES (?,?, 'customer-1','accepted','agent-b',?,?,?)",
      ).bind("chat-"+suffix, "conversation-"+suffix, at, at, at).run();
    }

    const declined = await declineLiveChat(d1, {
      liveChatId: "chat-1",
      agentPrincipalId: "supervisor-1",
      canDeclineAny: true,
    }, now);
    expect(declined.declinedByPrincipalId).toBe("supervisor-1");

    const declineRow = await database.prepare(
      "SELECT agent_principal_id AS agentPrincipalId FROM support_live_chat_declines WHERE live_chat_id='chat-1'",
    ).first<{ agentPrincipalId: string }>();
    expect(declineRow?.agentPrincipalId).toBe("agent-a");

    const assignment = await routeWaitingLiveChat(d1, "chat-1", now);
    expect(assignment).toEqual({ status: "accepted", assignedAgentPrincipalId: "agent-b" });

    const request = await database.prepare(
      "SELECT status,assigned_agent_principal_id AS assignedAgentPrincipalId FROM support_live_chat_requests WHERE live_chat_id='chat-1'",
    ).first<{ status: string; assignedAgentPrincipalId: string }>();
    expect(request).toEqual({ status: "accepted", assignedAgentPrincipalId: "agent-b" });

    const participants = await database.prepare(
      "SELECT principal_id AS principalId,left_at AS leftAt FROM support_conversation_participants WHERE conversation_id='conversation-1' ORDER BY principal_id",
    ).all<{ principalId: string; leftAt: string | null }>();
    expect(participants.results).toEqual([
      { principalId: "agent-a", leftAt: at },
      { principalId: "agent-b", leftAt: null },
      { principalId: "agent-c", leftAt: null },
    ]);

    // Verify the manual accept path against the same migrated SQLite schema.
    // Agent A is now free; Agent B is at the three-chat limit.
    await database.prepare(
      "INSERT INTO support_conversations (conversation_id,principal_id,conversation_type,status,title,created_at,updated_at) VALUES ('conversation-accept','customer-1','human','active','Accept test',?,?)",
    ).bind(at, at).run();
    await database.prepare(
      "INSERT INTO support_live_chat_requests (live_chat_id,conversation_id,customer_principal_id,status,assigned_agent_principal_id,requested_at,accepted_at,updated_at) VALUES ('chat-accept','conversation-accept','customer-1','waiting',NULL,?,NULL,?)",
    ).bind(at, at).run();

    const accepted = await acceptLiveChat(d1, {
      liveChatId: "chat-accept",
      agentPrincipalId: "agent-a",
    }, now);
    expect(accepted).toMatchObject({
      liveChatId: "chat-accept",
      conversationId: "conversation-accept",
      status: "accepted",
      acceptedAt: at,
    });

    const acceptedParticipants = await database.prepare(
      "SELECT principal_id AS principalId,left_at AS leftAt FROM support_conversation_participants WHERE conversation_id='conversation-accept'",
    ).all<{ principalId: string; leftAt: string | null }>();
    expect(acceptedParticipants.results).toEqual([
      { principalId: "agent-a", leftAt: null },
    ]);

    await expect(acceptLiveChat(d1, {
      liveChatId: "chat-accept",
      agentPrincipalId: "agent-b",
    }, now)).rejects.toMatchObject({
      status: 409,
      code: "agent_live_chat_capacity_reached",
    });

    const acceptedOutbox = await database.prepare(
      "SELECT COUNT(*) AS total FROM support_outbox WHERE event_key='live_chat.accepted:chat-accept'",
    ).first<{ total: number }>();
    expect(Number(acceptedOutbox?.total)).toBe(1);

    // Two agents attempt to claim the same waiting chat concurrently. The
    // guarded update must produce one winner and one side-effect set only.
    await database.prepare(
      "INSERT INTO support_conversations (conversation_id,principal_id,conversation_type,status,title,created_at,updated_at) VALUES ('conversation-race','customer-1','human','active','Concurrent accept',?,?)",
    ).bind(at, at).run();
    await database.prepare(
      "INSERT INTO support_live_chat_requests (live_chat_id,conversation_id,customer_principal_id,status,assigned_agent_principal_id,requested_at,accepted_at,updated_at) VALUES ('chat-race','conversation-race','customer-1','waiting',NULL,?,NULL,?)",
    ).bind(at, at).run();

    const claimResults = await Promise.allSettled([
      acceptLiveChat(d1, { liveChatId: "chat-race", agentPrincipalId: "agent-a" }, now),
      acceptLiveChat(d1, { liveChatId: "chat-race", agentPrincipalId: "agent-c" }, now),
    ]);
    const winners = claimResults.filter(result => result.status === "fulfilled");
    const losers = claimResults.filter(result => result.status === "rejected");
    expect(winners).toHaveLength(1);
    expect(losers).toHaveLength(1);

    const raceWinner = await database.prepare(
      "SELECT assigned_agent_principal_id AS agentPrincipalId,status FROM support_live_chat_requests WHERE live_chat_id='chat-race'",
    ).first<{ agentPrincipalId: string; status: string }>();
    expect(raceWinner?.status).toBe("accepted");
    expect(["agent-a", "agent-c"]).toContain(raceWinner?.agentPrincipalId);

    const raceOutbox = await database.prepare(
      "SELECT COUNT(*) AS total FROM support_outbox WHERE event_key='live_chat.accepted:chat-race'",
    ).first<{ total: number }>();
    expect(Number(raceOutbox?.total)).toBe(1);

    const raceParticipants = await database.prepare(
      "SELECT principal_id AS principalId FROM support_conversation_participants WHERE conversation_id='conversation-race' AND participant_role='agent' AND left_at IS NULL",
    ).all<{ principalId: string }>();
    expect(raceParticipants.results).toEqual([{ principalId: raceWinner?.agentPrincipalId }]);

    // Automatic routing must leave a request waiting when every available
    // eligible agent is already at the three-chat ceiling.
    const agentAActive = await database.prepare(
      "SELECT COUNT(*) AS total FROM support_live_chat_requests WHERE assigned_agent_principal_id='agent-a' AND status='accepted'",
    ).first<{ total: number }>();
    for (let index = Number(agentAActive?.total ?? 0); index < 3; index++) {
      const suffix = "capacity-a-" + index;
      await database.prepare(
        "INSERT INTO support_conversations (conversation_id,principal_id,conversation_type,status,title,created_at,updated_at) VALUES (?, 'customer-1','human','active','Capacity fixture',?,?)",
      ).bind("conversation-" + suffix, at, at).run();
      await database.prepare(
        "INSERT INTO support_live_chat_requests (live_chat_id,conversation_id,customer_principal_id,status,assigned_agent_principal_id,requested_at,accepted_at,updated_at) VALUES (?,?,'customer-1','accepted','agent-a',?,?,?)",
      ).bind("chat-" + suffix, "conversation-" + suffix, at, at, at).run();
    }

    await database.prepare(
      "INSERT INTO support_conversations (conversation_id,principal_id,conversation_type,status,title,created_at,updated_at) VALUES ('conversation-capacity-wait','customer-1','human','active','Capacity wait',?,?)",
    ).bind(at, at).run();
    await database.prepare(
      "INSERT INTO support_live_chat_requests (live_chat_id,conversation_id,customer_principal_id,status,assigned_agent_principal_id,requested_at,accepted_at,updated_at) VALUES ('chat-capacity-wait','conversation-capacity-wait','customer-1','waiting',NULL,?,NULL,?)",
    ).bind(at, at).run();

    const capacityRoute = await routeWaitingLiveChat(d1, "chat-capacity-wait", now);
    expect(capacityRoute).toEqual({ status: "waiting", assignedAgentPrincipalId: null });
    const capacityCounts = await database.prepare(
      "SELECT assigned_agent_principal_id AS agentPrincipalId, COUNT(*) AS total FROM support_live_chat_requests WHERE status='accepted' AND assigned_agent_principal_id IN ('agent-a','agent-b') GROUP BY assigned_agent_principal_id",
    ).all<{ agentPrincipalId: string; total: number }>();
    expect(capacityCounts.results).toEqual([
      { agentPrincipalId: "agent-a", total: 3 },
      { agentPrincipalId: "agent-b", total: 3 },
    ]);

    // Agent closure must release the accepted assignment and end active
    // participation without leaving capacity occupied.
    const agentEnded = await endLiveChat(d1, {
      liveChatId: "chat-accept",
      actorPrincipalId: "agent-a",
      canEndAny: false,
    }, now);
    expect(agentEnded).toMatchObject({ liveChatId: "chat-accept", status: "ended", endedAt: at });

    const endedAgentRequest = await database.prepare(
      "SELECT status,assigned_agent_principal_id AS assignedAgentPrincipalId,ended_at AS endedAt FROM support_live_chat_requests WHERE live_chat_id='chat-accept'",
    ).first<{ status: string; assignedAgentPrincipalId: string | null; endedAt: string }>();
    expect(endedAgentRequest).toEqual({ status: "ended", assignedAgentPrincipalId: "agent-a", endedAt: at });

    const endedAgentConversation = await database.prepare(
      "SELECT status FROM support_conversations WHERE conversation_id='conversation-accept'",
    ).first<{ status: string }>();
    expect(endedAgentConversation?.status).toBe("closed");

    const endedAgentParticipant = await database.prepare(
      "SELECT left_at AS leftAt FROM support_conversation_participants WHERE conversation_id='conversation-accept' AND principal_id='agent-a'",
    ).first<{ leftAt: string | null }>();
    expect(endedAgentParticipant?.leftAt).toBe(at);

    const agentEndOutbox = await database.prepare(
      "SELECT COUNT(*) AS total FROM support_outbox WHERE event_key='live_chat.ended:chat-accept'",
    ).first<{ total: number }>();
    expect(Number(agentEndOutbox?.total)).toBe(1);

    // A customer can also close a waiting request before an agent accepts it.
    const customerEnded = await endCustomerLiveChat(d1, {
      liveChatId: "chat-capacity-wait",
      customerPrincipalId: "customer-1",
    }, now);
    expect(customerEnded).toMatchObject({ liveChatId: "chat-capacity-wait", status: "ended", endedAt: at });

    const endedCustomerConversation = await database.prepare(
      "SELECT status FROM support_conversations WHERE conversation_id='conversation-capacity-wait'",
    ).first<{ status: string }>();
    expect(endedCustomerConversation?.status).toBe("closed");

    const endedCustomerRequest = await database.prepare(
      "SELECT status FROM support_live_chat_requests WHERE live_chat_id='chat-capacity-wait'",
    ).first<{ status: string }>();
    expect(endedCustomerRequest?.status).toBe("expired");

    const customerEndOutbox = await database.prepare(
      "SELECT COUNT(*) AS total FROM support_outbox WHERE event_key='live_chat.customer_ended:chat-capacity-wait'",
    ).first<{ total: number }>();
    expect(Number(customerEndOutbox?.total)).toBe(1);

    await database.prepare("INSERT INTO support_principals (principal_id, principal_type, status, display_name, created_at, updated_at) VALUES ('customer-cancelled', 'customer', 'active', 'Cancelled Customer', ?, ?)").bind(at, at).run();
    await database.prepare("UPDATE support_live_chat_requests SET customer_principal_id='customer-cancelled' WHERE live_chat_id='chat-capacity-wait'").run();
    const restoredCustomerChat = await getCustomerCurrentLiveChat(d1, "customer-cancelled");
    expect(restoredCustomerChat).toMatchObject({
      liveChatId: "chat-capacity-wait",
      status: "expired",
      endedAt: at,
      assignedAgentPrincipalId: null,
    });

  });
});