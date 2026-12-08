import { readFileSync } from "node:fs";
import { Script } from "node:vm";
import { describe,expect,it } from "vitest";
const bootstrap=readFileSync(new URL("../public/assets/session-bootstrap.js",import.meta.url),"utf8");
const page=readFileSync(new URL("../public/customer/notifications.html",import.meta.url),"utf8");
const script=readFileSync(new URL("../public/assets/customer/notifications.js",import.meta.url),"utf8");
describe("customer notification centre",()=>{
 it("uses the customer-only portal bootstrap",()=>{
  expect(bootstrap).toContain('notifications: ["/assets/customer/notifications.js"]');
  expect(bootstrap).toContain('["customer","ticket","account","notifications","create-ticket"].includes(page)');
  expect(bootstrap).toContain('page === "notifications" ? "/assets/customer/notifications.js"');
  expect(page).toContain('data-page="notifications"');
 });
 it("supports customer notification pagination and read actions using existing APIs",()=>{
  expect(script).toContain('"/v1/notifications?"');
  expect(script).toContain('"/v1/notifications/"+encodeURIComponent(button.dataset.read)+"/read"');
  expect(script).toContain('api("/v1/notifications",{method:"POST"');
  expect(script).toContain("nextCursor");
  expect(()=>new Script(script)).not.toThrow();
 });
 it("renders notification content as escaped text and links to ticket detail",()=>{
  expect(script).toContain("esc(item.title)");
  expect(script).toContain("esc(item.body)");
  expect(script).toContain("/customer/ticket.html?id=");
 });
});
