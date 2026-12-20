import { readFileSync } from "node:fs";
import { Script } from "node:vm";
import { describe,expect,it } from "vitest";
const bootstrap=readFileSync(new URL("../public/assets/session-bootstrap.js",import.meta.url),"utf8");
const page=readFileSync(new URL("../public/customer/notifications.html",import.meta.url),"utf8");
const script=readFileSync(new URL("../public/assets/customer/notifications.js",import.meta.url),"utf8");
const portalApp=readFileSync(new URL("../public/assets/app.js",import.meta.url),"utf8");
const sharedNotifications=readFileSync(new URL("../public/assets/notifications.js",import.meta.url),"utf8");
describe("customer notification centre",()=>{
 it("uses the customer-only portal bootstrap",()=>{
  expect(bootstrap).toContain('notifications: ["/assets/customer/notifications.js"]');
  expect(bootstrap).toContain('["customer","ticket","account","notifications","create-ticket"].includes(page)');
  expect(bootstrap).toContain('page === "notifications" ? "/assets/customer/notifications.js"');
  expect(bootstrap).toContain('const notificationPages = ["customer","ticket","create-ticket","notifications","agent","agent-team"]');
  expect(bootstrap).toContain('prerequisites.push(loadScript("/assets/realtime.js"))');
  expect(bootstrap).toContain('prerequisites.push(loadScript("/assets/notifications.js"))');
  expect(page).toContain('data-page="notifications"');
  expect(page).toContain('data-notification-controls');
 });
 it("supports customer notification pagination and read actions using existing APIs",()=>{
  expect(script).toContain('"/v1/notifications?"');
  expect(script).toContain('"/v1/notifications/"+encodeURIComponent(button.dataset.read)+"/read"');
  expect(script).toContain('api("/v1/notifications",{method:"POST"');
  expect(script).toContain("nextCursor");
  expect(()=>new Script(script)).not.toThrow();
 });
 it("refreshes the customer notification centre over realtime and a visible-tab polling fallback",()=>{
  expect(script).toContain("window.HCRealtime?.connect");
  expect(script).toContain('new Set(["message.created","ticket.closed","ticket.reopened","ticket.archived","live_chat.accepted","live_chat.transferred","live_chat.ended","live_chat.expired"])');
  expect(script).toContain("window.HCNotifications?.notify(event)");
  expect(script).toContain('document.addEventListener("visibilitychange",fallbackRefresh)');
  expect(script).toContain("setPollInterval(12000)");
  expect(script).toContain("notificationRealtime?.close()");
  expect(()=>new Script(script)).not.toThrow();
 });
 it("opens the exact customer-owned live chat from notification history",()=>{
  expect(portalApp).toContain('let requestedLiveChatId=new URLSearchParams(location.search).get("liveChat")');
  expect(portalApp).toContain('api(requestedLiveChatId?"/v1/live-chats/"+encodeURIComponent(requestedLiveChatId):"/v1/live-chats/current")');
  expect(portalApp).toContain('requestedLiveChatId=created.liveChatId');
  expect(portalApp).toContain('history.replaceState(history.state,"",nextUrl.pathname+nextUrl.search+nextUrl.hash)');
  expect(()=>new Script(portalApp)).not.toThrow();
 });
 it("sends background push notifications back to the exact customer live chat",()=>{
  expect(sharedNotifications).toContain('data.live_chat_id==="string"?data.live_chat_id');
  expect(sharedNotifications).toContain('"/?liveChat="+encodeURIComponent(liveChatId)');
  expect(sharedNotifications).toContain('liveChatId?"New message in your live chat":"New reply from support"');
  expect(sharedNotifications).toContain("Your live chat was transferred");
  expect(sharedNotifications).toContain("Your live chat request expired");
  expect(()=>new Script(sharedNotifications)).not.toThrow();
 });
 it("uses the shared sign-out and browser-push controls without a duplicate logout handler",()=>{
  expect(page).toContain('data-notification-controls');
  expect(script).not.toContain('document.querySelector("[data-sign-out]")');
  expect(script).toContain('data-read');
 });
 it("renders notification content as escaped text and links to ticket detail",()=>{
  expect(script).toContain("esc(item.title)");
  expect(script).toContain("esc(item.body)");
  expect(script).toContain("/customer/ticket.html?id=");
  expect(script).toContain("/?liveChat=");
  expect(script).toContain("Open live chat");
  expect(page).toContain("live support conversations.");
 });
});
