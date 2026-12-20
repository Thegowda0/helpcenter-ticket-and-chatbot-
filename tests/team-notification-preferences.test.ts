import { afterEach, describe, expect, it } from "vitest";
import { applyMigrations } from "../src/db/migrations";
import { migrations } from "../src/db/registry";
import {
  createTeamGroup, getTeamConversation, listTeamConversations, sendTeamMessage,
  setTeamConversationMuted,
} from "../src/support/team-messaging";
import { resolveTeamMessageRecipients } from "../src/support/outbox-publisher";
import { SQLiteD1 } from "./sqlite-d1";

describe("Team per-conversation notification preferences", () => {
  let sqlite: SQLiteD1 | undefined;
  afterEach(() => sqlite?.close());

  async function setup() {
    sqlite = new SQLiteD1();
    const db = sqlite as unknown as D1Database;
    await applyMigrations(db,migrations);
    const at = "2026-12-20T10:00:00.000Z";
    await sqlite.prepare(
      `INSERT INTO support_principals
        (principal_id,principal_type,status,display_name,email_normalized,created_at,updated_at)
       VALUES
        ('agent-1','agent','active','Agent One','one@example.test',?,?),
        ('agent-2','agent','active','Agent Two','two@example.test',?,?),
        ('agent-3','agent','active','Agent Three','three@example.test',?,?),
        ('agent-4','agent','active','Agent Four','four@example.test',?,?)`,
    ).bind(at,at,at,at,at,at,at,at).run();
    await sqlite.prepare(
      `INSERT INTO principal_roles (assignment_id,principal_id,role,granted_at)
       VALUES ('mute-role-1','agent-1','agent',?),('mute-role-2','agent-2','agent',?),
              ('mute-role-3','agent-3','agent',?),('mute-role-4','agent-4','agent',?)`,
    ).bind(at,at,at,at).run();
    const group = await createTeamGroup(db,{
      actorPrincipalId:"agent-1",name:"Incident Coordination",
      memberPrincipalIds:["agent-2","agent-3","agent-4"],
    });
    const message = await sendTeamMessage(db,{
      conversationId:group.conversationId,senderPrincipalId:"agent-1",
      body:"Review the incident update.",
      clientMessageId:"team-notification-test-0001",
    },new Date(at));
    return {db,conversationId:group.conversationId,message,at};
  }

  it("keeps mute preferences private, preserves unread counts and suppresses only muted recipients",async()=>{
    const {db,conversationId,at}=await setup();
    const start = new Date(at);
    await setTeamConversationMuted(db,{
      conversationId,principalId:"agent-2",muted:true,durationMinutes:0,
    },start);
    const temporary = await setTeamConversationMuted(db,{
      conversationId,principalId:"agent-3",muted:true,durationMinutes:60,
    },start);
    expect(temporary.mutedUntilAt).toBe("2026-12-20T11:00:00.000Z");

    const current = new Date("2026-12-20T10:05:00.000Z");
    const agent2List = await listTeamConversations(db,{principalId:"agent-2"},current);
    expect(agent2List.items[0]).toMatchObject({isMuted:1,unreadCount:1});
    const agent2Detail = await getTeamConversation(db,conversationId,"agent-2",50,0,current);
    expect(agent2Detail.conversation.isMuted).toBe(true);
    expect(agent2Detail.messages).toHaveLength(1);
    expect((await getTeamConversation(db,conversationId,"agent-4",50,0,current)).conversation.isMuted).toBe(false);

    const activeRecipients = await resolveTeamMessageRecipients(db,conversationId,"agent-1",current.toISOString());
    expect(activeRecipients.map(row=>row.principal_id)).toEqual(["agent-4"]);

    const afterExpiry = new Date("2026-12-20T11:00:01.000Z");
    const resumedRecipients = await resolveTeamMessageRecipients(db,conversationId,"agent-1",afterExpiry.toISOString());
    expect(resumedRecipients.map(row=>row.principal_id)).toEqual(["agent-3","agent-4"]);
    expect((await listTeamConversations(db,{principalId:"agent-2"},afterExpiry)).items[0]).toMatchObject({
      isMuted:1,unreadCount:1,
    });
    expect((await listTeamConversations(db,{principalId:"agent-3"},afterExpiry)).items[0]).toMatchObject({
      isMuted:0,unreadCount:1,
    });
  });

  it("unmutes only the caller's preference and rejects non-members or unsupported durations",async()=>{
    const {db,conversationId,at}=await setup();
    await setTeamConversationMuted(db,{
      conversationId,principalId:"agent-2",muted:true,durationMinutes:480,
    },new Date(at));
    const result = await setTeamConversationMuted(db,{
      conversationId,principalId:"agent-2",muted:false,
    },new Date("2026-12-20T10:10:00.000Z"));
    expect(result).toMatchObject({muted:false,mutedUntilAt:null});
    expect((await listTeamConversations(db,{principalId:"agent-2"},new Date(at))).items[0].isMuted).toBe(0);
    await expect(setTeamConversationMuted(db,{
      conversationId,principalId:"agent-2",muted:true,durationMinutes:30,
    })).rejects.toMatchObject({code:"team_notification_duration_invalid"});
    await expect(setTeamConversationMuted(db,{
      conversationId,principalId:"not-a-member",muted:true,
    })).rejects.toMatchObject({code:"team_conversation_not_found"});
  });
});
