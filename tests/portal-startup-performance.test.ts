import { readFileSync } from "node:fs";
import { Script } from "node:vm";
import { describe, expect, it } from "vitest";

const bootstrap = readFileSync(new URL("../public/assets/session-bootstrap.js", import.meta.url), "utf8");
const realtime = readFileSync(new URL("../public/assets/realtime.js", import.meta.url), "utf8");

describe("portal startup performance", () => {
  it("does not block portal app loading on the third-party realtime CDN", () => {
    expect(bootstrap).not.toContain('await loadScript("https://cdn.ably.com/lib/ably.min-2.js")');
    expect(bootstrap).toContain('await loadScript("/assets/realtime.js")');
    expect(bootstrap).toContain("await Promise.all([");
    expect(bootstrap).toContain('loadScript("/assets/notifications.js")');
    expect(bootstrap).toContain('loadScript("/assets/attachments.js")');
    expect(realtime).toContain("function ensureAblyLoaded()");
    expect(realtime).toContain('script.src = "https://cdn.ably.com/lib/ably.min-2.js"');
  });

  it("explains why first-time customer provisioning is blocked by unverified WordPress email", () => {
    expect(bootstrap).toContain("Customer email verification is required");
    expect(bootstrap).toContain("verified-email user-meta key");
    expect(bootstrap).toContain("trust for existing WordPress emails");
  });

  it("keeps browser bootstrap and realtime code syntactically valid", () => {
    expect(() => new Script(bootstrap)).not.toThrow();
    expect(() => new Script(realtime)).not.toThrow();
  });
});
