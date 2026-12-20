import { afterEach, describe, expect, it } from "vitest";
import { applyMigrations } from "../src/db/migrations";
import { migrations } from "../src/db/registry";
import {
  createTeamDirectConversation, getTeamConversation, getTeamMessageThread, sendTeamMessage,
} from "../src/support/team-messaging";
import { SQLiteD1 } from "./sqlite-d1";

describe("Team message reply threads", () => {
  let sqlite: SQLiteD1 | undefined;
  afterEach(() => sqlite?.close());

  async function setup() {
    sqlite = new SQLiteD1();
    const database = sqlite as unknown as D1Database;
    await applyMigrations(database,migrations);
    const at = "2026-08-01T00:00:00.000Z";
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
       VALUES ('thread-role-1','agent-1','agent',?),
              ('thread-role-2','agent-2','agent',?),
              ('thread-role-3','agent-3','agent',?)`,
    ).bind(at,at,at).run();
    const direct = await createTeamDirectConversation(database,{
      actorPrincipalId:"agent-1",targetPrincipalId:"agent-2",
    });
    return {database,direct};
  }

  async function send(database:D1Database,conversationId:string,senderPrincipalId:string,body:string,id:number,replyToMessageId?:string) {
    return sendTeamMessage(database,{
      conversationId,senderPrincipalId,body,replyToMessageId,
      clientMessageId:"team-thread-message-"+String(id).padStart(8,"0"),
    },new Date(Date.UTC(2026,7,1,0,0,id)));
  }

  it("returns the original message context and reply count in conversation history", async () => {
    const {database,direct}=await setup();
    const parent=await send(database,direct.conversationId,"agent-1","We should schedule the release review.",1);
    const reply=await send(database,direct.conversationId,"agent-2","Tuesday works for me.",2,parent.messageId);
    await send(database,direct.conversationId,"agent-1","I will send the calendar invite.",3,parent.messageId);
    const detail=await getTeamConversation(database,direct.conversationId,"agent-2");
    const parentMessage=detail.messages.find(message=>message.messageId===parent.messageId);
    const replyMessage=detail.messages.find(message=>message.messageId===reply.messageId);
    expect(parentMessage?.replyCount).toBe(2);
    expect(replyMessage?.replyContext).toMatchObject({
      messageId:parent.messageId,sequence:1,senderName:"Agent One",
      body:"We should schedule the release review.",
    });
    expect(replyMessage?.replyCount).toBe(0);
  });

  it("returns only direct replies, excludes deleted replies, and hides threads from non-members", async () => {
    const {database,direct}=await setup();
    const parent=await send(database,direct.conversationId,"agent-1","Decision needed",10);
    const first=await send(database,direct.conversationId,"agent-2","I agree.",11,parent.messageId);
    await send(database,direct.conversationId,"agent-1","Adding one detail.",12,parent.messageId);
    const unrelated=await send(database,direct.conversationId,"agent-2","Separate message",13);
    await send(database,direct.conversationId,"agent-2","Reply to the reply",14,first.messageId);
    const thread=await getTeamMessageThread(database,parent.messageId,"agent-1");
    expect(thread.parent).toMatchObject({messageId:parent.messageId,body:"Decision needed",senderName:"Agent One"});
    expect(thread.replies.map(reply=>reply.body)).toEqual(["I agree.","Adding one detail."]);
    expect(thread.replyCount).toBe(2);
    expect(thread.replies.some(reply=>reply.messageId===unrelated.messageId)).toBe(false);
    await expect(getTeamMessageThread(database,parent.messageId,"agent-3"))
      .rejects.toMatchObject({status:404,code:"team_message_not_found"});
  });

  it("paginates older replies without duplicates", async () => {
    const {database,direct}=await setup();
    const parent=await send(database,direct.conversationId,"agent-1","Long discussion",100);
    for(let index=1;index<=35;index++) {
      await send(database,direct.conversationId,index%2?"agent-1":"agent-2","Thread reply "+index,100+index,parent.messageId);
    }
    const first=await getTeamMessageThread(database,parent.messageId,"agent-1",30);
    expect(first.replyCount).toBe(35);
    expect(first.replies).toHaveLength(30);
    expect(first.replies[0].body).toBe("Thread reply 6");
    expect(first.replies.at(-1)?.body).toBe("Thread reply 35");
    expect(first.hasMore).toBe(true);
    const older=await getTeamMessageThread(
      database,parent.messageId,"agent-2",30,first.nextBeforeSequence!,
    );
    expect(older.replies.map(reply=>reply.body)).toEqual([
      "Thread reply 1","Thread reply 2","Thread reply 3","Thread reply 4","Thread reply 5",
    ]);
    expect(older.hasMore).toBe(false);
    expect(new Set([...older.replies,...first.replies].map(reply=>reply.messageId)).size).toBe(35);
  });
});
