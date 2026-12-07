import { afterEach, describe, expect, it } from "vitest";
import { applyMigrations } from "../src/db/migrations";
import { migrations } from "../src/db/registry";
import { acceptLiveChat } from "../src/support/live-chat-accept";
import { routeWaitingLiveChat } from "../src/support/live-chat-routing";
import { SQLiteD1 } from "./sqlite-d1";

describe("live-chat assignment race protection", () => {
  let database: SQLiteD1 | undefined;
  afterEach(() => database?.close());

  async function fixture() {
    database = new SQLiteD1();
    const d1 = database;
    await applyMigrations(d1 as unknown as D1Database, migrations);
    const at = "2026-12-05T12:00:00.000Z";
    await database.prepare(
      "INSERT INTO support_principals (principal_id,principal_type,status,display_name,created_at,updated_at) VALUES ('customer-1','customer','active','Customer',?,?),( 'agent-1','agent','active','Agent',?,?)",
    ).bind(at,at,at,at).run();
    await database.prepare(
      "INSERT INTO principal_roles (assignment_id,principal_id,role,granted_at) VALUES ('agent-role','agent-1','agent',?)",
    ).bind(at).run();
    await database.prepare(
      "INSERT INTO support_agent_presence (principal_id,is_available,last_seen_at,force_logged_out,updated_at,timezone) VALUES ('agent-1',1,?,0,?,'UTC')",
    ).bind(at,at).run();
    await database.prepare(
      "INSERT INTO support_conversations (conversation_id,principal_id,conversation_type,status,title,created_at,updated_at) VALUES ('conversation-1','customer-1','human','active','Chat',?,?)",
    ).bind(at,at).run();
    await database.prepare(
      "INSERT INTO support_live_chat_requests (live_chat_id,conversation_id,customer_principal_id,status,assigned_agent_principal_id,requested_at,accepted_at,updated_at) VALUES ('chat-1','conversation-1','customer-1','waiting',NULL,?,NULL,?)",
    ).bind(at,at).run();
    await database.prepare(
      "INSERT INTO support_conversation_participants (conversation_id,principal_id,participant_role,joined_at) VALUES ('conversation-1','customer-1','customer',?)",
    ).bind(at).run();
    return { d1: database, at };
  }

  function withBatchRace(
    d1: SQLiteD1,
    mutate: (raw: SQLiteD1) => Promise<void>,
  ): D1Database {
    return {
      prepare: d1.prepare.bind(d1),
      batch: async (statements: unknown[]) => {
        await mutate(d1);
        return d1.batch(statements);
      },
    } as unknown as D1Database;
  }

  async function expectStillWaiting() {
    const request = await database!.prepare(
      "SELECT status,assigned_agent_principal_id AS agent FROM support_live_chat_requests WHERE live_chat_id='chat-1'",
    ).first<{status:string;agent:string|null}>();
    expect(request).toEqual({status:"waiting",agent:null});
    const history = await database!.prepare(
      "SELECT COUNT(*) AS total FROM support_live_chat_assignments WHERE live_chat_id='chat-1'",
    ).first<{total:number}>();
    expect(Number(history?.total)).toBe(0);
    const participant = await database!.prepare(
      "SELECT COUNT(*) AS total FROM support_conversation_participants WHERE conversation_id='conversation-1' AND principal_id='agent-1' AND left_at IS NULL",
    ).first<{total:number}>();
    expect(Number(participant?.total)).toBe(0);
    const audit = await database!.prepare(
      "SELECT COUNT(*) AS total FROM support_audit_events WHERE target_id='chat-1' AND action IN ('live_chat.auto_assigned','live_chat.accepted')",
    ).first<{total:number}>();
    expect(Number(audit?.total)).toBe(0);
    const events = await database!.prepare(
      "SELECT COUNT(*) AS total FROM support_outbox WHERE aggregate_id='conversation-1' AND event_type='live_chat.accepted'",
    ).first<{total:number}>();
    expect(Number(events?.total)).toBe(0);
  }

  it("does not auto-route if the heartbeat lease or availability changes after candidate selection", async () => {
    const {d1,at}=await fixture();
    const raced=withBatchRace(d1,async raw=>{
      await raw.prepare("UPDATE support_agent_presence SET force_logged_out=1 WHERE principal_id='agent-1'").run();
    });
    await expect(routeWaitingLiveChat(raced,"chat-1",new Date(at))).resolves.toEqual({
      status:"waiting",assignedAgentPrincipalId:null,
    });
    await expectStillWaiting();
  });

  it("does not auto-route to a principal suspended after candidate selection", async () => {
    const {d1,at}=await fixture();
    const raced=withBatchRace(d1,async raw=>{
      await raw.prepare("UPDATE support_principals SET status='suspended' WHERE principal_id='agent-1'").run();
    });
    await expect(routeWaitingLiveChat(raced,"chat-1",new Date(at))).resolves.toEqual({
      status:"waiting",assignedAgentPrincipalId:null,
    });
    await expectStillWaiting();
  });

  it("does not auto-route when an agent fills the final chat slots after candidate selection", async () => {
    const {d1,at}=await fixture();
    const raced=withBatchRace(d1,async raw=>{
      for(const suffix of ["a","b","c"]){
        const conversationId="existing-conversation-"+suffix;
        await raw.prepare(
          "INSERT INTO support_conversations (conversation_id,principal_id,conversation_type,status,title,created_at,updated_at) VALUES (?, 'customer-1','human','active','Existing',?,?)",
        ).bind(conversationId,at,at).run();
        await raw.prepare(
          "INSERT INTO support_live_chat_requests (live_chat_id,conversation_id,customer_principal_id,status,assigned_agent_principal_id,requested_at,accepted_at,updated_at) VALUES (?,?,'customer-1','accepted','agent-1',?,?,?)",
        ).bind("existing-chat-"+suffix,conversationId,at,at,at).run();
      }
    });
    await expect(routeWaitingLiveChat(raced,"chat-1",new Date(at))).resolves.toEqual({
      status:"waiting",assignedAgentPrincipalId:null,
    });
    await expectStillWaiting();
  });

  it("rejects manual acceptance if the agent becomes unavailable before the write", async () => {
    const {d1,at}=await fixture();
    const raced=withBatchRace(d1,async raw=>{
      await raw.prepare("UPDATE support_agent_presence SET is_available=0 WHERE principal_id='agent-1'").run();
    });
    await expect(acceptLiveChat(raced,{liveChatId:"chat-1",agentPrincipalId:"agent-1"},new Date(at)))
      .rejects.toMatchObject({status:409,code:"agent_not_available"});
    await expectStillWaiting();
  });
});
