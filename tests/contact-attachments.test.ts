import { afterEach, describe, expect, it, vi } from "vitest";
import { applyMigrations } from "../src/db/migrations";
import { migrations } from "../src/db/registry";
import {
  attachContactAttachment,
  createContactUploadSession,
  readContactAttachment,
  uploadContactAttachment,
} from "../src/support/contact-attachments";
import { createContactInquiry, listContactInquiries } from "../src/support/contact-inquiries";
import type { Env } from "../src/env";
import { SQLiteD1 } from "./sqlite-d1";

describe("secure Contact form attachments", () => {
  let sqlite: SQLiteD1 | undefined;
  afterEach(() => sqlite?.close());

  async function setup() {
    sqlite = new SQLiteD1();
    const db = sqlite as unknown as D1Database;
    await applyMigrations(db, migrations);
    return db;
  }

  const png = Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 1, 2, 3]);
  const asArrayBuffer = (bytes: Uint8Array): ArrayBuffer => {
    const copy = new Uint8Array(bytes.byteLength);
    copy.set(bytes);
    return copy.buffer;
  };

  function makeEnv() {
    const objects = new Map<string, Uint8Array>();
    const bucket = {
      put: vi.fn(async (key: string, bytes: Uint8Array) => { objects.set(key, bytes); }),
      get: vi.fn(async (key: string) => {
        const bytes = objects.get(key);
        return bytes ? { body: new Blob([asArrayBuffer(bytes)]).stream() } : null;
      }),
      delete: vi.fn(async (key: string) => { objects.delete(key); }),
    };
    const scanner = {
      fetch: vi.fn(async (_url: string, init: RequestInit) => {
        const bytes = new Uint8Array(await new Response(init.body).arrayBuffer());
        const digest = Array.from(
          new Uint8Array(await crypto.subtle.digest("SHA-256", asArrayBuffer(bytes))),
          b => b.toString(16).padStart(2, "0"),
        ).join("");
        return new Response(JSON.stringify({ verdict: "clean", sha256: digest }), { status: 200 });
      }),
    };
    return {
      env: { SUPPORT_ATTACHMENTS: bucket, ATTACHMENT_SCANNER: scanner } as unknown as Env,
      bucket,
      scanner,
      objects,
    };
  }

  it("creates an expiring session and stores only a clean, scanned file in private R2", async () => {
    const db = await setup();
    const { env, bucket, scanner, objects } = makeEnv();
    const session = await createContactUploadSession(db, "192.0.2.10", new Date("2026-12-10T10:00:00.000Z"));
    const attachment = await uploadContactAttachment(
      env, db, session.uploadToken,
      new File([asArrayBuffer(png)], "proof.png", { type: "image/png" }),
      new Date("2026-12-10T10:01:00.000Z"),
    );

    expect(session.expiresAt).toBe("2026-12-10T11:00:00.000Z");
    expect(scanner.fetch).toHaveBeenCalledTimes(1);
    expect(bucket.put).toHaveBeenCalledTimes(1);
    expect(attachment).toMatchObject({
      fileName: "proof.png",
      contentType: "image/png",
      byteSize: png.byteLength,
    });
    expect(objects.size).toBe(1);
  });

  it("fails closed when private malware scanning is not configured", async () => {
    const db = await setup();
    const session = await createContactUploadSession(db, "192.0.2.11");
    const env = { SUPPORT_ATTACHMENTS: { put: vi.fn() } } as unknown as Env;

    await expect(uploadContactAttachment(
      env, db, session.uploadToken, new File([png], "proof.png"),
    )).rejects.toMatchObject({ code: "attachment_scanner_unavailable" });
  });

  it("rejects extension spoofing and files over the original 5 MB cap before scanning", async () => {
    const db = await setup();
    const session = await createContactUploadSession(db, "192.0.2.12");
    const { env, scanner } = makeEnv();

    await expect(uploadContactAttachment(
      env, db, session.uploadToken, new File([asArrayBuffer(new TextEncoder().encode("not a png"))], "proof.png"),
    )).rejects.toMatchObject({ code: "contact_attachment_type_invalid" });

    await expect(uploadContactAttachment(
      env, db, session.uploadToken, new File([asArrayBuffer(new Uint8Array(5 * 1024 * 1024 + 1))], "big.pdf"),
    )).rejects.toMatchObject({ code: "contact_attachment_size_invalid" });

    expect(scanner.fetch).not.toHaveBeenCalled();
  });

  it("links a clean attachment to one inquiry, lists it for administrators and supports private download", async () => {
    const db = await setup();
    const { env } = makeEnv();
    const session = await createContactUploadSession(db, "192.0.2.13");
    const attachment = await uploadContactAttachment(
      env, db, session.uploadToken, new File([png], "proof.png", { type: "image/png" }),
    );
    const created = await createContactInquiry(db, {
      name: "Asha Customer",
      email: "asha@example.com",
      subject: "Delivery question",
      message: "Please check this damaged parcel image.",
      idempotencyKey: "contact-attachment-submit-key-0001",
      attachmentId: attachment.attachmentId,
    });

    await attachContactAttachment(db, session.uploadToken, attachment.attachmentId, created.inquiry.inquiryId);
    await attachContactAttachment(db, session.uploadToken, attachment.attachmentId, created.inquiry.inquiryId);

    const list = await listContactInquiries(db);
    expect(list.items[0].attachments).toHaveLength(1);
    expect(list.items[0].attachments?.[0]).toMatchObject({
      fileName: "proof.png",
      contentType: "image/png",
    });

    const response = await readContactAttachment(env, db, created.inquiry.inquiryId, attachment.attachmentId);
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
  });

  it("does not permit an upload token to link the same attachment to a second inquiry", async () => {
    const db = await setup();
    const { env } = makeEnv();
    const session = await createContactUploadSession(db, "192.0.2.14");
    const attachment = await uploadContactAttachment(
      env, db, session.uploadToken, new File([png], "proof.png"),
    );
    const first = await createContactInquiry(db, {
      name: "Asha Customer", email: "asha@example.com", subject: "First question",
      message: "Please check the first request with this file.",
      idempotencyKey: "contact-attachment-submit-key-0002",
      attachmentId: attachment.attachmentId,
    });
    const second = await createContactInquiry(db, {
      name: "Asha Customer", email: "asha@example.com", subject: "Second question",
      message: "Please check the second request with this file.",
      idempotencyKey: "contact-attachment-submit-key-0003",
      attachmentId: attachment.attachmentId,
    });
    await attachContactAttachment(db, session.uploadToken, attachment.attachmentId, first.inquiry.inquiryId);
    await expect(attachContactAttachment(db, session.uploadToken, attachment.attachmentId, second.inquiry.inquiryId))
      .rejects.toMatchObject({ code: "contact_attachment_not_available" });
  });
});
