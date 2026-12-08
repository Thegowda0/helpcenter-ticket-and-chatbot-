import { readFileSync } from "node:fs";
import { Script } from "node:vm";
import { describe, expect, it } from "vitest";
const route=readFileSync(new URL("../src/routes/support.ts",import.meta.url),"utf8");
const bootstrap=readFileSync(new URL("../public/assets/session-bootstrap.js",import.meta.url),"utf8");
const page=readFileSync(new URL("../public/customer/account.html",import.meta.url),"utf8");
const script=readFileSync(new URL("../public/assets/customer/account.js",import.meta.url),"utf8");
describe("customer account profile",()=>{
 it("protects the profile endpoint and scopes the query to the authenticated customer",()=>{
  expect(route).toContain('url.pathname === "/v1/customer/profile"');
  expect(route).toContain('requireAnyRole(context as never, ["customer"])');
  expect(route).toContain("WHERE principal_id=? AND principal_type='customer'");
 });
 it("registers an account page using customer identity exchange and role validation",()=>{
  expect(bootstrap).toContain('account: ["/assets/customer/account.js"]');
  expect(bootstrap).toContain('["customer","ticket","account","notifications","create-ticket"].includes(page)');
  expect(bootstrap).toContain('page === "account" ? "/assets/customer/account.js"');
  expect(page).toContain('data-page="account"');
 });
 it("renders account details from the private profile API without editing identity data",()=>{
  expect(script).toContain('"/v1/customer/profile"');
  expect(script).toContain("displayName");
  expect(script).toContain("email");
  expect(script).not.toContain("method:\"PUT\"");
  expect(()=>new Script(script)).not.toThrow();
 });
});
