import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const redirects = readFileSync(new URL("../public/_redirects", import.meta.url), "utf8");
const bootstrap = readFileSync(new URL("../public/assets/session-bootstrap.js", import.meta.url), "utf8");
const customerHome = readFileSync(new URL("../public/index.html", import.meta.url), "utf8");
const staffLogin = readFileSync(new URL("../public/staff-login.html", import.meta.url), "utf8");
const staffSso = readFileSync(new URL("../public/staff-sso-login.html", import.meta.url), "utf8");
const customerAccount = readFileSync(new URL("../public/assets/customer/account.js", import.meta.url), "utf8");

describe("Worker clean portal URLs and main-site identity handoff", () => {
  it("redirects extensionless portal paths to their actual static HTML assets", () => {
    for (const [source, destination] of [
      ["/admin", "/admin.html"],
      ["/admin/settings", "/admin/settings.html"],
      ["/customer/account", "/customer/account.html"],
      ["/customer/notifications", "/customer/notifications.html"],
      ["/staff-login", "/staff-login.html"],
      ["/staff-sso-login", "/staff-sso-login.html"],
      ["/staff-password", "/staff-password.html"],
      ["/staff-activate", "/staff-activate.html"]
    ]) {
      expect(redirects).toContain(source + " " + destination + " 302");
      expect(redirects).toContain(source + "/ " + destination + " 302");
    }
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
    expect(bootstrap).toContain('detail?.parentElement || notice');
    expect(bootstrap).toContain('label:"Continue with your main-site staff account"');
    expect(bootstrap).toContain('label:"Continue with your main-site administrator account"');
    expect(bootstrap).toContain('await exchangeFragmentAssertion()');
    expect(bootstrap).toContain('session.roles?.includes("customer")');
  });
});
