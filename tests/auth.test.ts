import { describe, expect, it } from "vitest";
import { signWordPressAssertion, verifyWordPressAssertion } from "../src/auth/assertion";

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
