import { describe, expect, it, vi } from "vitest";
import { acceptStaffInvitation } from "../src/support/admin-invitations";

function databaseMock(changes = 1) {
  const statement = {
    bind: vi.fn(() => statement),
    first: vi.fn(async () => ({ role: "agent" })),
    run: vi.fn(async () => ({ success: true, meta: { changes } })),
  };
  const database = {
    prepare: vi.fn(() => statement),
    batch: vi.fn(async (statements: unknown[]) => statements.map(() => ({ success: true, meta: { changes } }))),
  };
  return { database: database as unknown as D1Database, statement, raw: database };
}

const assertion = {
  iss: "wordpress:hckimg.site",
  sub: "42",
  nonce: "abcdefghijklmnopqrstuvwx",
  exp: 1_800_000_060,
  email: "agent@example.com",
  email_verified: true,
};

describe("staff invitation activation", () => {
  it("requires an explicit verified-email claim before database access", async () => {
    const mock = databaseMock();
    await expect(acceptStaffInvitation(mock.database, {
      token: "A".repeat(43),
      assertion: { ...assertion, email_verified: false },
    })).rejects.toMatchObject({ code: "invalid_staff_invitation" });
    expect(mock.raw.batch).not.toHaveBeenCalled();
  });

  it("creates a staff session through one atomic D1 batch", async () => {
    const mock = databaseMock();
    const result = await acceptStaffInvitation(mock.database, {
      token: "A".repeat(43),
      assertion,
    }, 1_800_000_000);
    expect(mock.raw.batch).toHaveBeenCalledTimes(1);
    expect(mock.raw.batch.mock.calls[0][0]).toHaveLength(7);
    expect(result).toMatchObject({ role: "agent", expiresAt: 1_800_003_600 });
    expect(result.principalId).toMatch(/^[0-9a-f-]{36}$/);
    expect(result.sessionToken).toMatch(/^[A-Za-z0-9_-]{40,64}$/);
  });

  it("rejects a token that has already been consumed or does not match", async () => {
    const mock = databaseMock(0);
    await expect(acceptStaffInvitation(mock.database, {
      token: "A".repeat(43),
      assertion,
    }, 1_800_000_000)).rejects.toMatchObject({ code: "invalid_staff_invitation" });
  });
});
