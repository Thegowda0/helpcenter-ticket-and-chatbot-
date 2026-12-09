import { readFileSync } from "node:fs";
import { Script } from "node:vm";
import { describe, expect, it } from "vitest";

const bootstrap = readFileSync(new URL("../public/assets/session-bootstrap.js", import.meta.url), "utf8");
const realtime = readFileSync(new URL("../public/assets/realtime.js", import.meta.url), "utf8");

describe("portal startup performance", () => {
  it("does not block portal app loading on the third-party realtime CDN", () => {
    expect(bootstrap).not.toContain('await loadScript("https://cdn.ably.com/lib/ably.min-2.js")');
    expect(bootstrap).toContain('prerequisites.push(loadScript("/assets/realtime.js"))');
    expect(bootstrap).toContain("await Promise.all(prerequisites)");
    expect(bootstrap).toContain('prerequisites.push(loadScript("/assets/notifications.js"))');
    expect(bootstrap).toContain('prerequisites.push(loadScript("/assets/attachments.js"))');
    expect(realtime).toContain("function ensureAblyLoaded()");
    expect(realtime).toContain('script.src = "https://cdn.ably.com/lib/ably.min-2.js"');
  });

  it("does not block customer sign-in on WordPress email-verification metadata", () => {
    expect(bootstrap).not.toContain("Customer email verification is required");
    expect(bootstrap).toContain("Add an email address to your WordPress profile");
  });

  it("silently validates an existing session and reveals sign-in only when needed", () => {
    expect(bootstrap).toContain("if (notice) notice.hidden = true;");
    expect(bootstrap).toContain("if (!response.ok || !body.data");
    expect(bootstrap).toContain("showNotice(\"Sign-in required\", message)");
    expect(bootstrap.indexOf("if (notice) notice.hidden = true;")).toBeLessThan(bootstrap.indexOf("await currentSession()"));
  });

  it("keeps browser bootstrap and realtime code syntactically valid", () => {
    expect(() => new Script(bootstrap)).not.toThrow();
    expect(() => new Script(realtime)).not.toThrow();
  });
});
