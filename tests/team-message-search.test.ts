import { afterEach, describe, expect, it } from "vitest";
import { applyMigrations } from "../src/db/migrations";
import { migrations } from "../src/db/registry";
import {
  createTeamDirectConversation, getTeamConversation, searchTeamMessages, sendTeamMessage,
} from "../src/support/team-messaging";
import { SQLiteD1 } from "./sqlite-d1";

describe("member-scoped Team message history search", () => {
  let sqlite: SQLiteD1 | undefined;
  afterEach(() => sqlite?.close());

  async function setup() {
    sqlite = new SQLiteD1();
    const database = sqlite as unknown as D1Database;
    await applyMigrations(database, migrations);
    const at = "2026-01-01T00:00:00.000Z";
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
       VALUES ('search-role-1','agent-1','agent',?),
              ('search-role-2','agent-2','agent',?),
              ('search-role-3','agent-3','agent',?)`,
    ).bind(at,at,at).run();
    const direct = await createTeamDirectConversation(database, {
      actorPrincipalId: "agent-1", targetPrincipalId: "agent-2",
    });
    return { database, direct };
  }

  it("searches message text and attached filenames with sender and date filters", async () => {
    const { database, direct } = await setup();
    const first = await sendTeamMessage(database, {
      conversationId: direct.conversationId, senderPrincipalId: "agent-1",
      body: "Refund status: the package was dispatched.",
      clientMessageId: "team-search-message-0001",
    }, new Date("2026-04-01T09:00:00.000Z"));
    const second = await sendTeamMessage(database, {
      conversationId: direct.conversationId, senderPrincipalId: "agent-2",
      body: "Please review the supporting documents.",
      clientMessageId: "team-search-message-0002",
    }, new Date("2026-04-02T10:00:00.000Z"));
    await sendTeamMessage(database, {
      conversationId: direct.conversationId, senderPrincipalId: "agent-1",
      body: "Escalation case notes are complete.",
      clientMessageId: "team-search-message-0003",
    }, new Date("2026-04-03T11:00:00.000Z"));

    await sqlite!.prepare(
      `INSERT INTO support_team_attachments
        (attachment_id,conversation_id,message_id,uploaded_by_principal_id,object_key,file_name,
         content_type,byte_size,sha256_hex,scan_status,status,created_at,attached_at)
       VALUES ('search-attachment-1',?,?, 'agent-2','team-attachments/search/invoice',
         'invoice-april.pdf','application/pdf',128,'${"a".repeat(64)}','clean','attached',?,?)`,
    ).bind(direct.conversationId, second.messageId, "2026-04-02T10:00:00.000Z", "2026-04-02T10:00:01.000Z").run();

    const byFileName = await searchTeamMessages(database, {
      principalId: "agent-1", query: "INVOICE", attachmentsOnly: true,
    });
    expect(byFileName.items).toHaveLength(1);
    expect(byFileName.items[0]).toMatchObject({
      messageId: second.messageId, senderPrincipalId: "agent-2",
      attachments: [{ fileName: "invoice-april.pdf", scanStatus: "clean" }],
    });

    const senderAndDate = await searchTeamMessages(database, {
      principalId: "agent-1", senderPrincipalId: "agent-1",
      from: "2026-04-01", to: "2026-04-01",
    });
    expect(senderAndDate.items).toHaveLength(1);
    expect(senderAndDate.items[0].messageId).toBe(first.messageId);

    const bodyMatch = await searchTeamMessages(database, { principalId: "agent-2", query: "REFUND" });
    expect(bodyMatch.items).toHaveLength(1);
    expect(bodyMatch.items[0].messageId).toBe(first.messageId);
  });

  it("does not disclose another staff member's conversations and paginates without duplicates", async () => {
    const { database, direct } = await setup();
    for (let index = 1; index <= 3; index++) {
      await sendTeamMessage(database, {
        conversationId: direct.conversationId, senderPrincipalId: index === 2 ? "agent-2" : "agent-1",
        body: "Quarterly case record " + index,
        clientMessageId: "team-search-page-000" + index,
      }, new Date("2026-05-0" + index + "T12:00:00.000Z"));
    }

    const hiddenFromOutsider = await searchTeamMessages(database, {
      principalId: "agent-3", query: "quarterly",
    });
    expect(hiddenFromOutsider.items).toEqual([]);

    const firstPage = await searchTeamMessages(database, {
      principalId: "agent-1", query: "quarterly", limit: 1,
    });
    expect(firstPage.items).toHaveLength(1);
    expect(firstPage.hasMore).toBe(true);
    expect(firstPage.nextCursor).toBeTruthy();

    const secondPage = await searchTeamMessages(database, {
      principalId: "agent-1", query: "quarterly", limit: 1,
      before: firstPage.nextCursor!.before,
      beforeMessageId: firstPage.nextCursor!.beforeMessageId,
    });
    expect(secondPage.items).toHaveLength(1);
    expect(secondPage.items[0].messageId).not.toBe(firstPage.items[0].messageId);
    expect(secondPage.hasMore).toBe(true);
  });

  it("loads a bounded message window around a historical search result", async () => {
    const { database, direct } = await setup();
    for (let index = 1; index <= 65; index++) {
      await sendTeamMessage(database, {
        conversationId: direct.conversationId, senderPrincipalId: index % 2 ? "agent-1" : "agent-2",
        body: "Historical sequence " + index,
        clientMessageId: "team-search-center-" + String(index).padStart(4, "0"),
      }, new Date(Date.UTC(2026, 6, 1, 0, 0, index)));
    }
    const detail = await getTeamConversation(database, direct.conversationId, "agent-2", 61, 35);
    expect(detail.messages).toHaveLength(61);
    expect(detail.messages[0].sequence).toBe(5);
    expect(detail.messages.at(-1)?.sequence).toBe(65);
    expect(detail.messages.some(message => message.sequence === 35)).toBe(true);
    expect(detail.latestSequence).toBe(65);
    expect(detail.hasMore).toBe(true);
  });

  it("rejects empty, malformed and reversed search filters", async () => {
    const { database } = await setup();
    await expect(searchTeamMessages(database, { principalId: "agent-1" }))
      .rejects.toMatchObject({ status: 400, code: "team_message_search_filter_required" });
    await expect(searchTeamMessages(database, { principalId: "agent-1", from: "2026-02-30" }))
      .rejects.toMatchObject({ status: 400, code: "team_message_search_date_invalid" });
    await expect(searchTeamMessages(database, {
      principalId: "agent-1", from: "2026-04-03", to: "2026-04-01",
    })).rejects.toMatchObject({ status: 400, code: "team_message_search_date_range_invalid" });
    await expect(searchTeamMessages(database, { principalId: "agent-1", query: "x" }))
      .rejects.toMatchObject({ status: 400, code: "team_message_search_query_invalid" });
  });
});
