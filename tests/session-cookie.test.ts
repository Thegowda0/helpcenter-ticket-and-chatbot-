import { describe, expect, it } from "vitest";
import { readSupportSessionToken, supportSessionClearCookie, supportSessionSetCookie } from "../src/auth/session-cookie";

const token = "A".repeat(43);

describe("first-party support session cookies", () => {
  it("reads the host-only session cookie", () => {
    const request = new Request("https://support.test/v1/tickets", {
      headers: { Cookie: `theme=dark; __Host-hc_session=${token}` },
    });
    expect(readSupportSessionToken(request)).toBe(token);
  });

  it("prefers a valid bearer token for non-browser integrations", () => {
    const request = new Request("https://support.test/v1/tickets", {
      headers: { Authorization: `Bearer ${token}`, Cookie: "__Host-hc_session=invalid" },
    });
    expect(readSupportSessionToken(request)).toBe(token);
  });

  it("fails closed for invalid or duplicate cookie values", () => {
    for (const cookie of [
      "__Host-hc_session=bad",
      `__Host-hc_session=${token}; __Host-hc_session=${token}`,
    ]) {
      const request = new Request("https://support.test/v1/tickets", { headers: { Cookie: cookie } });
      expect(() => readSupportSessionToken(request)).toThrowError(
        expect.objectContaining({ status: 401, code: "authentication_required" }),
      );
    }
  });

  it("creates and clears a Secure, HttpOnly, SameSite=Lax host-only cookie", () => {
    expect(supportSessionSetCookie(token, 1800000060, 1800000000)).toBe(
      `__Host-hc_session=${token}; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=60`,
    );
    const cleared = supportSessionClearCookie();
    expect(cleared).toContain("__Host-hc_session=;");
    expect(cleared).toContain("Secure");
    expect(cleared).toContain("HttpOnly");
    expect(cleared).toContain("SameSite=Lax");
    expect(cleared).toContain("Max-Age=0");
  });
});
