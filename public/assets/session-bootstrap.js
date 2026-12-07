(() => {
  "use strict";
  const page = document.currentScript?.dataset?.page || "customer";
  const portalScripts = {
    customer: ["/assets/realtime.js", "/assets/notifications.js", "/assets/attachments.js", "/assets/app.js"],
    agent: ["/assets/realtime.js", "/assets/notifications.js", "/assets/attachments.js", "/assets/agent.js"],
    admin: ["/assets/admin.js"], dashboard: ["/assets/dashboard.js"]
  };
  const notice = document.getElementById(page === "customer" ? "authNotice" : "auth");

  function showNotice(title, message) {
    if (!notice) return;
    notice.hidden = false;
    const heading = notice.querySelector("strong");
    const detail = notice.querySelector("p");
    if (heading) heading.textContent = title;
    if (detail) detail.textContent = message;
  }

  function loadScript(src) {
    return new Promise((resolve, reject) => {
      const script = document.createElement("script");
      script.src = src;
      script.onload = resolve;
      script.onerror = () => reject(new Error("Could not load " + src));
      document.body.appendChild(script);
    });
  }

  async function currentSession() {
    const response = await fetch("/v1/session", {
      method: "GET", credentials: "same-origin", cache: "no-store",
      headers: { "Accept": "application/json" }, referrerPolicy: "no-referrer"
    });
    const body = await response.json().catch(() => ({}));
    if (!response.ok || !body.data || typeof body.data.principalId !== "string") {
      throw new Error(body.message || "Please sign in through your WordPress account to access HelpCenter.");
    }
    return body.data;
  }

  async function exchangeFragmentAssertion() {
    const params = new URLSearchParams(location.hash.slice(1));
    const encoded = params.get("hc_assertion");
    if (!encoded) return;
    // Remove the short-lived assertion from browser history before sending it to the Worker.
    history.replaceState(null, "", location.pathname + location.search);
    let assertion;
    try { assertion = JSON.parse(encoded); }
    catch { throw new Error("The WordPress sign-in handoff is malformed. Please sign in again."); }
    if (!assertion || typeof assertion.payload !== "string" || typeof assertion.signature !== "string") {
      throw new Error("The WordPress sign-in handoff is invalid. Please sign in again.");
    }
    const exchangePath = page === "customer" ? "/v1/session/exchange" : "/v1/session/staff-exchange";
    const response = await fetch(exchangePath, {
      method: "POST", credentials: "same-origin", cache: "no-store",
      referrerPolicy: "no-referrer",
      headers: { "Content-Type": "application/json", "Accept": "application/json" },
      body: JSON.stringify({ assertion })
    });
    const body = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(body.message || "HelpCenter sign-in failed. Please sign in again.");
  }

  async function start() {
    if (!portalScripts[page]) {
      showNotice("Portal configuration error", "This HelpCenter page is not configured.");
      return;
    }
    try {
      await exchangeFragmentAssertion();
      const session = await currentSession();
      if (page === "customer" && !session.roles?.includes("customer")) {
        showNotice("Customer access required", "This WordPress account does not have an active HelpCenter customer role.");
        return;
      }
      if (page === "agent" && !session.roles?.some(role => ["agent", "supervisor", "admin"].includes(role))) {
        showNotice("Staff access required", "This WordPress account does not have an active HelpCenter staff role.");
        return;
      }
      if ((page === "admin" || page === "dashboard") && !session.roles?.some(role => ["supervisor", "admin"].includes(role))) {
        showNotice("Administrator access required", "This account does not have supervisor or administrator permissions.");
        return;
      }
      window.__HC_BOOTSTRAP__ = session;
      if (page === "agent") window.__HC_AGENT_BOOTSTRAP__ = session;
      if (page === "admin") window.__HC_ADMIN_BOOTSTRAP__ = session;
      if (page === "dashboard") window.__HC_DASHBOARD_BOOTSTRAP__ = session;

      if (page !== "admin") {
        await loadScript("https://cdn.ably.com/lib/ably.min-2.js").catch(() => {});
        await loadScript("/assets/realtime.js");
        await loadScript("/assets/notifications.js");
        await loadScript("/assets/attachments.js");
      }
      const app = page === "customer" ? "/assets/app.js" : page === "agent" ? "/assets/agent.js" : page === "dashboard" ? "/assets/dashboard.js" : "/assets/admin.js";
      await loadScript(app);
    } catch (error) {
      showNotice("Sign-in required", error instanceof Error ? error.message : "Please sign in through your WordPress account.");
    }
  }

  start();
})();
