import { readFileSync } from "node:fs";
import { Script } from "node:vm";
import { describe, expect, it } from "vitest";
import { hashStaffPassword, validateStaffPassword, verifyStaffPassword } from "../src/auth/passwords";

const loginPage=readFileSync(new URL("../public/staff-login.html",import.meta.url),"utf8");
const ssoPage=readFileSync(new URL("../public/staff-sso-login.html",import.meta.url),"utf8");
const loginScript=readFileSync(new URL("../public/assets/staff-login.js",import.meta.url),"utf8");
const ssoScript=readFileSync(new URL("../public/assets/staff-sso-login.js",import.meta.url),"utf8");
const activationScript=readFileSync(new URL("../public/assets/staff-activate.js",import.meta.url),"utf8");\nconst passwordScript=readFileSync(new URL("../public/assets/staff-password.js",import.meta.url),"utf8");
const routes=readFileSync(new URL("../src/routes/support.ts",import.meta.url),"utf8");
const bootstrap=readFileSync(new URL("../public/assets/session-bootstrap.js",import.meta.url),"utf8");

describe("separate staff authentication experiences",()=>{
 it("provides distinct SSO and username/password pages",()=>{
  expect(loginPage).toContain('id="staffLoginForm"');
  expect(loginPage).toContain('autocomplete="username"');
  expect(ssoPage).toContain("SINGLE SIGN-ON");
  expect(ssoPage).toContain('id="ssoButton"');
  expect(loginPage).toContain("/staff-sso-login.html");
  expect(ssoPage).toContain("/staff-login.html");
 });
 it("uses server-side staff session issuance and role-based workspace routing",()=>{
  expect(loginScript).toContain("/v1/session/staff-password");
  expect(ssoScript).toContain("/v1/session/staff-exchange");
  expect(ssoScript).toContain("/v1/auth/staff-sso-config");
  expect(loginScript).toContain('["admin","supervisor"].includes(role)');
  expect(routes).toContain("authenticateStaffPassword");
  expect(routes).toContain("supportSessionSetCookie");\n  expect(routes).toContain("passwordUpdated: true");\n  expect(passwordScript).toContain("PUT");
 });
 it("activates invitations through the one-time password setup endpoint",()=>{
  expect(activationScript).toContain("/v1/invitations/accept-password");
  expect(bootstrap).toContain("/v1/session");
 });
 it("keeps browser authentication scripts syntactically valid",()=>{
  expect(()=>new Script(loginScript)).not.toThrow();
  expect(()=>new Script(ssoScript)).not.toThrow();
  expect(()=>new Script(activationScript)).not.toThrow();\n  expect(()=>new Script(passwordScript)).not.toThrow();
 });
});

describe("staff password hashing",()=>{
 it("stores a salted PBKDF2 hash and verifies only the matching password",async()=>{
  const password="CorrectHorseBattery9";
  const record=await hashStaffPassword(password);
  expect(record.salt).not.toBe(record.hash);
  expect(record.iterations).toBeGreaterThanOrEqual(300000);
  await expect(verifyStaffPassword(password,record.salt,record.hash,record.iterations)).resolves.toBe(true);
  await expect(verifyStaffPassword("IncorrectHorseBattery9",record.salt,record.hash,record.iterations)).resolves.toBe(false);
 });
 it("rejects weak passwords",()=>{
  expect(()=>validateStaffPassword("short")).toThrow();
  expect(()=>validateStaffPassword("alllowercaseletters123")).toThrow();
  expect(()=>validateStaffPassword("ALLUPPERCASELETTERS123")).toThrow();
 });
});
