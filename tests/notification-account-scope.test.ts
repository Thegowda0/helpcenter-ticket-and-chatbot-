import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";

const source = readFileSync(new URL("../public/assets/notifications.js", import.meta.url), "utf8");

function boot(principalId: string, storageBlocked = false) {
  const channels: string[] = [];
  class FakeBroadcastChannel {
    constructor(readonly name: string) { channels.push(name); }
    addEventListener() {}
    postMessage() {}
  }
  const window: Record<string, unknown> = {
    __HC_BOOTSTRAP__: { principalId, principalType: principalId.startsWith("agent") ? "agent" : "customer" },
    addEventListener() {},
    dispatchEvent() {},
  };
  Object.defineProperty(window, "localStorage", {
    configurable: true,
    get() {
      if (storageBlocked) throw new Error("Storage is disabled by browser policy");
      return {
        getItem: () => null,
        setItem: () => {},
        removeItem: () => {},
      };
    },
  });
  const document = { readyState: "loading", addEventListener() {}, querySelector() { return null; } };
  const navigator = { serviceWorker: { addEventListener() {} } };
  runInNewContext(source, {
    window, document, navigator, crypto: { randomUUID: () => "tab-id" },
    BroadcastChannel: FakeBroadcastChannel, Event, Date, Math, console,
  });
  return { channels, api: window.HCNotifications };
}

describe("account-scoped browser notification state", () => {
  it("uses separate BroadcastChannels for customer and staff principals", () => {
    const customer = boot("customer-101");
    const agent = boot("agent-202");
    expect(customer.channels).toHaveLength(1);
    expect(agent.channels).toHaveLength(1);
    expect(customer.channels[0]).not.toBe(agent.channels[0]);
    expect(customer.channels[0]).toContain("customer-101");
    expect(agent.channels[0]).toContain("agent-202");
  });

  it("scopes seen-event and sound preference keys to the signed-in principal", () => {
    expect(source).toContain('const seenKey="hc_support_notification_seen_v2:"+notificationScope');
    expect(source).toContain('const soundPreferenceKey="hc_notification_sound_v2:"+notificationScope');
    expect(source).toContain('new BroadcastChannel("hc-support-notifications:"+notificationScope)');
  });

  it("does not share or suppress events across customer and staff browser tabs", () => {
    expect(source).toContain('const candidates=candidateSets.get(id)||new Map()');
    expect(source).toContain('channel.postMessage({type:"candidate",id,tabId,focused:!document.hidden&&document.hasFocus()})');
    expect(source).toContain('channel.postMessage({type:"done",id})');
    expect(source).not.toContain('new BroadcastChannel("hc-support-notifications")');
  });

  it("continues to initialize when browser storage access throws", () => {
    expect(() => boot("customer-storage-blocked", true)).not.toThrow();
    expect(source).toContain("function storageGet(key)");
    expect(source).toContain("function storageSet(key,value)");
    expect(source).toContain("function storageRemove(key)");
    expect(source).not.toContain("localStorage.getItem(");
    expect(source).not.toContain("localStorage.setItem(");
    expect(source).not.toContain("localStorage.removeItem(");
  });

  it("keeps the public notification client API available after isolation changes", () => {
    const customer = boot("customer-api");
    expect(customer.api).toBeTruthy();
    expect(typeof (customer.api as { notify?: unknown }).notify).toBe("function");
    expect(typeof (customer.api as { enablePush?: unknown }).enablePush).toBe("function");
  });
});
