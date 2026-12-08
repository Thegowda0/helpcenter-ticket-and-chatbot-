import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const redirects = readFileSync(new URL("../public/_redirects", import.meta.url), "utf8");
const bootstrap = readFileSync(new URL("../public/assets/session-bootstrap.js", import.meta.url), "utf8");
const customerHome = readFileSync(new URL("../public/index.html", import.meta.url), "utf8");
const customerCreatePage = readFileSync(new URL("../public/customer/create-ticket.html", import.meta.url), "utf8");
const staffLogin = readFileSync(new URL("../public/staff-login.html", import.meta.url), "utf8");
const staffSso = readFileSync(new URL("../public/staff-sso-login.html", import.meta.url), "utf8");
const customerAccount = readFileSync(new URL("../public/assets/customer/account.js", import.meta.url), "utf8");
const wrangler = readFileSync(new URL("../wrangler.toml", import.meta.url), "utf8");
const deployWorkflow = readFileSync(new URL("../.github/workflows/deploy-production.yml", import.meta.url), "utf8");
const staffBridge = readFileSync(new URL("../wordpress-plugin/helpcenter-cloudflare-bridge.php", import.meta.url), "utf8");

describe("Worker clean portal URLs and main-site identity handoff", () => {
  it("uses native Workers clean URLs without reverse redirects to .html", () => {
    expect(wrangler).toContain('html_handling = "auto-trailing-slash"');
    for (const source of ["/admin", "/admin/settings", "/customer/account", "/customer/notifications", "/customer/create-ticket", "/staff-login", "/staff-sso-login", "/staff-password", "/staff-activate"]) {
      expect(redirects).not.toMatch(new RegExp("^" + source.replaceAll("/", "\\/") + "\\s+.*\\.html", "m"));
    }
    expect(redirects).not.toContain("/admin /admin.html");
    expect(redirects).not.toContain("/customer/account /customer/account.html");
  });

  it("registers the dedicated customer ticket-creation entry with the SSO bootstrap", () => {
    expect(customerCreatePage).toContain('data-page="create-ticket"');
    expect(bootstrap).toContain('"create-ticket": ["/assets/attachments.js", "/assets/customer/create-ticket.js"]');
    expect(bootstrap).toContain('"create-ticket"].includes(page)');
    expect(bootstrap).toContain('page === "create-ticket" ? "/assets/customer/create-ticket.js"');
    expect(deployWorkflow).toContain('"/customer/create-ticket"');
    expect(deployWorkflow).toContain('["/customer/create-ticket.html", "/customer/create-ticket"]');
    expect(deployWorkflow).toContain("node --check public/assets/customer/create-ticket.js");
  });

  it("keeps customer account errors visible instead of leaving a blank hidden page", () => {
    expect(customerAccount).toContain('$("accountView").hidden=false;$("pageError").textContent=error.message');
  });

  it("offers the existing WordPress customer login when a Worker session is missing", () => {
    expect(customerHome).toContain('href="https://hckimg.site/help-center/"');
    expect(bootstrap).toContain('href:"https://hckimg.site/help-center/"');
    expect(bootstrap).toContain('label:"Sign in with your main-site customer account"');
    expect(bootstrap).toContain('notice.querySelector(".hc-main-site-login, .customer-main-site-login")');
  });

  it("offers the WordPress staff and administrator identity bridge without weakening Worker role checks", () => {
    expect(staffLogin).toContain('href="https://hckimg.site/support-agent/"');
    expect(staffLogin).toContain('href="https://hckimg.site/support-administration/"');
    expect(staffSso).toContain('href="https://hckimg.site/support-agent/"');
    expect(staffSso).toContain('href="https://hckimg.site/support-administration/"');
    expect(staffLogin).not.toContain('id="staffLoginForm"');
    expect(staffSso).not.toContain('id="ssoButton"');
    expect(staffBridge).toContain("isset($_GET['invite'])");
    expect(staffBridge).toContain("$target = 'activate';");
    expect(bootstrap).toContain("if (notice) notice.hidden = true;");
    expect(bootstrap).toContain('detail?.parentElement || notice');
    expect(bootstrap).toContain('label:"Continue with your main-site staff account"');
    expect(bootstrap).toContain('label:"Continue with your main-site administrator account"');
    expect(bootstrap).toContain('await exchangeFragmentAssertion()');
    expect(bootstrap).toContain('session.roles?.includes("customer")');
  });
});
