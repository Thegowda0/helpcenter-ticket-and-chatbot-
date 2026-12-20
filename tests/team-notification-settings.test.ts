import { afterEach, describe, expect, it } from "vitest";
import { applyMigrations } from "../src/db/migrations";
import { migrations } from "../src/db/registry";
import {
  createTeamGroup, getTeamNotificationSettings, sendTeamMessage,
  updateTeamNotificationSettings,
} from "../src/support/team-messaging";
import { resolveTeamMessageRecipients } from "../src/support/outbox-publisher";
import { SQLiteD1 } from "./sqlite-d1";

describe("Team per-agent notification settings",()=>{
  let sqlite:SQLiteD1|undefined;
  afterEach(()=>sqlite?.close());

  async function setup(){
    sqlite=new SQLiteD1();
    const db=sqlite as unknown as D1Database;
    await applyMigrations(db,migrations);
    const at="2026-12-20T12:00:00.000Z";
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
       VALUES ('mode-role-1','agent-1','agent',?),('mode-role-2','agent-2','agent',?),
              ('mode-role-3','agent-3','agent',?),('mode-role-4','agent-4','agent',?)`,
    ).bind(at,at,at,at).run();
    const group=await createTeamGroup(db,{
      actorPrincipalId:"agent-1",name:"Operations Room",
      memberPrincipalIds:["agent-2","agent-3","agent-4"],
    });
    const message=await sendTeamMessage(db,{
      conversationId:group.conversationId,senderPrincipalId:"agent-1",
      body:"Please review this update.",
      mentionPrincipalIds:["agent-2"],
      clientMessageId:"team-notification-mode-0001",
    },new Date(at));
    return {db,conversationId:group.conversationId,message,at};
  }

  it("defaults to all messages and stores desktop and sound settings independently",async()=>{
    const {db}=await setup();
    expect(await getTeamNotificationSettings(db,"agent-2")).toEqual({
      notifyMode:"all",desktopAlertsEnabled:true,soundAlertsEnabled:true,
    });
    expect(await updateTeamNotificationSettings(db,{
      principalId:"agent-2",notifyMode:"mentions",desktopAlertsEnabled:false,
    })).toEqual({
      notifyMode:"mentions",desktopAlertsEnabled:false,soundAlertsEnabled:true,
    });
    expect(await getTeamNotificationSettings(db,"agent-2")).toEqual({
      notifyMode:"mentions",desktopAlertsEnabled:false,soundAlertsEnabled:true,
    });
    expect(await getTeamNotificationSettings(db,"agent-3")).toEqual({
      notifyMode:"all",desktopAlertsEnabled:true,soundAlertsEnabled:true,
    });
  });

  it("delivers @mentions-only alerts only to mentioned members and supports turning alerts off",async()=>{
    const {db,conversationId,message,at}=await setup();
    for(const principalId of ["agent-2","agent-3","agent-4"]){
      await updateTeamNotificationSettings(db,{principalId,notifyMode:"mentions"});
    }
    const mentionsOnly=await resolveTeamMessageRecipients(
      db,conversationId,"agent-1",new Date(at).toISOString(),message.messageId,
    );
    expect(mentionsOnly.map(row=>row.principal_id)).toEqual(["agent-2"]);

    await updateTeamNotificationSettings(db,{principalId:"agent-2",notifyMode:"off"});
    const disabled=await resolveTeamMessageRecipients(
      db,conversationId,"agent-1",new Date(at).toISOString(),message.messageId,
    );
    expect(disabled).toEqual([]);
  });

  it("rejects unsupported alert modes and non-boolean channel settings",async()=>{
    const {db}=await setup();
    await expect(updateTeamNotificationSettings(db,{
      principalId:"agent-2",notifyMode:"sometimes",
    })).rejects.toMatchObject({code:"team_notification_mode_invalid"});
    await expect(updateTeamNotificationSettings(db,{
      principalId:"agent-2",desktopAlertsEnabled:"yes",
    })).rejects.toMatchObject({code:"team_notification_channel_invalid"});
  });
});
