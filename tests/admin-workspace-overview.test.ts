import { readFileSync } from "node:fs";
import { Script } from "node:vm";
import { describe, expect, it } from "vitest";

const page = readFileSync(new URL("../public/admin.html", import.meta.url), "utf8");
const script = readFileSync(new URL("../public/assets/admin.js", import.meta.url), "utf8");
const styles = readFileSync(new URL("../public/assets/admin.css", import.meta.url), "utf8");

describe("admin operational workspace overview", () => {
  it("shows live operational summary cards in the authenticated workspace", () => {
    for (const id of [
      "adminOverviewOutbox",
      "adminOverviewDead",
      "adminOverviewPush",
      "adminOverviewScans",
      "adminOverviewAgents"
    ]) expect(page).toContain(`id="${id}"`);
    expect(page).toContain('aria-label="Live operational overview"');
  });

  it("derives the summary values from the existing admin API responses", () => {
    expect(script).toContain('setOverviewMetric("Outbox",Number(events.pending||0)');
    expect(script).toContain('setOverviewMetric("Dead",Number(events.dead||0)');
    expect(script).toContain('setOverviewMetric("Push",Number(pd.pending||0)');
    expect(script).toContain('setOverviewMetric("Scans",needsAttention');
    expect(script).toContain('setOverviewMetric("Agents",available');
    expect(script).toContain('agent.effectiveAvailable===true');
  });

  it("shows recent browser push failures and binds the audited retry API action", () => {
    expect(page).toContain('id="pushFailureRows"');
    expect(page).toContain('id="pushFailureCount"');
    expect(page).toContain("Recent failed deliveries");
    expect(script).toContain('push.recentFailures');
    expect(script).toContain('data-push-retry-event');
    expect(script).toContain('/v1/admin/web-push-deliveries/');
    expect(script).toContain('/retry",{method:"POST",body:"{}"}');
    expect(script).toContain('No dead or retrying browser push deliveries.');
    expect(styles).toContain(".push-failure-table");
    expect(styles).toContain("@media(max-width:650px)");
  });

  it("organises administration into separately navigable module views", () => {
    for (const id of ["realtime","knowledge","delivery","notifications","attachments","staff","tickets","presence","retention","sla","saved-replies","quality","satisfaction","retention-history","reliability"]) {
      expect(script).toContain('key:"'+id+'"');
      expect(page).toContain('href="/admin.html?module='+id+'"');
    }
    expect(page).toContain('id="adminBackToOverview"');
    expect(page.match(/class="admin-module-card"[^>]*target="_blank"[^>]*rel="noopener"/g)).toHaveLength(15);
    expect(page).toContain('href="/admin.html?module=knowledge"');
    expect(script).toContain("function activateAdminModulePage(key)");
    expect(script).toContain('new URLSearchParams(location.search).get("module")');
    expect(script).toContain('document.body.classList.add("admin-module-page")');
    expect(styles).toContain("body.admin-module-page .admin-module-view");
    expect(script).toContain("function buildAdminModuleViews()");
    expect(script).toContain("function activateAdminModule(key,scroll)");
    expect(script).toContain('view.dataset.adminView=module.key');
    expect(styles).toContain(".admin-module-toolbar");
    expect(styles).toContain(".admin-module-view[hidden]");
  });

  it("renders the authenticated shell immediately and avoids loading every module on startup", () => {
    expect(script).toContain('$("dashboard").hidden=false;');
    expect(script).toContain('const results=await Promise.allSettled(overviewTasks);');
    expect(script).toContain('async function loadAdminModule(key)');
    expect(script).toContain('case "knowledge":');
    expect(script).toContain("initializeKnowledgeAdminNavigation()");
    expect(script).toContain('await openKnowledgeAdminSection("home")');
    expect(script).not.toContain('run([refreshKnowledge(),refreshKnowledgeFaqs(),refreshKnowledgeFeedback(),refreshKnowledgeAnalytics(),refreshKnowledgeSynonyms()])');
    expect(script).not.toContain('refreshKnowledgeCategories().then(async()=>{await refreshKnowledge();');
  });

  it("styles the summary as responsive cards and keeps browser code valid", () => {
    expect(styles).toContain(".admin-overview-grid");
    expect(styles).toContain("@media(max-width:1100px)");
    expect(styles).toContain("@media(max-width:760px)");
    expect(styles).toContain("@media(max-width:420px)");
    expect(() => new Script(script)).not.toThrow();
  });
});
