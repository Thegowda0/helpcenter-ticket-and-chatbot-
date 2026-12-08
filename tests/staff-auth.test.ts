import { readFileSync } from "node:fs";
import { Script } from "node:vm";
import { describe, expect, it } from "vitest";

const loginPage=readFileSync(new URL("../public/staff-login.html",import.meta.url),"utf8");
const ssoPage=readFileSync(new URL("../public/staff-sso-login.html",import.meta.url),"utf8");
const activationPage=readFileSync(new URL("../public/staff-activate.html",import.meta.url),"utf8");
const activationScript=readFileSync(new URL("../public/assets/staff-activate.js",import.meta.url),"utf8");
const passwordPage=readFileSync(new URL("../public/staff-password.html",import.meta.url),"utf8");
const routes=readFileSync(new URL("../src/routes/support.ts",import.meta.url),"utf8");
const bridge=readFileSync(new URL("../wordpress-plugin/helpcenter-cloudflare-bridge.php",import.meta.url),"utf8");

describe("WordPress SSO-only staff authentication",()=>{
 it("offers only the main-site WordPress identity bridge for staff and administrators",()=>{
  expect(loginPage).toContain("WORDPRESS SINGLE SIGN-ON");
  expect(loginPage).toContain("https://hckimg.site/support-agent/");
  expect(loginPage).toContain("https://hckimg.site/support-administration/");
  expect(loginPage).not.toContain('id="staffLoginForm"');
  expect(loginPage).not.toContain('type="password"');
  expect(ssoPage).toContain("Separate company SSO has been retired");
  expect(ssoPage).not.toContain('id="ssoButton"');
  expect(passwordPage).toContain("HelpCenter no longer uses local staff passwords");
 });
 it("rejects legacy local password login and password rotation endpoints",()=>{
  expect(routes).toContain("sso_only_staff_authentication");
  expect(routes).not.toContain("authenticateStaffPassword");
  expect(routes).not.toContain("hashStaffPassword");
  expect(routes).toContain('url.pathname === "/v1/session/staff-password"');
  expect(routes).toContain('url.pathname === "/v1/session/staff-exchange"');
 });
 it("activates staff invitations only through a signed WordPress identity assertion",()=>{
  expect(activationPage).toContain("Continue with WordPress");
  expect(activationPage).not.toContain('type="password"');
  expect(activationScript).toContain("hc_assertion");
  expect(activationScript).toContain("/v1/invitations/accept");
  expect(activationScript).not.toContain("/v1/invitations/accept-password");
  expect(bridge).toContain("isset($_GET['invite'])");
  expect(bridge).toContain("$target = 'activate';");
  expect(routes).toContain("acceptStaffInvitation(env.DB");
 });
 it("keeps the staff activation browser script syntactically valid",()=>{
  expect(()=>new Script(activationScript)).not.toThrow();
 });
});
