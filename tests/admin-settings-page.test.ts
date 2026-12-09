import { readFileSync } from "node:fs";
import { Script } from "node:vm";
import { describe, expect, it } from "vitest";
const bootstrap=readFileSync(new URL("../public/assets/session-bootstrap.js",import.meta.url),"utf8");
const page=readFileSync(new URL("../public/admin/settings.html",import.meta.url),"utf8");
const script=readFileSync(new URL("../public/assets/admin/settings.js",import.meta.url),"utf8");
describe("admin settings centre",()=>{
 it("registers a supervisor/admin protected settings page",()=>{expect(bootstrap).toContain('settings: ["/assets/admin/settings.js"]');expect(bootstrap).toContain('["admin","dashboard","settings"].includes(page)');});
 it("exposes organization profile alongside SLA, business-hours, escalation and retention sections",()=>{expect(page).toContain('data-page="settings"');expect(page).toContain('id="generalForm"');expect(page).toContain('id="organizationName"');expect(page).toContain('id="supportEmail"');expect(page).toContain('id="supportWebsite"');expect(page).toContain('id="workspaceTimezone"');expect(page).toContain('id="slaForm"');expect(page).toContain('id="hoursForm"');expect(page).toContain('id="escalationForm"');expect(page).toContain('id="retentionForm"');expect(page).toContain('id="retentionPreview"');});
 it("explains supervisor read-only access and reapplies permissions to dynamically loaded fields",()=>{expect(page).toContain('id="permissionNotice"');expect(script).toContain("document.querySelectorAll(\"#settings input,#settings select,#settings textarea\")");expect(script).toContain("controls();");});
 it("organizes the settings directory into focused SaaS configuration groups without changing destinations",()=>{expect(script).toContain("function organizeSettingsOverview()");expect(script).toContain("Support policies");expect(script).toContain("People & workflows");expect(script).toContain("Customer experience");expect(script).toContain("Platform security & reliability");expect(script).toContain("settings-category-grid");expect(script).toContain("grid.dataset.organized");});
 it("uses the server-authorized workspace profile API with optimistic versioning",()=>{expect(script).toContain("/v1/admin/workspace-profile");expect(script).toContain("expectedVersion:Number($(\"generalExpectedVersion\").value)");expect(script).toContain("general:loadGeneral");});
 it("uses the existing server-authorized configuration APIs",()=>{expect(script).toContain("/v1/admin/tickets/sla-policy");expect(script).toContain("/v1/admin/tickets/sla-business-hours");expect(script).toContain("/v1/admin/tickets/sla-escalation-policy");expect(script).toContain("/v1/admin/tickets/retention-policy");expect(script).toContain("/v1/admin/tickets/retention-preview");expect(script).toContain('const admin=boot.roles?.includes("admin")===true');});
 it("keeps browser code syntactically valid",()=>{expect(()=>new Script(script)).not.toThrow();});
});
