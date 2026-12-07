import { readFileSync } from "node:fs";
import { Script } from "node:vm";
import { describe, expect, it } from "vitest";
const bootstrap=readFileSync(new URL("../public/assets/session-bootstrap.js",import.meta.url),"utf8");
const page=readFileSync(new URL("../public/admin/organizations.html",import.meta.url),"utf8");
const script=readFileSync(new URL("../public/assets/admin/organizations.js",import.meta.url),"utf8");
describe("platform organization management",()=>{
 it("registers a supervisor/admin protected organizations page",()=>{expect(bootstrap).toContain('organizations: ["/assets/admin/organizations.js"]');expect(bootstrap).toContain('["admin","dashboard","settings","organizations"].includes(page)');expect(bootstrap).toContain('window.__HC_ORGANIZATIONS_BOOTSTRAP__ = session');});
 it("provides organization creation and registry views",()=>{expect(page).toContain('data-page="organizations"');expect(page).toContain('id="createOrganization"');expect(page).toContain('id="organizationRows"');expect(page).toContain("Tenant isolation is not enabled yet");});
 it("uses the server-authorized organization APIs and restricts creation to platform admins",()=>{expect(script).toContain('/v1/admin/organizations?limit=200');expect(script).toContain('/v1/admin/organizations",{method:"POST"');expect(script).toContain('boot.roles?.includes("admin")===true');});
 it("keeps browser code syntactically valid",()=>{expect(()=>new Script(script)).not.toThrow();});
});