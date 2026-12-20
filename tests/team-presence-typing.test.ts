import { afterEach, describe, expect, it } from "vitest";
import { applyMigrations } from "../src/db/migrations";
import { migrations } from "../src/db/registry";
import {
  createTeamDirectConversation, getTeamConversation, updateTeamPresence,
} from "../src/support/team-messaging";
import { SQLiteD1 } from "./sqlite-d1";

describe("Team presence and typing indicators", () => {
  let sqlite: SQLiteD1 | undefined;
  afterEach(() => sqlite?.close());

  async function setup() {
    sqlite = new SQLiteD1();
    const database = sqlite as unknown as D1Database;
    await applyMigrations(database,migrations);
    const at = "2026-09-01T00:00:00.000Z";
    await sqlite.prepare(
      `INSERT INTO support_principals
        (principal_id,principal_type,status,display_name,email_normalized,created_at,updated_at)
       VALUES
        ('agent-1','agent','active','Agent One','one@example.test',?,?),
        ('agent-2','agent','active','Agent Two','two@example.test',?,?),
        ('agent-3','agent','active','Agent Three','three@example.test',?,?)`,
    ).bind(at,at,at,at,at,at).run();
    await sqlite.prepare(
      `INSERT INTO principal_roles (assignment_id,principal_id,role,granted_at)
       VALUES ('presence-role-1','agent-1','agent',?),
              ('presence-role-2','agent-2','agent',?),
              ('presence-role-3','agent-3','agent',?)`,
    ).bind(at,at,at).run();
    const direct = await createTeamDirectConversation(database,{
      actorPrincipalId:"agent-1",targetPrincipalId:"agent-2",
    });
    const other = await createTeamDirectConversation(database,{
      actorPrincipalId:"agent-1",targetPrincipalId:"agent-3",
    });
    return {database,direct,other,now:new Date(at)};
  }

  it("shows an active member as online and typing only in the conversation they are typing in", async () => {
    const {database,direct,now}=await setup();
    await updateTeamPresence(database,{
      principalId:"agent-2",clientId:"agent-two-tab-0001",active:true,
      conversationId:direct.conversationId,isTyping:true,
    },now);
    const detail=await getTeamConversation(database,direct.conversationId,"agent-1",50,0,now);
    expect(detail.members.find(member=>member.principalId==="agent-2"))
      .toMatchObject({isOnline:true,isTyping:true});
    expect(detail.members.find(member=>member.principalId==="agent-1"))
      .toMatchObject({isOnline:false,isTyping:false});
  });

  it("expires typing before online presence and eventually marks the member away", async () => {
    const {database,direct,now}=await setup();
    await updateTeamPresence(database,{
      principalId:"agent-2",clientId:"agent-two-tab-0002",active:true,
      conversationId:direct.conversationId,isTyping:true,
    },now);
    const typingExpired = new Date(now.getTime()+16_000);
    const afterTyping = await getTeamConversation(database,direct.conversationId,"agent-1",50,0,typingExpired);
    expect(afterTyping.members.find(member=>member.principalId==="agent-2"))
      .toMatchObject({isOnline:true,isTyping:false});
    const presenceExpired = new Date(now.getTime()+46_000);
    const afterPresence = await getTeamConversation(database,direct.conversationId,"agent-1",50,0,presenceExpired);
    expect(afterPresence.members.find(member=>member.principalId==="agent-2"))
      .toMatchObject({isOnline:false,isTyping:false});
  });

  it("allows a fresh browser tab to keep the principal online and removes presence on close", async () => {
    const {database,direct,now}=await setup();
    await updateTeamPresence(database,{
      principalId:"agent-2",clientId:"agent-two-old-tab",active:true,
      conversationId:direct.conversationId,isTyping:false,
    },new Date(now.getTime()-180_000));
    await updateTeamPresence(database,{
      principalId:"agent-2",clientId:"agent-two-new-tab",active:true,
      conversationId:direct.conversationId,isTyping:false,
    },now);
    let detail=await getTeamConversation(database,direct.conversationId,"agent-1",50,0,now);
    expect(detail.members.find(member=>member.principalId==="agent-2")?.isOnline).toBe(true);
    await updateTeamPresence(database,{
      principalId:"agent-2",clientId:"agent-two-new-tab",active:false,
    },new Date(now.getTime()+1_000));
    detail=await getTeamConversation(database,direct.conversationId,"agent-1",50,0,new Date(now.getTime()+1_000));
    expect(detail.members.find(member=>member.principalId==="agent-2"))
      .toMatchObject({isOnline:false,isTyping:false});
    const remaining=await database.prepare(
      "SELECT COUNT(*) AS total FROM support_team_presence WHERE principal_id='agent-2'",
    ).first<{total:number}>();
    expect(remaining?.total).toBe(0);
  });

  it("rejects invalid sessions and never permits presence outside active membership", async () => {
    const {database,direct,other,now}=await setup();
    await expect(updateTeamPresence(database,{
      principalId:"agent-2",clientId:"short",active:true,
    },now)).rejects.toMatchObject({status:400,code:"team_presence_client_invalid"});
    await expect(updateTeamPresence(database,{
      principalId:"agent-3",clientId:"agent-three-tab-0001",active:true,
      conversationId:direct.conversationId,isTyping:true,
    },now)).rejects.toMatchObject({status:404,code:"team_conversation_not_found"});
    const otherDetail=await getTeamConversation(database,other.conversationId,"agent-1",50,0,now);
    expect(otherDetail.members.find(member=>member.principalId==="agent-3"))
      .toMatchObject({isOnline:false,isTyping:false});
  });

  it("rejects typing without an open conversation", async () => {
    const {database,now}=await setup();
    await expect(updateTeamPresence(database,{
      principalId:"agent-2",clientId:"agent-two-tab-0003",active:true,
      isTyping:true,
    },now)).rejects.toMatchObject({status:400,code:"team_presence_typing_conversation_required"});
  });
});
