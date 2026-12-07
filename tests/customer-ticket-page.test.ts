import { readFileSync } from "node:fs";
import { Script } from "node:vm";
import { describe, expect, it } from "vitest";

const bootstrap = readFileSync(new URL("../public/assets/session-bootstrap.js", import.meta.url), "utf8");
const page = readFileSync(new URL("../public/customer/ticket.html", import.meta.url), "utf8");
const script = readFileSync(new URL("../public/assets/customer/ticket.js", import.meta.url), "utf8");
const styles = readFileSync(new URL("../public/assets/customer/ticket.css", import.meta.url), "utf8");

describe("customer ticket detail page", () => {
  it("uses the customer session exchange and customer role gate", () => {
    expect(bootstrap).toContain('ticket: ["/assets/realtime.js", "/assets/notifications.js", "/assets/attachments.js", "/assets/customer/ticket.js"]');
    expect(bootstrap).toContain('page === "ticket"');
    expect(bootstrap).toContain('customerPage ? "/v1/session/exchange" : "/v1/session/staff-exchange"');
    expect(bootstrap).toContain('customerPage && !session.roles?.includes("customer")');
  });

  it("provides a standalone ticket conversation and request details view", () => {
    expect(page).toContain('data-page="ticket"');
    expect(page).toContain('id="messages"');
    expect(page).toContain('id="replyForm"');
    expect(page).toContain('id="ticketMeta"');
    expect(styles).toContain(".ticket-layout");
  });

  it("loads only the requested customer-owned ticket and its public conversation API", () => {
    expect(script).toContain('"/v1/tickets/"+encodeURIComponent(id)');
    expect(script).toContain('"/v1/conversations/"+encodeURIComponent(conversationId)+"/messages?after=0&limit=100"');
    expect(script).toContain('messageKind:"message"');
    expect(script).not.toContain("internal_note");
  });

  it("contains syntactically valid browser JavaScript", () => {
    expect(() => new Script(script)).not.toThrow();
  });
});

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
  expect(bootstrap).toContain('["customer","ticket","account"].includes(page)');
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
