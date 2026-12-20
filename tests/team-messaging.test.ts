import { afterEach, describe, expect, it } from "vitest";
import { applyMigrations } from "../src/db/migrations";
import { migrations } from "../src/db/registry";
import {
  addTeamMember, addTeamMessageReaction, createTeamDirectConversation, createTeamGroup, deleteTeamMessage,
  editTeamMessage, getTeamConversation, listTeamConversations, markTeamConversationRead,
  removeTeamMember, removeTeamMessageReaction, sendTeamMessage, transferTeamOwnership,
} from "../src/support/team-messaging";
import { SQLiteD1 } from "./sqlite-d1";

describe("internal Team messaging", () => {
  let sqlite: SQLiteD1 | undefined;
  afterEach(() => sqlite?.close());

  async function setup() {
    sqlite = new SQLiteD1();
    const db = sqlite as unknown as D1Database;
    await applyMigrations(db, migrations);
    const at = "2026-12-20T10:00:00.000Z";
    await sqlite.prepare(
      `INSERT INTO support_principals
        (principal_id,principal_type,status,display_name,email_normalized,created_at,updated_at)
       VALUES
        ('agent-1','agent','active','Agent One','one@example.test',?,?),
        ('agent-2','agent','active','Agent Two','two@example.test',?,?),
        ('agent-3','agent','active','Agent Three','three@example.test',?,?),
        ('admin-1','admin','active','Admin One','admin@example.test',?,?)`,
    ).bind(at,at,at,at,at,at,at,at).run();
    await sqlite.prepare(
      `INSERT INTO principal_roles (assignment_id,principal_id,role,granted_at)
       VALUES
        ('role-a1','agent-1','agent',?),('role-a2','agent-2','agent',?),
        ('role-a3','agent-3','agent',?),('role-ad','admin-1','admin',?)`,
    ).bind(at,at,at,at).run();
    return db;
  }

  it("creates one unique direct conversation for a staff pair", async () => {
    const db = await setup();
    const first = await createTeamDirectConversation(db, { actorPrincipalId:"agent-1", targetPrincipalId:"agent-2" });
    const second = await createTeamDirectConversation(db, { actorPrincipalId:"agent-2", targetPrincipalId:"agent-1" });
    expect(first).toMatchObject({ conversationType:"direct", created:true });
    expect(second).toMatchObject({ conversationId:first.conversationId, conversationType:"direct", created:false });
    const count = await db.prepare("SELECT COUNT(*) AS total FROM support_team_conversations").first<{total:number}>();
    expect(count?.total).toBe(1);
    const detail = await getTeamConversation(db, first.conversationId, "agent-1");
    expect(detail.members.map(member => member.principalId).sort()).toEqual(["agent-1","agent-2"]);
  });

  it("keeps direct messages private to their members", async () => {
    const db = await setup();
    const direct = await createTeamDirectConversation(db, { actorPrincipalId:"agent-1", targetPrincipalId:"agent-2" });
    await expect(getTeamConversation(db, direct.conversationId, "agent-3"))
      .rejects.toMatchObject({ code:"team_conversation_not_found" });
  });

  it("creates a named group space with owner and member roles", async () => {
    const db = await setup();
    const group = await createTeamGroup(db, {
      actorPrincipalId:"agent-1", name:"Operations Team", memberPrincipalIds:["agent-2","agent-3"],
    });
    expect(group).toMatchObject({ conversationType:"group", name:"Operations Team", memberCount:3 });
    const detail = await getTeamConversation(db, group.conversationId, "agent-1");
    expect(detail.members.find(member => member.principalId==="agent-1")?.memberRole).toBe("owner");
    expect(detail.members.filter(member => member.memberRole==="member")).toHaveLength(2);
  });

  it("supports message sequences, @mentions, unread counts and per-member read cursors", async () => {
    const db = await setup();
    const group = await createTeamGroup(db, {
      actorPrincipalId:"agent-1", name:"Customer Escalations", memberPrincipalIds:["agent-2"],
    });
    const sent = await sendTeamMessage(db, {
      conversationId:group.conversationId, senderPrincipalId:"agent-1",
      body:"@Agent Two please review this escalation.",
      mentionPrincipalIds:["agent-2"], clientMessageId:"team-message-00000001",
    }, new Date("2026-12-20T10:01:00.000Z"));
    expect(sent).toMatchObject({ sequence:1, duplicate:false });
    const list = await listTeamConversations(db, { principalId:"agent-2", type:"all" });
    expect(list.items).toHaveLength(1);
    expect(list.items[0]).toMatchObject({ unreadCount:1, mentionCount:1, messageCount:1 });
    const mentions = await listTeamConversations(db, { principalId:"agent-2", type:"mentions" });
    expect(mentions.items).toHaveLength(1);
    const detail = await getTeamConversation(db, group.conversationId, "agent-2");
    expect(detail.messages).toHaveLength(1);
    expect(detail.messages[0]).toMatchObject({ sequence:1, body:"@Agent Two please review this escalation.", mentions:["agent-2"] });
    await markTeamConversationRead(db, group.conversationId, "agent-2");
    const readList = await listTeamConversations(db, { principalId:"agent-2", type:"all" });
    expect(readList.items[0]).toMatchObject({ unreadCount:0, mentionCount:0 });
  });

  it("shows read receipts to message authors and excludes inactive or unrelated readers", async () => {
    const db = await setup();
    const group = await createTeamGroup(db, {
      actorPrincipalId:"agent-1", name:"Read Receipts", memberPrincipalIds:["agent-2","agent-3"],
    });
    const first = await sendTeamMessage(db, {
      conversationId:group.conversationId, senderPrincipalId:"agent-1",
      body:"Please review this update.", clientMessageId:"team-read-receipt-0001",
    }, new Date("2026-12-20T10:01:00.000Z"));
    let detail = await getTeamConversation(db,group.conversationId,"agent-1");
    expect(detail.messages.find(message=>message.messageId===first.messageId)?.seenBy).toEqual([]);

    await markTeamConversationRead(db,group.conversationId,"agent-2");
    const second = await sendTeamMessage(db, {
      conversationId:group.conversationId, senderPrincipalId:"agent-2",
      body:"I have added the next update.", clientMessageId:"team-read-receipt-0002",
    }, new Date("2026-12-20T10:02:00.000Z"));
    await markTeamConversationRead(db,group.conversationId,"agent-3");

    detail = await getTeamConversation(db,group.conversationId,"agent-1");
    expect(detail.messages.find(message=>message.messageId===first.messageId)?.seenBy)
      .toEqual(["Agent Three","Agent Two"]);
    expect(detail.messages.find(message=>message.messageId===second.messageId)?.seenBy).toEqual([]);

    const secondAuthorView = await getTeamConversation(db,group.conversationId,"agent-2");
    expect(secondAuthorView.messages.find(message=>message.messageId===first.messageId)?.seenBy).toEqual([]);
    expect(secondAuthorView.messages.find(message=>message.messageId===second.messageId)?.seenBy)
      .toEqual(["Agent Three"]);

    await removeTeamMember(db,{
      conversationId:group.conversationId,actorPrincipalId:"agent-1",targetPrincipalId:"agent-3",elevated:false,
    });
    detail = await getTeamConversation(db,group.conversationId,"agent-1");
    expect(detail.messages.find(message=>message.messageId===first.messageId)?.seenBy).toEqual(["Agent Two"]);
  });

  it("deduplicates retried message sends with the same client message ID", async () => {
    const db = await setup();
    const direct = await createTeamDirectConversation(db, { actorPrincipalId:"agent-1", targetPrincipalId:"agent-2" });
    const input = {
      conversationId:direct.conversationId, senderPrincipalId:"agent-1",
      body:"Please check the latest update.", clientMessageId:"team-message-retry-0001",
    };
    const first = await sendTeamMessage(db, input);
    const retry = await sendTeamMessage(db, input);
    expect(first).toMatchObject({ duplicate:false, sequence:1 });
    expect(retry).toMatchObject({ duplicate:true, messageId:first.messageId, sequence:1 });
    const messages = await db.prepare("SELECT COUNT(*) AS total FROM support_team_messages").first<{total:number}>();
    const events = await db.prepare("SELECT COUNT(*) AS total FROM support_outbox WHERE event_type='team.message.created'").first<{total:number}>();
    expect(messages?.total).toBe(1);
    expect(events?.total).toBe(1);
  });

  it("allows group owners to add and remove colleagues but blocks unrelated members", async () => {
    const db = await setup();
    const group = await createTeamGroup(db, {
      actorPrincipalId:"agent-1", name:"Site Operations", memberPrincipalIds:["agent-2"],
    });
    await expect(addTeamMember(db, {
      conversationId:group.conversationId, actorPrincipalId:"agent-2", targetPrincipalId:"agent-3", elevated:false,
    })).rejects.toMatchObject({ code:"team_group_manage_forbidden" });
    await addTeamMember(db, {
      conversationId:group.conversationId, actorPrincipalId:"agent-1", targetPrincipalId:"agent-3", elevated:false,
    });
    expect((await getTeamConversation(db,group.conversationId,"agent-3")).members.map(m=>m.principalId)).toContain("agent-3");
    await removeTeamMember(db, {
      conversationId:group.conversationId, actorPrincipalId:"agent-1", targetPrincipalId:"agent-3", elevated:false,
    });
    await expect(getTeamConversation(db,group.conversationId,"agent-3"))
      .rejects.toMatchObject({ code:"team_conversation_not_found" });
  });

  it("transfers group ownership before the former owner leaves", async () => {
    const db = await setup();
    const group = await createTeamGroup(db, {
      actorPrincipalId:"agent-1", name:"Incident Response", memberPrincipalIds:["agent-2","agent-3"],
    });
    const transferred = await transferTeamOwnership(db, {
      conversationId:group.conversationId, actorPrincipalId:"agent-1",
      targetPrincipalId:"agent-2", elevated:false,
    });
    expect(transferred).toMatchObject({
      previousOwnerPrincipalId:"agent-1", ownerPrincipalId:"agent-2",
    });
    const afterTransfer = await getTeamConversation(db, group.conversationId, "agent-1");
    expect(afterTransfer.conversation.memberRole).toBe("moderator");
    expect(afterTransfer.members.find(member=>member.principalId==="agent-2")?.memberRole).toBe("owner");
    await removeTeamMember(db, {
      conversationId:group.conversationId, actorPrincipalId:"agent-1",
      targetPrincipalId:"agent-1", elevated:false,
    });
    await expect(getTeamConversation(db,group.conversationId,"agent-1"))
      .rejects.toMatchObject({code:"team_conversation_not_found"});
    expect((await getTeamConversation(db,group.conversationId,"agent-2")).conversation.memberRole).toBe("owner");
  });

  it("allows the author to edit a message within 15 minutes and blocks other members", async () => {
    const db = await setup();
    const direct = await createTeamDirectConversation(db, { actorPrincipalId:"agent-1", targetPrincipalId:"agent-2" });
    const sent = await sendTeamMessage(db, {
      conversationId:direct.conversationId,senderPrincipalId:"agent-1",
      body:"Please review this.",clientMessageId:"team-message-edit-0001",
    }, new Date("2026-12-20T10:01:00.000Z"));
    await expect(editTeamMessage(db, {
      messageId:sent.messageId,actorPrincipalId:"agent-2",body:"Changed by another person",
    }, new Date("2026-12-20T10:02:00.000Z"))).rejects.toMatchObject({code:"team_message_edit_forbidden"});
    const edited = await editTeamMessage(db, {
      messageId:sent.messageId,actorPrincipalId:"agent-1",body:"Please review the updated details.",
    }, new Date("2026-12-20T10:05:00.000Z"));
    expect(edited).toMatchObject({messageId:sent.messageId,body:"Please review the updated details."});
    const detail = await getTeamConversation(db,direct.conversationId,"agent-2");
    expect(detail.messages[0]).toMatchObject({
      body:"Please review the updated details.",editedAt:"2026-12-20T10:05:00.000Z",reactions:[],
    });
  });

  it("expires message edits after the 15-minute window", async () => {
    const db = await setup();
    const direct = await createTeamDirectConversation(db, { actorPrincipalId:"agent-1", targetPrincipalId:"agent-2" });
    const sent = await sendTeamMessage(db, {
      conversationId:direct.conversationId,senderPrincipalId:"agent-1",
      body:"Original message",clientMessageId:"team-message-edit-expired-01",
    }, new Date("2026-12-20T10:00:00.000Z"));
    await expect(editTeamMessage(db, {
      messageId:sent.messageId,actorPrincipalId:"agent-1",body:"Too late",
    }, new Date("2026-12-20T10:15:01.000Z"))).rejects.toMatchObject({code:"team_message_edit_window_expired"});
  });

  it("aggregates member reactions, makes adds idempotent and allows only the actor to remove theirs", async () => {
    const db = await setup();
    const direct = await createTeamDirectConversation(db, { actorPrincipalId:"agent-1", targetPrincipalId:"agent-2" });
    const sent = await sendTeamMessage(db, {
      conversationId:direct.conversationId,senderPrincipalId:"agent-1",
      body:"Release is ready.",clientMessageId:"team-message-react-0001",
    });
    const first = await addTeamMessageReaction(db,{messageId:sent.messageId,principalId:"agent-2",emoji:"👍"});
    const duplicate = await addTeamMessageReaction(db,{messageId:sent.messageId,principalId:"agent-2",emoji:"👍"});
    await addTeamMessageReaction(db,{messageId:sent.messageId,principalId:"agent-1",emoji:"👍"});
    expect(first.added).toBe(true);
    expect(duplicate.added).toBe(false);
    const detail = await getTeamConversation(db,direct.conversationId,"agent-2");
    expect(detail.messages[0].reactions).toEqual([{emoji:"👍",count:2,reactedByMe:true}]);
    const removed = await removeTeamMessageReaction(db,{messageId:sent.messageId,principalId:"agent-2",emoji:"👍"});
    expect(removed.removed).toBe(true);
    const refreshed = await getTeamConversation(db,direct.conversationId,"agent-2");
    expect(refreshed.messages[0].reactions).toEqual([{emoji:"👍",count:1,reactedByMe:false}]);
    await expect(addTeamMessageReaction(db,{messageId:sent.messageId,principalId:"agent-2",emoji:"not-an-emoji"}))
      .rejects.toMatchObject({code:"team_reaction_emoji_invalid"});
  });

  it("soft-deletes an author's message, clears reactions and repairs the conversation preview", async () => {
    const db = await setup();
    const direct = await createTeamDirectConversation(db, { actorPrincipalId:"agent-1", targetPrincipalId:"agent-2" });
    const sent = await sendTeamMessage(db, {
      conversationId:direct.conversationId,senderPrincipalId:"agent-1",
      body:"Remove this message.",clientMessageId:"team-message-delete-0001",
    }, new Date("2026-12-20T10:01:00.000Z"));
    await addTeamMessageReaction(db,{messageId:sent.messageId,principalId:"agent-2",emoji:"❤️"});
    await expect(deleteTeamMessage(db,{messageId:sent.messageId,actorPrincipalId:"agent-2"},new Date("2026-12-20T10:02:00.000Z")))
      .rejects.toMatchObject({code:"team_message_delete_forbidden"});
    const removed = await deleteTeamMessage(db,{messageId:sent.messageId,actorPrincipalId:"agent-1"},new Date("2026-12-20T10:03:00.000Z"));
    expect(removed).toMatchObject({deleted:true,duplicate:false});
    const detail = await getTeamConversation(db,direct.conversationId,"agent-2");
    expect(detail.messages).toHaveLength(0);
    const conversation = await db.prepare("SELECT message_count AS messageCount,last_message_preview AS preview FROM support_team_conversations WHERE conversation_id=?")
      .bind(direct.conversationId).first<{messageCount:number;preview:string}>();
    expect(conversation).toMatchObject({messageCount:0,preview:""});
    const reactions = await db.prepare("SELECT COUNT(*) AS total FROM support_team_reactions WHERE message_id=?")
      .bind(sent.messageId).first<{total:number}>();
    expect(reactions?.total).toBe(0);
    expect(await deleteTeamMessage(db,{messageId:sent.messageId,actorPrincipalId:"agent-1"},new Date("2026-12-20T10:04:00.000Z")))
      .toMatchObject({deleted:true,duplicate:true});
  });

  it("prevents mentioning non-members and replying to a message from another conversation", async () => {
    const db = await setup();
    const group = await createTeamGroup(db, { actorPrincipalId:"agent-1", name:"Support Leads", memberPrincipalIds:["agent-2"] });
    await expect(sendTeamMessage(db, {
      conversationId:group.conversationId,senderPrincipalId:"agent-1",
      body:"Hello",clientMessageId:"team-message-mention-01",mentionPrincipalIds:["agent-3"],
    })).rejects.toMatchObject({ code:"team_mention_target_not_member" });
    const direct = await createTeamDirectConversation(db, { actorPrincipalId:"agent-2",targetPrincipalId:"agent-3" });
    const message = await sendTeamMessage(db, {
      conversationId:direct.conversationId,senderPrincipalId:"agent-2",
      body:"Direct note",clientMessageId:"team-message-reply-0001",
    });
    await expect(sendTeamMessage(db, {
      conversationId:group.conversationId,senderPrincipalId:"agent-1",
      body:"Not a valid cross-conversation reply",clientMessageId:"team-message-reply-0002",
      replyToMessageId:message.messageId,
    })).rejects.toMatchObject({ code:"team_reply_target_invalid" });
  });
});
