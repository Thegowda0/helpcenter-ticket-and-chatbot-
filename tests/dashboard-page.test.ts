import { readFileSync } from "node:fs";
import { Script } from "node:vm";
import { describe, expect, it } from "vitest";

const bootstrap = readFileSync(new URL("../public/assets/session-bootstrap.js", import.meta.url), "utf8");
const dashboard = readFileSync(new URL("../public/assets/dashboard.js", import.meta.url), "utf8");
const page = readFileSync(new URL("../public/dashboard.html", import.meta.url), "utf8");

describe("supervisor operations dashboard", () => {
  it("registers a supervisor-only dashboard session and loads its own app", () => {
    expect(bootstrap).toContain('dashboard: ["/assets/dashboard.js"]');
    expect(bootstrap).toContain('page === "dashboard" ? "/assets/dashboard.js"');
    expect(bootstrap).toContain('["admin","dashboard","settings","organizations"].includes(page)');
  });

  it("provides the workload, ticket and live-chat views", () => {
    expect(page).toContain('data-page="dashboard"');
    expect(dashboard).toContain("/v1/admin/agents/presence");
    expect(dashboard).toContain("/v1/tickets?queue=all&limit=50");
    expect(dashboard).toContain("/v1/agent/live-chats?queue=waiting");
  });

  it("contains syntactically valid browser JavaScript", () => {
    expect(() => new Script(dashboard)).not.toThrow();
  });
});
