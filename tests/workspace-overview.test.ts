import { readFileSync } from "node:fs";
import { Script } from "node:vm";
import { describe, expect, it } from "vitest";

const agentPage = readFileSync(new URL("../public/agent.html", import.meta.url), "utf8");
const agentScript = readFileSync(new URL("../public/assets/agent.js", import.meta.url), "utf8");
const agentStyles = readFileSync(new URL("../public/assets/shared/agent-responsive.css", import.meta.url), "utf8");
const supportRoutes = readFileSync(new URL("../src/routes/support.ts", import.meta.url), "utf8");
const agentRefinementStyles = readFileSync(new URL("../public/assets/agent-refinement.css", import.meta.url), "utf8");
const customerPage = readFileSync(new URL("../public/index.html", import.meta.url), "utf8");
const customerScript = readFileSync(new URL("../public/assets/app.js", import.meta.url), "utf8");
const customerStyles = readFileSync(new URL("../public/assets/shared/customer-experience.css", import.meta.url), "utf8");
const customerRefinementStyles = readFileSync(new URL("../public/assets/customer-refinement.css", import.meta.url), "utf8");
const customerCreatePage = readFileSync(new URL("../public/customer/create-ticket.html", import.meta.url), "utf8");
const customerCreateScript = readFileSync(new URL("../public/assets/customer/create-ticket.js", import.meta.url), "utf8");
const settingsPage = readFileSync(new URL("../public/admin/settings.html", import.meta.url), "utf8");
const settingsScript = readFileSync(new URL("../public/assets/admin/settings.js", import.meta.url), "utf8");
const settingsRefinementStyles = readFileSync(new URL("../public/assets/admin/settings-refinement.css", import.meta.url), "utf8");
const adminPage = readFileSync(new URL("../public/admin.html", import.meta.url), "utf8");
const adminScript = readFileSync(new URL("../public/assets/admin.js", import.meta.url), "utf8");
const adminStyles = readFileSync(new URL("../public/assets/admin.css", import.meta.url), "utf8");
const knowledgeAdminStyles = readFileSync(new URL("../public/assets/knowledge-admin-refinement.css", import.meta.url), "utf8");

describe("agent and customer workspace overviews", () => {
  it("keeps the agent dashboard as one inbox-first workspace", () => {
    expect(agentPage).toContain('id="workspace" class="workspace"');
    expect(agentPage).toContain('class="agent-main-grid"');
    expect(agentPage).toContain('id="tickets"');
    expect(agentPage).toContain('id="messages"');
    expect(agentPage).toContain('class="facts"');
    expect(agentPage).toContain('id="agentScheduleButton"');
    expect(agentPage).toContain('id="headerAvailabilityToggle"');
    expect(agentPage).not.toContain("agent-workspace-nav");
    expect(agentPage).not.toContain("agent-overview-card");
    expect(agentPage).not.toContain('target="_blank"');
    expect(agentScript).toContain('const agentModuleView=""');
    expect(agentScript).toContain('scheduleButton.addEventListener("click"');
    expect(agentRefinementStyles).toContain(".agent-main-grid");
    expect(agentRefinementStyles).toContain("@media(max-width:620px)");
  });

  it("keeps ticket, live-chat, conversation and SLA operations available inside the inbox", () => {
    expect(agentPage).toContain('data-workspace="tickets"');
    expect(agentPage).toContain('data-workspace="chats"');
    expect(agentPage).toContain('data-queue="assigned"');
    expect(agentPage).toContain('data-queue="unassigned"');
    expect(agentPage).toContain('data-queue="closed_by_me"');
    expect(agentScript).toContain("function ticketSlaSummary(ticket)");
    expect(agentScript).toContain("SLA breached");
    expect(agentScript).toContain("/v1/agent/live-chats?queue=");
    expect(agentScript).toContain("/v1/tickets?");
    expect(supportRoutes).toContain("t.first_response_due_at AS firstResponseDueAt");
    expect(supportRoutes).toContain("t.resolution_due_at AS resolutionDueAt");
    expect(supportRoutes).toContain("t.sla_paused_at AS slaPausedAt");
  });

  it("provides the responsive agent workspace layout at tablet and phone widths", () => {
    expect(agentStyles).toContain(".agent-main-grid");
    expect(agentStyles).toContain("@media(max-width:900px)");
    expect(agentStyles).toContain("@media(max-width:760px)");
    expect(agentStyles).toContain("@media(max-width:360px)");
  });

  it("provides a focused customer portal and dedicated request creation page", () => {
    expect(customerPage).toContain("customer-workspace-nav");
    expect(customerPage).toContain("data-customer-nav=\"overview\"");
    expect(customerPage).toContain("data-customer-nav=\"create\"");
    expect(customerPage).toContain('href="/?view=live-support"');
    expect(customerPage).not.toContain('target="_blank"');
    expect(customerScript).toContain('$("aiSupportPanel").hidden=!isOverview');
    expect(customerScript).toContain("if(isOverview)initializeAiSupport()");
    expect(customerScript).toContain("if(notificationSection)notificationSection.hidden=false");
    expect(customerScript).toContain("const hasRequestedTicket=Boolean(customerParams.get(\"ticket\"))");
    expect(customerScript).toContain("const hasRequestedLiveChat=Boolean(customerParams.get(\"liveChat\"))");
    expect(customerScript).toContain('get("view")||"overview"');
    expect(customerScript).toContain("const isOverview=state.moduleView===\"overview\"");
    expect(customerCreatePage).toContain('data-page="create-ticket"');
    expect(customerCreatePage).toContain('id="customerTicketPriority"');
    expect(customerCreateScript).toContain('api("/v1/tickets"');
    expect(customerCreateScript).toContain("window.HCAttachments.upload");
    expect(customerRefinementStyles).toContain(".customer-create-card");
  });

  it("summarises customer requests from the current result page and exposes workspace shortcuts", () => {
    expect(customerPage).toContain('id="customerMetricTotal"');
    expect(customerPage).toContain('id="customerMetricOpen"');
    expect(customerPage).toContain('id="customerMetricWaiting"');
    expect(customerPage).toContain('id="customerMetricClosed"');
    expect(customerPage).toContain('href="/?view=waiting"');
    expect(customerPage).toContain('href="/?view=closed"');
    expect(customerScript).toContain("function customerModuleTickets()");
    expect(customerScript).toContain('state.moduleView==="waiting"');
    expect(customerPage).toContain('href="/customer/create-ticket.html"');
    expect(customerPage).toContain('id="createTicketPanel" class="create-ticket-panel" aria-labelledby="createTicketTitle" hidden');
    expect(customerPage).toContain('href="/knowledge.html"');
    expect(customerPage).toContain('href="/customer/account.html"');
    expect(customerScript).toContain("function renderCustomerOverview()");
    expect(customerScript).toContain('limit:"25"');
    expect(customerScript).toContain("function renderMessages(forceBottom=false)");
    expect(customerScript).toContain("oldTop+(list.scrollHeight-oldHeight)");
    expect(customerScript).toContain("if(forceBottom||nearBottom)list.scrollTop=list.scrollHeight");
    expect(customerScript).toContain("if(state.ticket?.humanConversationId!==conversationId)return");
  });

  it("organizes settings into a category overview and focused policy pages", () => {
    expect(settingsPage).toContain("settings-overview-grid");
    expect(settingsPage.match(/class="settings-overview-card"[^>]*target="_blank"[^>]*rel="noopener"/g)).toHaveLength(20);
    expect(settingsPage).toContain('href="/admin.html?module=knowledge"');
    expect(settingsPage).toContain('data-settings-section="sla"');
    expect(settingsPage).toContain('data-settings-section="hours"');
    expect(settingsScript).toContain('get("section")||"overview"');
    expect(settingsScript).toContain("loaders[section]");
    expect(settingsRefinementStyles).toContain(".settings-overview-grid");
    expect(settingsRefinementStyles).toContain("#settingsSectionNav[hidden]");
    expect(settingsRefinementStyles).toContain("#settingsGrid[hidden]{display:none!important}");
    expect(settingsRefinementStyles).toContain("@media(max-width:650px)");
  });

  it("opens focused admin modules in separate tabs and gives Knowledge Base separate work areas", () => {
    expect(adminPage.match(/class="admin-module-card"[^>]*target="_blank"[^>]*rel="noopener"/g)).toHaveLength(15);
    expect(adminScript).toContain('initializeKnowledgeAdminNavigation()');
    expect(adminScript).toContain('await openKnowledgeAdminSection("home")');
    expect(adminScript).toContain('data-kb-admin-open');
    expect(adminScript).toContain('data-kb-admin-nav');
    expect(adminScript).toContain('articles:async()=>{await refreshKnowledgeCategories();await refreshKnowledge();}');
    expect(adminScript).toContain('faqs:async()=>{await refreshKnowledgeCategories();await refreshKnowledgeFaqs();}');
    expect(adminScript).not.toContain('run([refreshKnowledge(),refreshKnowledgeFaqs(),refreshKnowledgeFeedback(),refreshKnowledgeAnalytics(),refreshKnowledgeSynonyms()])');
    expect(knowledgeAdminStyles).toContain(".knowledge-admin-card-grid");
    expect(adminStyles).toContain(".admin-module-card:hover");
  });

  it("keeps all workspace browser scripts syntactically valid", () => {
    expect(() => new Script(agentScript)).not.toThrow();
    expect(() => new Script(customerScript)).not.toThrow();
    expect(() => new Script(customerCreateScript)).not.toThrow();
    expect(() => new Script(settingsScript)).not.toThrow();
    expect(() => new Script(adminScript)).not.toThrow();
  });
});
