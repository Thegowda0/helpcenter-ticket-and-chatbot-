import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const source = readFileSync(new URL("../public/assets/agent.js", import.meta.url), "utf8");

describe("agent workspace bootstrap", () => {
  it("uses the declared bootstrap object for notification read-state sync", () => {
    expect(source).toContain('const notificationPrincipal=String(boot.principalId||"");');
    expect(source).not.toContain('const notificationPrincipal=String(bootstrap.principalId||"");');
  });
});
