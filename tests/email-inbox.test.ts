import { afterEach, describe, expect, it } from "vitest";
import { applyMigrations } from "../src/db/migrations";
import { migrations } from "../src/db/registry";
import {
  createEmailMailbox, getAgentEmailThread, ingestInboundEmail,
  listAgentEmailThreads, markAgentEmailThreadRead,
} from "../src/support/email-inbox";
import { SQLiteD1 } from "./sqlite-d1";

describe("shared customer email inbox", () => {
  let sqlite: SQLiteD1 | undefined;
  afterEach(() => sqlite?.close());

  async function setup() {
    sqlite = new SQLiteD1();
    const db = sqlite as unknown as D1Database;
    await applyMigrations(db, migrations);
    const at = "2026-12-20T08:00:00.000Z";
    await sqlite.prepare(
      "INSERT INTO support_principals (principal_id,principal_type,status,display_name,email_normalized,created_at,updated_at) VALUES ('agent-1','agent','active','Agent One','agent@example.test',?,?),( 'admin-1','admin','active','Admin One','admin@example.test',?,?)",
    ).bind(at,at,at,at).run();
    await sqlite.prepare(
      "INSERT INTO principal_roles (assignment_id,principal_id,role,granted_at) VALUES ('role-agent-1','agent-1','agent',?),('role-admin-1','admin-1','admin',?)",
    ).bind(at,at).run();
    const mailbox = await createEmailMailbox(db, {
      emailAddress: "support@example.test", displayName: "Customer Support",
      assignmentMode: "automatic", actorPrincipalId: "admin-1",
    }, new Date(at));
    const objects = new Map<string, Uint8Array>();
    const bucket = {
      async put(key: string, value: ArrayBuffer | ArrayBufferView) {
        const bytes = value instanceof ArrayBuffer
          ? new Uint8Array(value)
          : new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
        objects.set(key, new Uint8Array(bytes));
      },
      async delete(key: string) { objects.delete(key); },
      async get(key: string) {
        const bytes = objects.get(key);
        return bytes ? { body: bytes, arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) } : null;
      },
    };
    return { db, mailbox, bucket };
  }

  it("routes envelope recipients into the matching shared mailbox and assigns new threads automatically", async () => {
    const { db, mailbox } = await setup();
    const received = await ingestInboundEmail({ DB: db } as never, {
      envelopeFrom: "customer@example.net", envelopeTo: "support@example.test",
      messageId: "<email-100@example.net>", inReplyTo: null, references: [],
      senderName: "Customer", subject: "Order status",
      text: "Hello, please check my order.", html: "<p>Hello</p>",
      to: ["support@example.test"], cc: [], attachments: [],
      receivedAt: "2026-12-20T08:01:00.000Z",
    });
    expect(received).toMatchObject({ matched: true, duplicate: false, attachments: 0 });
    const list = await listAgentEmailThreads(db, {
      principalId: "agent-1", elevated: false, mailboxId: mailbox.mailboxId, folder: "inbox",
    });
    expect(list.items).toHaveLength(1);
    expect(list.items[0]).toMatchObject({
      threadId: received.threadId, requesterEmail: "customer@example.net",
      subject: "Order status", assignedAgentPrincipalId: "agent-1", unread: true,
    });
    const detail = await getAgentEmailThread(db, received.threadId!, "agent-1", false);
    expect(detail.messages).toHaveLength(1);
    expect(detail.messages[0]).toMatchObject({
      direction: "inbound", internetMessageId: "<email-100@example.net>",
      textBody: "Hello, please check my order.",
    });
  });

  it("deduplicates provider retries by mailbox and Message-ID", async () => {
    const { db } = await setup();
    const email = {
      envelopeFrom: "customer@example.net", envelopeTo: "support@example.test",
      messageId: "<email-101@example.net>", inReplyTo: null, references: [],
      subject: "Duplicate delivery", text: "Only store once.", attachments: [],
    };
    const first = await ingestInboundEmail({ DB: db } as never, email);
    const retry = await ingestInboundEmail({ DB: db } as never, email);
    expect(first.duplicate).toBe(false);
    expect(retry).toMatchObject({ matched: true, duplicate: true, threadId: first.threadId });
    const count = await db.prepare("SELECT COUNT(*) AS total FROM support_email_messages").first<{ total: number }>();
    expect(count?.total).toBe(1);
  });

  it("threads replies using In-Reply-To and references, and marks the thread read per agent", async () => {
    const { db } = await setup();
    const original = await ingestInboundEmail({ DB: db } as never, {
      envelopeFrom: "customer@example.net", envelopeTo: "support@example.test",
      messageId: "<original@example.net>", inReplyTo: null, references: [],
      subject: "Re: Delivery query", text: "Original query", attachments: [],
      receivedAt: "2026-12-20T08:01:00.000Z",
    });
    const reply = await ingestInboundEmail({ DB: db } as never, {
      envelopeFrom: "customer@example.net", envelopeTo: "support@example.test",
      messageId: "<reply@example.net>", inReplyTo: "<original@example.net>",
      references: ["<original@example.net>"], subject: "Re: Re: Delivery query",
      text: "Additional detail", attachments: [],
      receivedAt: "2026-12-20T08:02:00.000Z",
    });
    expect(reply.threadId).toBe(original.threadId);
    const count = await db.prepare("SELECT COUNT(*) AS total FROM support_email_threads").first<{ total: number }>();
    expect(count?.total).toBe(1);
    const detail = await getAgentEmailThread(db, original.threadId!, "agent-1", false);
    expect(detail.messages).toHaveLength(2);
    await markAgentEmailThreadRead(db, original.threadId!, "agent-1", false, new Date("2026-12-20T08:03:00.000Z"));
    const list = await listAgentEmailThreads(db, { principalId: "agent-1", elevated: false, folder: "inbox" });
    expect(list.items[0].unread).toBe(false);
  });

  it("does not accept recipients that are not configured as active mailboxes", async () => {
    const { db } = await setup();
    const result = await ingestInboundEmail({ DB: db } as never, {
      envelopeFrom: "customer@example.net", envelopeTo: "unknown@example.test",
      messageId: "<not-routed@example.net>", inReplyTo: null, references: [],
      subject: "Unrouted", text: "Do not store this.", attachments: [],
    });
    expect(result).toMatchObject({ matched: false, duplicate: false, threadId: null });
    const count = await db.prepare("SELECT COUNT(*) AS total FROM support_email_messages").first<{ total: number }>();
    expect(count?.total).toBe(0);
  });

  it("stores attachments in the private bucket and keeps them quarantined", async () => {
    const { db, bucket } = await setup();
    const bytes = new TextEncoder().encode("invoice content");
    const result = await ingestInboundEmail({ DB: db, SUPPORT_ATTACHMENTS: bucket } as never, {
      envelopeFrom: "customer@example.net", envelopeTo: "support@example.test",
      messageId: "<attachment@example.net>", inReplyTo: null, references: [],
      subject: "Invoice", text: "Please see attached.", attachments: [{
        fileName: "../../invoice.txt", contentType: "text/plain", content: bytes,
      }],
    });
    expect(result).toMatchObject({ matched: true, attachments: 1 });
    const row = await db.prepare(
      "SELECT file_name AS fileName,scan_status AS scanStatus,object_key AS objectKey FROM support_email_attachments LIMIT 1",
    ).first<{ fileName: string; scanStatus: string; objectKey: string }>();
    expect(row?.fileName).toBe(".._.._invoice.txt");
    expect(row?.scanStatus).toBe("pending");
    expect(await bucket.get(row!.objectKey)).not.toBeNull();
  });
});
