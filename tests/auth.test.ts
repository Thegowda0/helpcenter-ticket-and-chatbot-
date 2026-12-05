import { describe, expect, it } from "vitest";
import { signWordPressAssertion, verifyWordPressAssertion } from "../src/auth/assertion";
import { revokeSupportSession, revokeSupportSessionAndDevicePush } from "../src/auth/sessions";

const secret = "test-only-shared-secret-with-at-least-32-characters";
const config = { secret, issuer: "wordpress:hckimg.site", audience: "helpcenter-support-api", nowSeconds: 1_800_000_000 };

describe("WordPress signed identity assertion contract", () => {
  it("verifies a valid short-lived signed assertion", async () => {
    const payload = {
      iss: config.issuer, aud: config.audience, sub: "42",
      iat: config.nowSeconds, exp: config.nowSeconds + 60,
      nonce: "abcdefghijklmnopqrstuvwx",
      email: "customer@example.com", email_verified: true, name: "Customer",
    };
    const envelope = await signWordPressAssertion(payload, secret);
    await expect(verifyWordPressAssertion(envelope, config)).resolves.toMatchObject({ sub: "42", nonce: payload.nonce });
  });

  it("rejects a modified payload and an incorrect signature", async () => {
    const payload = {
      iss: config.issuer, aud: config.audience, sub: "42",
      iat: config.nowSeconds, exp: config.nowSeconds + 60,
      nonce: "abcdefghijklmnopqrstuvwx",
    };
    const envelope = await signWordPressAssertion(payload, secret);
    await expect(verifyWordPressAssertion({ ...envelope, payload: envelope.payload.slice(0, -2) + "aa" }, config)).rejects.toThrow();
    await expect(verifyWordPressAssertion({ ...envelope, signature: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA" }, config)).rejects.toThrow();
  });

  it("rejects expired, overlong, wrong-audience and malformed subjects", async () => {
    const base = {
      iss: config.issuer, aud: config.audience, sub: "42",
      iat: config.nowSeconds, exp: config.nowSeconds + 60,
      nonce: "abcdefghijklmnopqrstuvwx",
    };
    for (const patch of [
      { exp: config.nowSeconds - 1 },
      { exp: config.nowSeconds + 91 },
      { aud: "another-service" },
      { sub: "42abc" },
    ]) {
      const envelope = await signWordPressAssertion({ ...base, ...patch }, secret);
      await expect(verifyWordPressAssertion(envelope, config)).rejects.toThrow();
    }
  });

  it("rejects an unconfigured or weak secret", async () => {
    const payload = {
      iss: config.issuer, aud: config.audience, sub: "42",
      iat: config.nowSeconds, exp: config.nowSeconds + 60,
      nonce: "abcdefghijklmnopqrstuvwx",
    };
    const envelope = await signWordPressAssertion(payload, secret);
    await expect(verifyWordPressAssertion(envelope, { ...config, secret: "short" })).rejects.toThrow();
  });
});


describe("support session revocation", () => {
 it("revokes only the requested session id", async () => {
  const calls: Array<{sql:string;values:unknown[]}> = [];
  const database = {prepare(sql:string){return {bind(...values:unknown[]){return {async run(){calls.push({sql,values});return {success:true};}};}};}} as unknown as D1Database;
  await revokeSupportSession(database,"session-current",1800000123);
  expect(calls).toHaveLength(1);
  expect(calls[0].sql).toContain("WHERE session_id = ? AND revoked_at IS NULL");
  expect(calls[0].values).toEqual([1800000123,"session-current"]);
 });
 it("fails closed when D1 cannot persist revocation", async () => {
  const database = {prepare(){return {bind(){return {async run(){return {success:false};}};}};}} as unknown as D1Database;
  await expect(revokeSupportSession(database,"session-current",1800000123)).rejects.toMatchObject({code:"session_revocation_failed"});
 });
});


describe("atomic support session and device push revocation", () => {
  it("revokes only the current principal's device endpoint in the same D1 batch", async () => {
    const calls: Array<{ sql: string; values: unknown[] }> = [];
    const database = {
      prepare(sql: string) {
        return {
          bind(...values: unknown[]) {
            return { sql, values };
          };
        };
      },
      async batch(statements: Array<{ sql: string; values: unknown[] }>) {
        calls.push(...statements);
        return [{ success: true, meta: { changes: 1 } }, { success: true, meta: { changes: 1 } }];
      },
    } as unknown as D1Database;
    await expect(revokeSupportSessionAndDevicePush(database, {
      session_id: "session-current", principal_id: "customer-1",
    }, "https://fcm.googleapis.com/device-endpoint", 1800000123)).resolves.toEqual({ pushRevoked: true });
    expect(calls).toHaveLength(2);
    expect(calls[0].sql).toContain("WHERE principal_id = ? AND endpoint = ? AND revoked_at IS NULL");
    expect(calls[0].values).toEqual([
      "2027-01-15T08:02:03.000Z", "2027-01-15T08:02:03.000Z",
      "customer-1", "https://fcm.googleapis.com/device-endpoint",
    ]);
    expect(calls[1].sql).toContain("WHERE session_id = ? AND revoked_at IS NULL");
    expect(calls[1].values).toEqual([1800000123, "session-current"]);
  });

  it("rejects oversized endpoints before revoking the session", async () => {
    const database = { batch: async () => { throw new Error("must not run"); } } as unknown as D1Database;
    await expect(revokeSupportSessionAndDevicePush(database, {
      session_id: "session-current", principal_id: "customer-1",
    }, "x".repeat(2049))).rejects.toMatchObject({ code: "invalid_push_endpoint" });
  });

  it("fails closed when either atomic revocation statement fails", async () => {
    const database = {
      prepare(sql: string) { return { bind(...values: unknown[]) { return { sql, values }; } }; },
      async batch() { return [{ success: true }, { success: false }]; },
    } as unknown as D1Database;
    await expect(revokeSupportSessionAndDevicePush(database, {
      session_id: "session-current", principal_id: "customer-1",
    }, "https://fcm.googleapis.com/device-endpoint", 1800000123)).rejects.toMatchObject({ code: "session_revocation_failed" });
  });
});
