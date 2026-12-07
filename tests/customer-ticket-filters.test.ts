import { readFileSync } from "node:fs";
import { Script } from "node:vm";
import { describe, expect, it } from "vitest";

const html = readFileSync(new URL("../public/index.html", import.meta.url), "utf8");
const app = readFileSync(new URL("../public/assets/app.js", import.meta.url), "utf8");

describe("customer ticket search and status filters", () => {
  it("exposes only supported ticket statuses in the customer portal", () => {
    for (const status of ["queued", "pending_email", "active", "waiting_agent", "waiting_customer", "closed", "archived", "converted"]) {
      expect(html).toContain(`<option value="${status}">`);
    }
    expect(html).toContain('id="ticketSearch"');
    expect(html).toContain('id="ticketStatusFilter"');
  });

  it("sends search and status filters to the ticket list endpoint", () => {
    expect(app).toContain('if(search)query.set("q",search);');
    expect(app).toContain('if(status)query.set("status",status);');
    expect(app).toContain('query.set("before",cursor.before);');
    expect(app).toContain('query.set("beforeId",cursor.beforeId);');
  });

  it("ignores stale responses after a newer filter request", () => {
    expect(app).toContain('if(requestId!==state.ticketListRequest||search!==state.ticketSearch||status!==state.ticketStatus)return;');
    expect(() => new Script(app)).not.toThrow();
  });
});
