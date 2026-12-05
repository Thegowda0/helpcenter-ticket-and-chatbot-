import { describe, expect, it, vi } from "vitest";
import { createLiveChatRequest } from "../src/support/live-chat-create";

function dbWithExisting(hash: string, resourceId = "chat-existing") {
  const statements: Array<{ sql: string; values: unknown[] }> = [];
  const db = {
    prepare: vi.fn((sql: string) => {
      const statement = {
        bind: (...values: unknown[]) => { statements.push({ sql, values }); return statement; },
        first: async () => sql.includes("FROM support_idempotency_keys")
          ? { requestHash: hash, resourceId }
          : { liveChatId: resourceId, conversationId: "conversation-existing", status: "waiting", assignedAgentPrincipalId: null, requestedAt: "2026-12-05T00:00:00.000Z" },
      };
      return statement;
    }),
    batch: vi.fn(async () => [{ success: true, meta: { changes: 0 } }, ...Array.from({ length: 4 }, () => ({ success: true, meta: { changes: 0 } }))]),
  };
  return { db: db as unknown as D1Database, statements };
}

describe("live-chat creation idempotency", () => {
  it("rejects missing or malformed idempotency keys before database access", async () => {
    const { db } = dbWithExisting("hash");
    await expect(createLiveChatRequest(db, { customerPrincipalId: "customer-1", subject: "Help", idempotencyKey: "short" }))
      .rejects.toMatchObject({ status: 400, code: "idempotency_key_required" });
    expect(db.batch).not.toHaveBeenCalled();
  });

  it("returns the original chat for a repeated key and same payload", async () => {
    const { db } = dbWithExisting("unused");
    const input = { customerPrincipalId: "customer-1", subject: "Help", idempotencyKey: "request-key-123456" };
    const firstHash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify({ subject: input.subject })));
    const expected = Array.from(new Uint8Array(firstHash), b => b.toString(16).padStart(2, "0")).join("");
    const { db: matchingDb } = dbWithExisting(expected);
    const result = await createLiveChatRequest(matchingDb, input);
    expect(result).toMatchObject({ liveChatId: "chat-existing", conversationId: "conversation-existing", created: false });
    expect(matchingDb.batch).toHaveBeenCalledTimes(1);
  });

  it("rejects reuse of a key with a different request payload", async () => {
    const { db } = dbWithExisting("different-hash");
    await expect(createLiveChatRequest(db, {
      customerPrincipalId: "customer-1", subject: "Different subject", idempotencyKey: "request-key-123456",
    })).rejects.toMatchObject({ status: 409, code: "idempotency_key_conflict" });
  });
});
