import { readFileSync } from "node:fs";
import { Script } from "node:vm";
import { describe, expect, it } from "vitest";

const notifications = readFileSync(new URL("../public/assets/notifications.js", import.meta.url), "utf8");
const agentPage = readFileSync(new URL("../public/agent.html", import.meta.url), "utf8");
const customerPage = readFileSync(new URL("../public/index.html", import.meta.url), "utf8");
const agentCss = readFileSync(new URL("../public/assets/agent-refinement.css", import.meta.url), "utf8");
const customerCss = readFileSync(new URL("../public/assets/customer-refinement.css", import.meta.url), "utf8");
const agentScript = readFileSync(new URL("../public/assets/agent.js", import.meta.url), "utf8");

describe("notification controls preserve the staff and customer inboxes", () => {
  it("mounts browser push controls into a dedicated child container instead of replacing the notification host", () => {
    expect(notifications).toContain('host.querySelector(":scope > [data-push-settings]")');
    expect(notifications).toContain('controls.dataset.pushSettings="true"');
    expect(notifications).toContain('controls.innerHTML=');
    expect(notifications).not.toContain("host.innerHTML=");
  });

  it("preserves the staff notification toggle, panel and list that agent.js wires up", () => {
    const hostStart = agentPage.indexOf('data-notification-controls');
    const hostEnd = agentPage.indexOf('</div><div class="agent-main-grid">', hostStart);
    expect(hostStart).toBeGreaterThanOrEqual(0);
    expect(hostEnd).toBeGreaterThan(hostStart);
    const host = agentPage.slice(hostStart, hostEnd);
    expect(host).toContain('data-open-notifications');
    expect(host).toContain('data-notification-panel');
    expect(host).toContain('data-notification-list');
    expect(agentScript).toContain('document.querySelector("[data-open-notifications]")');
    expect(agentScript).toContain('document.querySelector("[data-notification-panel]")');
  });

  it("keeps customer notification list controls outside the dynamically mounted push settings", () => {
    const hostStart = customerPage.indexOf('data-notification-controls');
    const toolbar = customerPage.indexOf('id="notificationHeading"', hostStart);
    const list = customerPage.indexOf('id="notificationList"', hostStart);
    expect(hostStart).toBeGreaterThanOrEqual(0);
    expect(toolbar).toBeGreaterThan(hostStart);
    expect(list).toBeGreaterThan(toolbar);
    expect(customerPage.slice(toolbar, list)).toContain('id="markNotificationsRead"');
  });

  it("styles the nested settings group at desktop and mobile sizes", () => {
    expect(agentCss).toContain('.notification-controls>[data-push-settings]');
    expect(agentCss).toContain('@media(max-width:620px)');
    expect(customerCss).toContain('.notification-controls>[data-push-settings]');
    expect(customerCss).toContain('@media(max-width:520px)');
  });

  it("reports the real browser permission and subscription state instead of assuming notifications are enabled", () => {
    expect(notifications).toContain("async function refreshPushStatus(status,controls)");
    expect(notifications).toContain('Notification.permission==="denied"');
    expect(notifications).toContain('const active=Boolean(subscription)&&!pushDisabled&&!sessionEndAnnounced');
    expect(notifications).toContain('setState("active","Browser notifications are active on this device.")');
    expect(notifications).toContain('setState("blocked","Notifications are blocked in browser settings.');
    expect(notifications).toContain('setState("disabled","Browser notifications are off for this account on this device.")');
    expect(notifications).toContain('setState("waiting","Permission is granted, but this device is not registered.');
    expect(notifications).toContain('refreshPushStatus(status,controls).catch(()=>{})');
  });

  it("rechecks push status when the tab regains focus or browser permission changes", () => {
    expect(notifications).toContain('window.addEventListener("focus",refresh)');
    expect(notifications).toContain('document.addEventListener("visibilitychange",()=>{if(!document.hidden)refresh();})');
    expect(notifications).toContain('permission.addEventListener("change",refresh)');
    expect(notifications).toContain('syncNotificationPermission(status).finally(()=>refreshPushStatus(status,controls).catch(()=>{}))');
  });

  it("keeps the browser notification client syntactically valid", () => {
    expect(() => new Script(notifications)).not.toThrow();
  });
});
