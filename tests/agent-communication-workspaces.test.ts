import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const mailPage = readFileSync(new URL("../public/agent/email.html", import.meta.url), "utf8");
const teamPage = readFileSync(new URL("../public/agent/team.html", import.meta.url), "utf8");
const supportPage = readFileSync(new URL("../public/agent.html", import.meta.url), "utf8");
const sessionBootstrap = readFileSync(new URL("../public/assets/session-bootstrap.js", import.meta.url), "utf8");
const mailScript = readFileSync(new URL("../public/assets/agent-email.js", import.meta.url), "utf8");
const teamScript = readFileSync(new URL("../public/assets/agent-team.js", import.meta.url), "utf8");
const supportRoutes = readFileSync(new URL("../src/routes/support.ts", import.meta.url), "utf8");

describe("separate agent communication workspaces", () => {
  it("keeps customer email separate from support tickets and internal team chat", () => {
    expect(mailPage).toContain('data-page="agent-email"');
    expect(mailPage).toContain("Customer email workspace");
    expect(mailPage).toContain('href="/agent/team.html"');
    expect(mailPage).toContain('href="/agent.html"');
    expect(teamPage).toContain('data-page="agent-team"');
    expect(teamPage).toContain("Internal communication");
    expect(teamPage).toContain('href="/agent/email.html"');
    expect(teamPage).toContain('href="/agent.html"');
    expect(supportPage).toContain('href="/agent/email.html"');
    expect(supportPage).toContain('href="/agent/team.html"');
    expect(supportPage).toContain("Support inbox");
    const responsiveSupportStyles = readFileSync(new URL("../public/assets/agent-refinement.css", import.meta.url), "utf8");
    expect(responsiveSupportStyles).toContain("Keep workspace navigation reachable on phones");
    expect(supportPage).toContain("Email inbox");
  });

  it("authenticates both new workspaces with the existing staff-role boundary", () => {
    expect(sessionBootstrap).toContain('"agent-email": []');
    expect(sessionBootstrap).toContain('"agent-team": []');
    expect(sessionBootstrap).toContain('["agent","agent-email","agent-team"].includes(page)');
    expect(sessionBootstrap).toContain('["agent","supervisor","admin"].includes(role)');
    expect(sessionBootstrap).toContain('document.getElementById("workspaceHeader")');
    expect(sessionBootstrap).toContain('document.getElementById("workspace")');
  });

  it("uses responsive, reduced-motion layouts and avoids fabricated message data", () => {
    expect(mailPage).toContain("grid-template-columns:64px 236px minmax(0,1fr)");
    expect(mailPage).toContain("@media(max-width:680px)");
    expect(mailPage).toContain("prefers-reduced-motion:reduce");
    expect(mailPage).toContain("[hidden]{display:none!important}");
    expect(teamPage).toContain("grid-template-columns:64px 250px minmax(0,1fr)");
    expect(teamPage).toContain("@media(max-width:680px)");
    expect(teamPage).toContain("prefers-reduced-motion:reduce");
    expect(teamPage).toContain("[hidden]{display:none!important}");
    expect(mailPage).toContain('id="mailList"');
    expect(mailPage).toContain('id="mailDetailView"');
    expect(mailPage).toContain('id="mailboxForm"');
    expect(mailScript).toContain("/v1/agent/email-mailboxes");
    expect(mailScript).toContain("/v1/agent/emails?");
    expect(mailScript).toContain("/reply");
    expect(mailScript).toContain("Idempotency-Key");
    expect(supportRoutes).toContain("sendAgentEmailReply");
    expect(sessionBootstrap).toContain('/assets/agent-email.js');
    expect(sessionBootstrap).toContain('/assets/agent-team.js');
    expect(teamPage).toContain('id="teamCreateDialog"');
    expect(teamPage).toContain('id="teamComposer"');
    expect(teamScript).toContain("/v1/agent/team/conversations");
    expect(teamScript).toContain("/v1/agent/team/direct");
    expect(teamScript).toContain("/v1/agent/team/groups");
    expect(teamScript).toContain("/v1/agent/team/staff");
    expect(teamScript).toContain("mentionPrincipalIds");
    expect(teamScript).toContain("/owner");
    expect(teamScript).toContain("Make owner");
    expect(supportRoutes).toContain("transferTeamOwnership");
    expect(supportRoutes).toContain("sendTeamMessage");
    expect(teamPage).toContain("Your team conversations");
    expect(mailPage).not.toMatch(/Example Customer|sample@|Test User/i);
    expect(teamPage).not.toMatch(/Example Customer|sample@|Test User/i);
    expect(teamPage).toContain("team-message-reactions");
    expect(teamScript).toContain("/reactions");
    expect(teamScript).toContain("method:\"PATCH\"");
    expect(teamScript).toContain("method:\"DELETE\"");
    expect(supportRoutes).toContain("editTeamMessage");
    expect(supportRoutes).toContain("deleteTeamMessage");
    expect(supportRoutes).toContain("addTeamMessageReaction");
    expect(supportRoutes).toContain("removeTeamMessageReaction");
    expect(teamPage).toContain('id="teamFileInput"');
    expect(teamPage).toContain('id="teamAttachButton"');
    expect(teamScript).toContain("/attachments");
    expect(teamScript).toContain("attachmentIds");
    expect(teamScript).toContain("Security scan pending");
    expect(supportRoutes).toContain("uploadTeamAttachment");
    expect(supportRoutes).toContain("readTeamAttachment");
    expect(teamPage).toContain('id="teamMessageSearchDialog"');
    expect(teamPage).toContain('id="teamMessageSearchConversation"');
    expect(teamPage).toContain('id="teamMessageSearchSender"');
    expect(teamPage).toContain('id="teamMessageSearchFrom"');
    expect(teamPage).toContain('id="teamMessageSearchAttachments"');
    expect(teamScript).toContain("/v1/agent/team/search?");
    expect(teamScript).toContain("aroundSequence");
    expect(supportRoutes).toContain("searchTeamMessages");

  });
});
