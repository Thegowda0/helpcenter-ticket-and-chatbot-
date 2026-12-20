(() => {
  "use strict";
  const page = document.currentScript?.dataset?.page || "customer";
  const portalScripts = {
    customer: ["/assets/realtime.js", "/assets/notifications.js", "/assets/attachments.js", "/assets/app.js"],
    "create-ticket": ["/assets/attachments.js", "/assets/customer/create-ticket.js"],
    ticket: ["/assets/realtime.js", "/assets/notifications.js", "/assets/attachments.js", "/assets/customer/ticket.js"],
    account: ["/assets/customer/account.js"],
    notifications: ["/assets/customer/notifications.js"],
    agent: ["/assets/realtime.js", "/assets/notifications.js", "/assets/attachments.js", "/assets/agent.js"],
    "agent-email": [],
    "agent-team": [],
    admin: ["/assets/admin.js"], dashboard: ["/assets/dashboard.js"], settings: ["/assets/admin/settings.js"]
  };
  const customerPage = ["customer","ticket","account","notifications","create-ticket"].includes(page);
  const notice = document.getElementById(customerPage ? "authNotice" : "auth");
  function showNotice(title, message, includeBridge = true) {
    if (!notice) return;
    notice.hidden = false;
    const heading = notice.querySelector("strong"), detail = notice.querySelector("p");
    if (heading) heading.textContent = title;
    if (detail) detail.textContent = message;
    notice.querySelector(".hc-main-site-login, .customer-main-site-login")?.closest("p")?.remove();
    if (!includeBridge) return;
    const bridge = customerPage
      ? { href:"https://hckimg.site/help-center/", label:"Sign in with your main-site customer account" }
      : ["agent","agent-email","agent-team"].includes(page)
        ? { href:"https://hckimg.site/support-agent/", label:"Continue with your main-site staff account" }
        : { href:"https://hckimg.site/support-administration/", label:"Continue with your main-site administrator account" };
    const linkRow = document.createElement("p");
    linkRow.className = "hc-main-site-login";
    const link = document.createElement("a");
    link.href = bridge.href;
    link.textContent = bridge.label;
    link.rel = "noopener";
    linkRow.append(link);
    (detail?.parentElement || notice).append(linkRow);
  }
  function loadScript(src) {
    return new Promise((resolve, reject) => {
      const script = document.createElement("script");
      script.src = src; script.onload = resolve;
      script.onerror = () => reject(new Error("Could not load " + src));
      document.body.appendChild(script);
    });
  }
  async function currentSession() {
    const response = await fetch("/v1/session", { method:"GET", credentials:"same-origin", cache:"no-store", headers:{Accept:"application/json"}, referrerPolicy:"no-referrer" });
    const body = await response.json().catch(() => ({}));
    if (!response.ok || !body.data || typeof body.data.principalId !== "string") throw new Error(body.message || "Please sign in through your account to access HelpCenter.");
    return body.data;
  }
  async function exchangeFragmentAssertion() {
    const params = new URLSearchParams(location.hash.slice(1)), encoded = params.get("hc_assertion");
    if (!encoded) return;
    history.replaceState(null, "", location.pathname + location.search);
    let assertion;
    try { assertion = JSON.parse(encoded); } catch { throw new Error("The sign-in handoff is malformed. Please sign in again."); }
    if (!assertion || typeof assertion.payload !== "string" || typeof assertion.signature !== "string") throw new Error("The sign-in handoff is invalid. Please sign in again.");
    const response = await fetch(customerPage ? "/v1/session/exchange" : "/v1/session/staff-exchange", {
      method:"POST", credentials:"same-origin", cache:"no-store", referrerPolicy:"no-referrer",
      headers:{"Content-Type":"application/json",Accept:"application/json"}, body:JSON.stringify({assertion})
    });
    const body = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(body.message || "HelpCenter sign-in failed. Please sign in again.");
  }
  async function start() {
    // Existing sessions are validated silently. Only reveal the sign-in notice
    // if the server rejects the session or the identity handoff fails.
    if (notice) notice.hidden = true;
    if (!portalScripts[page]) { showNotice("Portal configuration error", "This HelpCenter page is not configured."); return; }
    try {
      await exchangeFragmentAssertion();
      const session = await currentSession();
      if (customerPage && !session.roles?.includes("customer")) { showNotice("Customer access required", "This account does not have an active HelpCenter customer role."); return; }
      if (["agent","agent-email","agent-team"].includes(page) && !session.roles?.some(role => ["agent","supervisor","admin"].includes(role))) { showNotice("Staff access required", "This account does not have an active HelpCenter staff role."); return; }
      if (["admin","dashboard","settings"].includes(page) && !session.roles?.some(role => ["supervisor","admin"].includes(role))) { showNotice("Administrator access required", "This account does not have supervisor or administrator permissions."); return; }
      window.__HC_BOOTSTRAP__ = session;
      if (["agent-email","agent-team"].includes(page)) {
        const header = document.getElementById("workspaceHeader");
        const workspace = document.getElementById("workspace");
        if (header) header.hidden = false;
        if (workspace) workspace.hidden = false;
      }
      if (["agent","agent-email","agent-team"].includes(page)) window.__HC_AGENT_BOOTSTRAP__ = session;
      if (page === "admin") window.__HC_ADMIN_BOOTSTRAP__ = session;
      if (page === "dashboard") window.__HC_DASHBOARD_BOOTSTRAP__ = session;
      if (page === "settings") window.__HC_SETTINGS_BOOTSTRAP__ = session;
      // Keep notification/realtime behavior available on every interactive
      // customer and staff workspace, including the standalone notifications page.
      // Attachments are loaded only on pages that render an upload control.
      const notificationPages = ["customer","ticket","create-ticket","notifications","agent","agent-team"];
      const attachmentPages = ["customer","ticket","create-ticket","agent"];
      const prerequisites = [];
      if (notificationPages.includes(page)) {
        prerequisites.push(loadScript("/assets/realtime.js"));
        prerequisites.push(loadScript("/assets/notifications.js"));
      }
      if (attachmentPages.includes(page)) prerequisites.push(loadScript("/assets/attachments.js"));
      await Promise.all(prerequisites);
      const app = page === "customer" ? "/assets/app.js" : page === "create-ticket" ? "/assets/customer/create-ticket.js" : page === "ticket" ? "/assets/customer/ticket.js" : page === "account" ? "/assets/customer/account.js" : page === "notifications" ? "/assets/customer/notifications.js" : page === "agent" ? "/assets/agent.js" : page === "agent-email" ? "/assets/agent-email.js" : page === "agent-team" ? "/assets/agent-team.js" : page === "dashboard" ? "/assets/dashboard.js" : page === "settings" ? "/assets/admin/settings.js" : "/assets/admin.js";
      if (app) await loadScript(app);
    } catch (error) {
      const message = error instanceof Error ? error.message : "Please sign in through your account.";
      if (page === "customer" && message.includes("Add a valid email address")) {
        showNotice("Add an email address to your WordPress profile", "Your WordPress account is signed in, but it does not have a usable email address. Add one in your WordPress profile and open HelpCenter again.", false);
        return;
      }
      showNotice("Sign-in required", message);
    }
  }
  start();
})();