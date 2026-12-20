import { afterEach, describe, expect, it } from "vitest";
import { applyMigrations } from "../src/db/migrations";
import { migrations } from "../src/db/registry";
import {
  createEmailMailbox, getAgentEmailThread, ingestInboundEmail,
  listAgentEmailThreads, markAgentEmailThreadRead, sendAgentEmailReply, sendAgentNewEmail,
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
  it("reopens a closed email thread when a customer sends a follow-up", async () => {
    const { db } = await setup();
    const original = await ingestInboundEmail({ DB: db } as never, {
      envelopeFrom: "customer@example.net", envelopeTo: "support@example.test",
      messageId: "<closed-original@example.net>", inReplyTo: null, references: [],
      subject: "Delivery update", text: "Original request", attachments: [],
    });
    await db.prepare("UPDATE support_email_threads SET status='closed' WHERE thread_id=?").bind(original.threadId).run();
    const followUp = await ingestInboundEmail({ DB: db } as never, {
      envelopeFrom: "customer@example.net", envelopeTo: "support@example.test",
      messageId: "<closed-followup@example.net>", inReplyTo: "<closed-original@example.net>",
      references: ["<closed-original@example.net>"], subject: "Re: Delivery update",
      text: "I have another question.", attachments: [],
    });
    expect(followUp.threadId).toBe(original.threadId);
    const detail = await getAgentEmailThread(db, original.threadId!, "agent-1", false);
    expect(detail.thread.status).toBe("open");
    expect(detail.messages).toHaveLength(2);
  });

  it("sends a threaded SMTP2GO reply, persists the provider result, and deduplicates retries", async () => {
    const { db } = await setup();
    const inbound = await ingestInboundEmail({ DB: db } as never, {
      envelopeFrom: "customer@example.net", envelopeTo: "support@example.test",
      messageId: "<customer-message@example.net>", inReplyTo: null, references: [],
      subject: "Order update", text: "Please share the latest status.", attachments: [],
      receivedAt: "2026-12-20T08:01:00.000Z",
    });
    const requests: Array<{url:string;apiKey:string;body:Record<string,unknown>}> = [];
    const fetcher = async (url: RequestInfo | URL, init?: RequestInit) => {
      requests.push({
        url: String(url),
        apiKey: new Headers(init?.headers).get("X-Smtp2go-Api-Key") || "",
        body: JSON.parse(String(init?.body || "{}")),
      });
      return new Response(JSON.stringify({
        data: { succeeded: 1, failed: 0, email_id: "smtp2go-123" },
      }), { status: 200, headers: { "Content-Type": "application/json" } });
    };
    const input = {
      threadId: inbound.threadId!,
      principalId: "agent-1",
      elevated: false,
      content: "Thank you for contacting support. We are checking your order.",
      clientMessageId: "reply-attempt-12345678",
    };
    const sent = await sendAgentEmailReply(
      { SMTP2GO_API_KEY: "test-api-key" } as never, db, input, fetcher as typeof fetch,
      new Date("2026-12-20T08:05:00.000Z"),
    );
    expect(sent).toMatchObject({ status: "sent", duplicate: false, providerMessageId: "smtp2go-123" });
    expect(requests).toHaveLength(1);
    expect(requests[0].url).toBe("https://api.smtp2go.com/v3/email/send");
    expect(requests[0].apiKey).toBe("test-api-key");
    expect(requests[0].body).toMatchObject({
      sender: "Customer Support <support@example.test>",
      to: ["customer@example.net"],
      subject: "Re: Order update",
      text_body: input.content,
      fastaccept: true,
    });
    expect((requests[0].body.custom_headers as Array<{header:string;value:string}>).some(header =>
      header.header === "In-Reply-To" && header.value === "<customer-message@example.net>")).toBe(true);

    const retry = await sendAgentEmailReply(
      { SMTP2GO_API_KEY: "test-api-key" } as never, db, input, fetcher as typeof fetch,
      new Date("2026-12-20T08:06:00.000Z"),
    );
    expect(retry).toMatchObject({ status: "sent", duplicate: true, messageId: sent.messageId });
    expect(requests).toHaveLength(1);
    const messages = await db.prepare(
      "SELECT direction,send_status AS sendStatus FROM support_email_messages WHERE thread_id=? ORDER BY created_at,message_id",
    ).bind(inbound.threadId).all<{direction:string;sendStatus:string}>();
    expect(messages.results).toEqual([
      { direction: "inbound", sendStatus: "received" },
      { direction: "outbound", sendStatus: "sent" },
    ]);
  });

  it("sends new To/Cc email through SMTP2GO, records its sender and exposes it only in that agent's Sent folder", async () => {
    const {db,mailbox}=await setup();
    const requests:Array<{url:string;body:Record<string,unknown>}>=[];
    const fetcher=async(url:RequestInfo|URL,init?:RequestInit)=>{
      requests.push({url:String(url),body:JSON.parse(String(init?.body||"{}"))});
      return new Response(JSON.stringify({data:{succeeded:1,failed:0,email_id:"smtp2go-compose-123"}}),{
        status:200,headers:{"Content-Type":"application/json"},
      });
    };
    const input={
      mailboxId:mailbox.mailboxId,principalId:"agent-1",
      to:["first@example.net","second@example.net"],cc:["copy@example.org"],
      subject:"Welcome to HelpCenter",content:"Thank you for contacting our team.",
      clientMessageId:"compose-attempt-12345678",
    };
    const sent=await sendAgentNewEmail({SMTP2GO_API_KEY:"test-api-key"} as never,db,input,fetcher as typeof fetch,
      new Date("2026-12-20T08:05:00.000Z"));
    expect(sent).toMatchObject({status:"sent",duplicate:false,providerMessageId:"smtp2go-compose-123"});
    expect(requests).toHaveLength(1);
    expect(requests[0].url).toBe("https://api.smtp2go.com/v3/email/send");
    expect(requests[0].body).toMatchObject({
      sender:"Customer Support <support@example.test>",
      to:["first@example.net","second@example.net"],
      cc:["copy@example.org"],
      subject:input.subject,text_body:input.content,fastaccept:true,
    });
    const detail=await getAgentEmailThread(db,sent.threadId,"agent-1",false);
    expect(detail.messages).toHaveLength(1);
    expect(detail.messages[0]).toMatchObject({
      direction:"outbound",senderPrincipalId:"agent-1",to:input.to,cc:input.cc,
      sendStatus:"sent",subject:input.subject,textBody:input.content,
    });
    const ownSent=await listAgentEmailThreads(db,{
      principalId:"agent-1",elevated:false,mailboxId:mailbox.mailboxId,folder:"sent",
    });
    expect(ownSent.items).toHaveLength(1);
    expect(ownSent.items[0].threadId).toBe(sent.threadId);
    const otherSent=await listAgentEmailThreads(db,{
      principalId:"admin-1",elevated:true,mailboxId:mailbox.mailboxId,folder:"sent",
    });
    expect(otherSent.items).toHaveLength(0);
    const retry=await sendAgentNewEmail({SMTP2GO_API_KEY:"test-api-key"} as never,db,input,fetcher as typeof fetch,
      new Date("2026-12-20T08:06:00.000Z"));
    expect(retry).toMatchObject({status:"sent",duplicate:true,threadId:sent.threadId,messageId:sent.messageId});
    expect(requests).toHaveLength(1);
  });

  it("rejects invalid compose recipients before creating a thread or calling SMTP2GO", async () => {
    const {db,mailbox}=await setup();
    let called=false;
    await expect(sendAgentNewEmail({SMTP2GO_API_KEY:"test-api-key"} as never,db,{
      mailboxId:mailbox.mailboxId,principalId:"agent-1",to:["not-an-address"],cc:[],
      subject:"Invalid recipient",content:"Do not send.",clientMessageId:"compose-invalid-123456",
    },async()=>{
      called=true;
      return new Response("{}",{status:200});
    })).rejects.toMatchObject({code:"email_recipient_invalid"});
    expect(called).toBe(false);
    const count=await db.prepare("SELECT COUNT(*) AS total FROM support_email_threads").first<{total:number}>();
    expect(count?.total).toBe(0);
  });

  it("does not call SMTP2GO when its API key is absent", async () => {
    const { db } = await setup();
    const inbound = await ingestInboundEmail({ DB: db } as never, {
      envelopeFrom: "customer@example.net", envelopeTo: "support@example.test",
      messageId: "<customer-message-2@example.net>", inReplyTo: null, references: [],
      subject: "Need help", text: "Please advise.", attachments: [],
    });
    let called = false;
    await expect(sendAgentEmailReply({} as never, db, {
      threadId: inbound.threadId!, principalId: "agent-1", elevated: false,
      content: "Thanks", clientMessageId: "reply-without-key-1234",
    }, async () => {
      called = true;
      return new Response("{}",{status:200});
    })).rejects.toMatchObject({ code: "smtp2go_not_configured" });
    expect(called).toBe(false);
  });

});
