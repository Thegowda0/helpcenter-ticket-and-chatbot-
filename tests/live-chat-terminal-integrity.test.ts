import { afterEach, describe, expect, it } from "vitest";
import { applyMigrations } from "../src/db/migrations";
import { migrations } from "../src/db/registry";
import { declineLiveChat } from "../src/support/live-chat-decline";
import { endCustomerLiveChat, endLiveChat } from "../src/support/live-chat-lifecycle";
import { SQLiteD1 } from "./sqlite-d1";

describe("live-chat terminal transition idempotency", () => {
  let database: SQLiteD1 | undefined;
  afterEach(() => database?.close());

  async function fixture(status: "waiting" | "accepted") {
    database = new SQLiteD1();
    const d1 = database as unknown as D1Database;
    await applyMigrations(d1, migrations);
    const at = "2026-12-05T12:00:00.000Z";
    await database.prepare(
      "INSERT INTO support_principals (principal_id,principal_type,status,display_name,created_at,updated_at) VALUES ('customer-1','customer','active','Customer',?,?),( 'agent-1','agent','active','Agent',?,?)",
    ).bind(at,at,at,at).run();
    await database.prepare(
      "INSERT INTO principal_roles (assignment_id,principal_id,role,granted_at) VALUES ('agent-role','agent-1','agent',?)",
    ).bind(at).run();
    await database.prepare(
      "INSERT INTO support_conversations (conversation_id,principal_id,conversation_type,status,title,created_at,updated_at) VALUES ('conversation-1','customer-1','human','active','Chat',?,?)",
    ).bind(at,at).run();
    await database.prepare(
      "INSERT INTO support_live_chat_requests (live_chat_id,conversation_id,customer_principal_id,status,assigned_agent_principal_id,requested_at,accepted_at,updated_at) VALUES ('chat-1','conversation-1','customer-1',?,?,?, ?,?)",
    ).bind(status,status==="accepted"?"agent-1":null,at,status==="accepted"?at:null,at).run();
    await database.prepare(
      "INSERT INTO support_conversation_participants (conversation_id,principal_id,participant_role,joined_at) VALUES ('conversation-1','customer-1','customer',?)",
    ).bind(at).run();
    if(status==="accepted"){
      await database.prepare(
        "INSERT INTO support_conversation_participants (conversation_id,principal_id,participant_role,joined_at) VALUES ('conversation-1','agent-1','agent',?)",
      ).bind(at).run();
      await database.prepare(
        "INSERT INTO support_live_chat_assignments (assignment_id,live_chat_id,agent_principal_id,assigned_by_principal_id,assignment_type,assigned_at) VALUES ('assignment-1','chat-1','agent-1','agent-1','manual',?)",
      ).bind(at).run();
    }
    return {d1,at};
  }

  async function eventCounts() {
    const audit=await database!.prepare(
      "SELECT COUNT(*) AS total FROM support_audit_events WHERE target_type='live_chat' AND target_id='chat-1' AND action IN ('live_chat.ended','live_chat.declined')",
    ).first<{total:number}>();
    const outbox=await database!.prepare(
      "SELECT COUNT(*) AS total FROM support_outbox WHERE event_type IN ('live_chat.ended','live_chat.declined') AND event_key LIKE '%chat-1%'",
    ).first<{total:number}>();
    return {audit:Number(audit?.total??0),outbox:Number(outbox?.total??0)};
  }

  it("records only one agent-end audit/outbox event when a retry uses the same timestamp", async () => {
    const {d1,at}=await fixture("accepted");
    const when=new Date(at);
    await expect(endLiveChat(d1,{liveChatId:"chat-1",actorPrincipalId:"agent-1",canEndAny:false},when))
      .resolves.toMatchObject({status:"ended",endedAt:at});
    await expect(endLiveChat(d1,{liveChatId:"chat-1",actorPrincipalId:"agent-1",canEndAny:false},when))
      .rejects.toMatchObject({status:409,code:"live_chat_not_endable"});
    expect(await eventCounts()).toEqual({audit:1,outbox:1});
    const request=await database!.prepare("SELECT status FROM support_live_chat_requests WHERE live_chat_id='chat-1'").first<{status:string}>();
    expect(request?.status).toBe("ended");
  });

  it("records only one customer-cancellation audit/outbox event on an idempotent retry", async () => {
    const {d1,at}=await fixture("waiting");
    const when=new Date(at);
    await expect(endCustomerLiveChat(d1,{liveChatId:"chat-1",customerPrincipalId:"customer-1"},when))
      .resolves.toMatchObject({status:"ended",endedAt:at});
    await expect(endCustomerLiveChat(d1,{liveChatId:"chat-1",customerPrincipalId:"customer-1"},when))
      .rejects.toMatchObject({status:409,code:"live_chat_not_endable"});
    expect(await eventCounts()).toEqual({audit:1,outbox:1});
    const request=await database!.prepare("SELECT status FROM support_live_chat_requests WHERE live_chat_id='chat-1'").first<{status:string}>();
    expect(request?.status).toBe("expired");
  });

  it("does not emit another decline event when the same accepted chat is declined twice", async () => {
    const {d1,at}=await fixture("accepted");
    const when=new Date(at);
    await expect(declineLiveChat(d1,{liveChatId:"chat-1",agentPrincipalId:"agent-1",canDeclineAny:false},when))
      .resolves.toMatchObject({liveChatId:"chat-1",declinedByPrincipalId:"agent-1"});
    await expect(declineLiveChat(d1,{liveChatId:"chat-1",agentPrincipalId:"agent-1",canDeclineAny:false},when))
      .rejects.toMatchObject({status:409,code:"live_chat_not_declineable"});
    expect(await eventCounts()).toEqual({audit:1,outbox:1});
    const request=await database!.prepare("SELECT status,assigned_agent_principal_id AS agent FROM support_live_chat_requests WHERE live_chat_id='chat-1'").first<{status:string;agent:string|null}>();
    expect(request).toEqual({status:"waiting",agent:null});
    const activeHistory=await database!.prepare("SELECT COUNT(*) AS total FROM support_live_chat_assignments WHERE live_chat_id='chat-1' AND ended_at IS NULL").first<{total:number}>();
    expect(Number(activeHistory?.total)).toBe(0);
  });
});
