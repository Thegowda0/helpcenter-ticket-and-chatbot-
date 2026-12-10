import { afterEach, describe, expect, it } from "vitest";
import { applyMigrations } from "../src/db/migrations";
import { migrations } from "../src/db/registry";
import {
  createContactInquiry,
  listContactInquiries,
  updateContactInquiryStatus,
} from "../src/support/contact-inquiries";
import { SQLiteD1 } from "./sqlite-d1";

describe("Contact inquiry service", () => {
  let database: SQLiteD1 | undefined;
  afterEach(() => database?.close());

  async function setup() {
    database = new SQLiteD1();
    const db = database as unknown as D1Database;
    await applyMigrations(db, migrations);
    return db;
  }

  const validInput = {
    name: "Asha Customer",
    email: "asha@example.com",
    subject: "Order delivery question",
    message: "Please help me check the latest status of my order.",
  };

  it("stores a valid inquiry and returns a stable reference code", async () => {
    const db = await setup();
    const result = await createContactInquiry(db, {
      ...validInput,
      idempotencyKey: "contact-form-key-00000001",
    }, "2026-12-10T08:00:00.000Z");

    expect(result.created).toBe(true);
    expect(result.inquiry).toMatchObject({
      status: "new",
      referenceCode: /^HC-261210-[A-F0-9]{6}$/,
    });
    const listed = await listContactInquiries(db);
    expect(listed.total).toBe(1);
    expect(listed.items[0]).toMatchObject(validInput);
  });

  it("returns the original inquiry for a repeated idempotency key", async () => {
    const db = await setup();
    const first = await createContactInquiry(db, {
      ...validInput,
      idempotencyKey: "contact-form-key-00000002",
    });
    const second = await createContactInquiry(db, {
      ...validInput,
      idempotencyKey: "contact-form-key-00000002",
    });

    expect(first.created).toBe(true);
    expect(second.created).toBe(false);
    expect(second.inquiry.inquiryId).toBe(first.inquiry.inquiryId);
    expect((await listContactInquiries(db)).total).toBe(1);
  });

  it("rejects reuse of an idempotency key for different content", async () => {
    const db = await setup();
    await createContactInquiry(db, {
      ...validInput,
      idempotencyKey: "contact-form-key-00000003",
    });
    await expect(createContactInquiry(db, {
      ...validInput,
      subject: "A different subject",
      idempotencyKey: "contact-form-key-00000003",
    })).rejects.toMatchObject({ code: "contact_idempotency_conflict" });
  });

  it("validates email and required fields before writing", async () => {
    const db = await setup();
    await expect(createContactInquiry(db, {
      ...validInput,
      email: "not-an-email",
      idempotencyKey: "contact-form-key-00000004",
    })).rejects.toMatchObject({ code: "contact_email_invalid" });
    expect((await listContactInquiries(db)).total).toBe(0);
  });

  it("enforces the per-email hourly submission limit", async () => {
    const db = await setup();
    for (let i = 0; i < 5; i++) {
      await createContactInquiry(db, {
        ...validInput,
        idempotencyKey: "contact-form-rate-key-" + String(i).padStart(4, "0"),
      }, "2026-12-10T08:0" + i + ":00.000Z");
    }
    await expect(createContactInquiry(db, {
      ...validInput,
      idempotencyKey: "contact-form-rate-key-0005",
    }, "2026-12-10T08:06:00.000Z")).rejects.toMatchObject({ code: "contact_rate_limited" });
  });

  it("filters by status and updates with optimistic version checks", async () => {
    const db = await setup();
    const created = await createContactInquiry(db, {
      ...validInput,
      idempotencyKey: "contact-form-key-00000006",
    });
    const updated = await updateContactInquiryStatus(db, created.inquiry.inquiryId, {
      status: "in_progress",
      expectedVersion: 1,
    });
    expect(updated).toMatchObject({ status: "in_progress", version: 2 });
    expect((await listContactInquiries(db, { status: "new" })).total).toBe(0);
    expect((await listContactInquiries(db, { status: "in_progress" })).total).toBe(1);
    await expect(updateContactInquiryStatus(db, created.inquiry.inquiryId, {
      status: "resolved",
      expectedVersion: 1,
    })).rejects.toMatchObject({ code: "contact_inquiry_version_conflict" });
  });
});
