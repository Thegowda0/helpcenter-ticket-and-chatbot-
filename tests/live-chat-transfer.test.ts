import { afterEach, describe, expect, it } from "vitest";
import { applyMigrations } from "../src/db/migrations";
import { migrations } from "../src/db/registry";
import { transferLiveChat } from "../src/support/live-chat-transfer";
import { SQLiteD1 } from "./sqlite-d1";

describe("live-chat transfer integrity", () => {
  let database: SQLiteD1 | undefined;
  afterEach(() => database?.close());

  async function fixture() {
    database = new SQLiteD1();
    const d1 = database as unknown as D1Database;
    await applyMigrations(d1, migrations);
    const at = "2026-12-05T12:00:00.000Z";
    const principal = database.prepare("INSERT INTO support_principals (principal_id,principal_type,status,display_name,created_at,updated_at) VALUES (?,?,'active',?,?,?)");
    for (const [id,type,name] of [["customer-1","customer","Customer"],["agent-a","agent","Agent A"],["agent-b","agent","Agent B"],["agent-c","agent","Agent C"],["supervisor-1","agent","Supervisor"]] as const) {
      await principal.bind(id,type,name,at,at).run();
    }
    const role = database.prepare("INSERT INTO principal_roles (assignment_id,principal_id,role,granted_at) VALUES (?,?,?,?)");
    for (const [id,principalId,roleName] of [["ra","agent-a","agent"],["rb","agent-b","agent"],["rc","agent-c","agent"],["rs","supervisor-1","supervisor"]] as const) {
      await role.bind(id,principalId,roleName,at).run();
    }
    const presence = database.prepare("INSERT INTO support_agent_presence (principal_id,is_available,last_seen_at,force_logged_out,updated_at,timezone) VALUES (?,1,?,0,?,'UTC')");
    for (const id of ["agent-a","agent-b","agent-c"]) await presence.bind(id,at,at).run();
    await database.prepare("INSERT INTO support_conversations (conversation_id,principal_id,conversation_type,status,title,created_at,updated_at) VALUES ('conversation-1','customer-1','human','active','Chat',?,?)").bind(at,at).run();
    await database.prepare("INSERT INTO support_live_chat_requests (live_chat_id,conversation_id,customer_principal_id,status,assigned_agent_principal_id,requested_at,accepted_at,updated_at) VALUES ('chat-1','conversation-1','customer-1','accepted','agent-a',?,?,?)").bind(at,at,at).run();
    await database.prepare("INSERT INTO support_conversation_participants (conversation_id,principal_id,participant_role,joined_at) VALUES ('conversation-1','agent-a','agent',?)").bind(at).run();
    await database.prepare("INSERT INTO support_live_chat_assignments (assignment_id,live_chat_id,agent_principal_id,assigned_by_principal_id,assignment_type,assigned_at) VALUES ('assignment-a','chat-1','agent-a','agent-a','manual',?)").bind(at).run();
    return { d1, at };
  }

  it("moves active participation, closes prior history and emits one audit/outbox event", async () => {
    const {d1,at} = await fixture();
    const result = await transferLiveChat(d1,{liveChatId:"chat-1",targetAgentPrincipalId:"agent-b",actorPrincipalId:"agent-a",canTransferAny:false},new Date(at));
    expect(result).toEqual({liveChatId:"chat-1",previousAgentPrincipalId:"agent-a",assignedAgentPrincipalId:"agent-b",assignedAt:at});
    const request = await database!.prepare("SELECT assigned_agent_principal_id AS agent FROM support_live_chat_requests WHERE live_chat_id='chat-1'").first<{agent:string}>();
    expect(request?.agent).toBe("agent-b");
    const participants = await database!.prepare("SELECT principal_id AS principalId,left_at AS leftAt FROM support_conversation_participants WHERE conversation_id='conversation-1' ORDER BY principal_id").all<{principalId:string;leftAt:string|null}>();
    expect(participants.results).toEqual([{principalId:"agent-a",leftAt:at},{principalId:"agent-b",leftAt:null}]);
    const history = await database!.prepare("SELECT agent_principal_id AS agent,ended_at AS endedAt FROM support_live_chat_assignments ORDER BY agent_principal_id").all<{agent:string;endedAt:string|null}>();
    expect(history.results).toHaveLength(2);
    expect(history.results.find(row => row.agent === "agent-a")?.endedAt).toBe(at);
    expect(history.results.find(row => row.agent === "agent-b")?.endedAt).toBeNull();
    const audit = await database!.prepare("SELECT COUNT(*) AS total FROM support_audit_events WHERE action='live_chat.transferred'").first<{total:number}>();
    const outbox = await database!.prepare("SELECT COUNT(*) AS total FROM support_outbox WHERE event_type='live_chat.transferred'").first<{total:number}>();
    expect(Number(audit?.total)).toBe(1);
    expect(Number(outbox?.total)).toBe(1);
  });

  it("rejects transfer to an agent at capacity without changing the assignment", async () => {
    const {d1,at} = await fixture();
    for (const suffix of ["x","y","z"]) {
      await database!.prepare("INSERT INTO support_conversations (conversation_id,principal_id,conversation_type,status,title,created_at,updated_at) VALUES (?,?, 'human','active','Existing',?,?)").bind("conversation-"+suffix,"customer-1",at,at).run();
      await database!.prepare("INSERT INTO support_live_chat_requests (live_chat_id,conversation_id,customer_principal_id,status,assigned_agent_principal_id,requested_at,accepted_at,updated_at) VALUES (?,?, 'customer-1','accepted','agent-b',?,?,?)").bind("chat-"+suffix,"conversation-"+suffix,at,at,at).run();
    }
    await expect(transferLiveChat(d1,{liveChatId:"chat-1",targetAgentPrincipalId:"agent-b",actorPrincipalId:"agent-a",canTransferAny:false},new Date(at))).rejects.toMatchObject({status:409,code:"agent_live_chat_capacity_reached"});
    const request = await database!.prepare("SELECT assigned_agent_principal_id AS agent FROM support_live_chat_requests WHERE live_chat_id='chat-1'").first<{agent:string}>();
    expect(request?.agent).toBe("agent-a");
    const outbox = await database!.prepare("SELECT COUNT(*) AS total FROM support_outbox WHERE event_type='live_chat.transferred'").first<{total:number}>();
    expect(Number(outbox?.total)).toBe(0);
  });

  it("prevents a regular agent from transferring another agent's chat", async () => {
    const {d1,at} = await fixture();
    await expect(transferLiveChat(d1,{liveChatId:"chat-1",targetAgentPrincipalId:"agent-b",actorPrincipalId:"agent-c",canTransferAny:false},new Date(at))).rejects.toMatchObject({status:403,code:"live_chat_transfer_forbidden"});
  });

  it("allows only one winner when two agents attempt to take over the same chat", async () => {
    const {d1,at} = await fixture();
    const results = await Promise.allSettled([
      transferLiveChat(d1,{liveChatId:"chat-1",targetAgentPrincipalId:"agent-b",actorPrincipalId:"supervisor-1",canTransferAny:true},new Date(at)),
      transferLiveChat(d1,{liveChatId:"chat-1",targetAgentPrincipalId:"agent-c",actorPrincipalId:"supervisor-1",canTransferAny:true},new Date(at)),
    ]);
    expect(results.filter(result => result.status === "fulfilled")).toHaveLength(1);
    expect(results.filter(result => result.status === "rejected")).toHaveLength(1);
    const current = await database!.prepare("SELECT assigned_agent_principal_id AS agent FROM support_live_chat_requests WHERE live_chat_id='chat-1'").first<{agent:string}>();
    expect(["agent-b","agent-c"]).toContain(current?.agent);
    const activeHistory = await database!.prepare("SELECT COUNT(*) AS total FROM support_live_chat_assignments WHERE live_chat_id='chat-1' AND ended_at IS NULL").first<{total:number}>();
    expect(Number(activeHistory?.total)).toBe(1);
    const activeParticipants = await database!.prepare("SELECT COUNT(*) AS total FROM support_conversation_participants WHERE conversation_id='conversation-1' AND participant_role='agent' AND left_at IS NULL").first<{total:number}>();
    expect(Number(activeParticipants?.total)).toBe(1);
    const outbox = await database!.prepare("SELECT COUNT(*) AS total FROM support_outbox WHERE event_type='live_chat.transferred'").first<{total:number}>();
    expect(Number(outbox?.total)).toBe(1);
  });

  it.each([
    ["manual availability", "UPDATE support_agent_presence SET is_available=0 WHERE principal_id='agent-b'"],
    ["forced logout", "UPDATE support_agent_presence SET force_logged_out=1 WHERE principal_id='agent-b'"],
    ["cooldown", "UPDATE support_agent_presence SET cooldown_until='2026-12-05T12:10:00.000Z' WHERE principal_id='agent-b'"],
    ["expired heartbeat lease", "UPDATE support_agent_presence SET last_seen_at='2026-12-05T11:57:59.000Z' WHERE principal_id='agent-b'"],
    ["daily schedule", "UPDATE support_agent_presence SET daily_available_from='13:00',daily_available_until='14:00' WHERE principal_id='agent-b'"],
  ])("rejects transfer when target %s changes after preflight", async (_condition, mutationSql) => {
    const {d1,at} = await fixture();
    const racingDatabase = {
      prepare: d1.prepare.bind(d1),
      batch: async (statements: D1PreparedStatement[]) => {
        await database!.prepare(mutationSql).run();
        return d1.batch(statements);
      },
    } as unknown as D1Database;

    await expect(transferLiveChat(racingDatabase,{
      liveChatId:"chat-1",targetAgentPrincipalId:"agent-b",actorPrincipalId:"agent-a",canTransferAny:false,
    },new Date(at))).rejects.toMatchObject({status:409,code:"live_chat_transfer_conflict"});

    const request = await database!.prepare("SELECT assigned_agent_principal_id AS agent FROM support_live_chat_requests WHERE live_chat_id='chat-1'").first<{agent:string}>();
    expect(request?.agent).toBe("agent-a");
    const activeHistory = await database!.prepare("SELECT COUNT(*) AS total FROM support_live_chat_assignments WHERE live_chat_id='chat-1' AND ended_at IS NULL").first<{total:number}>();
    expect(Number(activeHistory?.total)).toBe(1);
    const activeParticipants = await database!.prepare("SELECT COUNT(*) AS total FROM support_conversation_participants WHERE conversation_id='conversation-1' AND participant_role='agent' AND left_at IS NULL").first<{total:number}>();
    expect(Number(activeParticipants?.total)).toBe(1);
    const outbox = await database!.prepare("SELECT COUNT(*) AS total FROM support_outbox WHERE event_type='live_chat.transferred'").first<{total:number}>();
    expect(Number(outbox?.total)).toBe(0);
  });

});
