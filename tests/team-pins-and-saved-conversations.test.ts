import { afterEach, describe, expect, it } from "vitest";
import { applyMigrations } from "../src/db/migrations";
import { migrations } from "../src/db/registry";
import {
  createTeamDirectConversation, deleteTeamMessage, getTeamConversation, listTeamConversations,
  pinTeamMessage, sendTeamMessage, setTeamConversationSaved, unpinTeamMessage,
} from "../src/support/team-messaging";
import { SQLiteD1 } from "./sqlite-d1";

describe("Team pinned messages and personal saved conversations", () => {
  let sqlite: SQLiteD1 | undefined;
  afterEach(() => sqlite?.close());

  async function setup() {
    sqlite = new SQLiteD1();
    const database = sqlite as unknown as D1Database;
    await applyMigrations(database,migrations);
    const at = new Date().toISOString();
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
       VALUES ('pin-role-1','agent-1','agent',?),
              ('pin-role-2','agent-2','agent',?),
              ('pin-role-3','agent-3','agent',?)`,
    ).bind(at,at,at).run();
    const direct = await createTeamDirectConversation(database,{
      actorPrincipalId:"agent-1",targetPrincipalId:"agent-2",
    });
    const other = await createTeamDirectConversation(database,{
      actorPrincipalId:"agent-1",targetPrincipalId:"agent-3",
    });
    return {database,direct,other};
  }

  async function message(database:D1Database,conversationId:string,index:number) {
    return sendTeamMessage(database,{
      conversationId,senderPrincipalId:"agent-1",
      body:"Important decision "+index,
      clientMessageId:"team-pin-message-"+String(index).padStart(8,"0"),
    });
  }

  it("pins messages for all active members and keeps pins private to their conversation", async () => {
    const {database,direct,other}=await setup();
    const first=await message(database,direct.conversationId,1);
    const pinned=await pinTeamMessage(database,{messageId:first.messageId,principalId:"agent-1"});
    expect(pinned).toMatchObject({pinned:true,duplicate:false,conversationId:direct.conversationId});
    expect(await pinTeamMessage(database,{messageId:first.messageId,principalId:"agent-2"}))
      .toMatchObject({pinned:true,duplicate:true});

    const detail=await getTeamConversation(database,direct.conversationId,"agent-2");
    expect(detail.pinnedMessages).toHaveLength(1);
    expect(detail.pinnedMessages[0]).toMatchObject({
      messageId:first.messageId,body:"Important decision 1",senderName:"Agent One",pinnedByName:"Agent One",
    });
    expect(detail.messages[0]).toMatchObject({messageId:first.messageId,isPinned:true});

    await expect(pinTeamMessage(database,{messageId:first.messageId,principalId:"agent-3"}))
      .rejects.toMatchObject({status:404,code:"team_message_not_found"});
    await expect(unpinTeamMessage(database,{messageId:first.messageId,principalId:"agent-3"}))
      .rejects.toMatchObject({status:404,code:"team_message_not_found"});
    expect((await getTeamConversation(database,other.conversationId,"agent-3")).pinnedMessages).toEqual([]);
    expect((await unpinTeamMessage(database,{messageId:first.messageId,principalId:"agent-2"})))
      .toMatchObject({pinned:false,removed:true});
    expect((await getTeamConversation(database,direct.conversationId,"agent-1")).pinnedMessages).toEqual([]);
  });

  it("enforces ten pins per conversation and removes a pin when its message is deleted", async () => {
    const {database,direct}=await setup();
    const savedMessages: Array<{messageId:string}> = [];
    for(let index=1;index<=11;index++) savedMessages.push(await message(database,direct.conversationId,index));
    for(let index=0;index<10;index++) {
      await pinTeamMessage(database,{messageId:savedMessages[index].messageId,principalId:"agent-1"});
    }
    await expect(pinTeamMessage(database,{
      messageId:savedMessages[10].messageId,principalId:"agent-1",
    })).rejects.toMatchObject({status:409,code:"team_pin_limit_reached"});
    await unpinTeamMessage(database,{messageId:savedMessages[0].messageId,principalId:"agent-1"});
    await expect(pinTeamMessage(database,{
      messageId:savedMessages[10].messageId,principalId:"agent-1",
    })).resolves.toMatchObject({pinned:true});
    await deleteTeamMessage(database,{messageId:savedMessages[10].messageId,actorPrincipalId:"agent-1"});
    const detail=await getTeamConversation(database,direct.conversationId,"agent-2");
    expect(detail.pinnedMessages.some(pin=>pin.messageId===savedMessages[10].messageId)).toBe(false);
  });

  it("saves conversations per staff member and provides a private Saved filter", async () => {
    const {database,direct,other}=await setup();
    await setTeamConversationSaved(database,{
      conversationId:direct.conversationId,principalId:"agent-1",saved:true,
    });
    const list=await listTeamConversations(database,{principalId:"agent-1",type:"saved"});
    expect(list.items).toHaveLength(1);
    expect(list.items[0]).toMatchObject({conversationId:direct.conversationId,isSaved:1});
    expect((await listTeamConversations(database,{principalId:"agent-2",type:"saved"})).items).toEqual([]);
    expect((await getTeamConversation(database,direct.conversationId,"agent-1")).conversation.isSaved).toBe(true);
    expect((await getTeamConversation(database,direct.conversationId,"agent-2")).conversation.isSaved).toBe(false);

    await setTeamConversationSaved(database,{
      conversationId:other.conversationId,principalId:"agent-3",saved:true,
    });
    expect((await listTeamConversations(database,{principalId:"agent-3",type:"saved"})).items)
      .toHaveLength(1);
    await setTeamConversationSaved(database,{
      conversationId:direct.conversationId,principalId:"agent-1",saved:false,
    });
    expect((await listTeamConversations(database,{principalId:"agent-1",type:"saved"})).items).toEqual([]);

    await expect(setTeamConversationSaved(database,{
      conversationId:direct.conversationId,principalId:"agent-3",saved:true,
    })).rejects.toMatchObject({status:404,code:"team_conversation_not_found"});
  });
});
