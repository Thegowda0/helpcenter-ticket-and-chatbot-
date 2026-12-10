import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const admin = readFileSync(new URL("../public/assets/admin.js", import.meta.url), "utf8");
const agentHtml = readFileSync(new URL("../public/agent.html", import.meta.url), "utf8");
const agentJs = readFileSync(new URL("../public/assets/agent.js", import.meta.url), "utf8");
const agentCss = readFileSync(new URL("../public/assets/agent-refinement.css", import.meta.url), "utf8");

describe("admin ticket detail navigation", () => {
  it("marks admin-origin ticket links without changing the existing ticket deep link", () => {
    expect(admin).toContain('href="/agent.html?ticket=\'+encodeURIComponent(ticket.ticketId)+\'&amp;source=admin-tickets"');
    expect(admin).toContain('target="_blank" rel="noopener"');
  });

  it("shows a fixed return link only for a ticket opened from the admin manager", () => {
    expect(agentHtml).toContain('id="adminReturnLink" class="admin-return-link" href="/admin.html?module=tickets" hidden');
    expect(agentJs).toContain('initialAgentParams.get("source")==="admin-tickets"&&Boolean(initialRequestedTicket)');
    expect(agentJs).toContain('$("adminReturnLink").hidden=!initialRequestedFromAdmin;');
    expect(agentJs).toContain("new URLSearchParams(location.search)");
  });

  it("styles the contextual return link for desktop and mobile", () => {
    expect(agentCss).toContain("body.app-staff .admin-return-link");
    expect(agentCss).toContain("@media(max-width:620px)");
  });
});
