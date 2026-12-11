"use strict";

function safeLocalPath(value) {
  if (typeof value !== "string" || !value.startsWith("/") || value.startsWith("//")) return "/knowledge.html";
  try {
    const target = new URL(value, self.location.origin);
    if (target.origin !== self.location.origin) return "/knowledge.html";
    return target.pathname + target.search + target.hash;
  } catch {
    return "/knowledge.html";
  }
}

self.addEventListener("push", event => {
  let payload = {};
  try { payload = event.data ? event.data.json() : {}; } catch {}
  event.waitUntil((async () => {
    if (!self.Notification || self.Notification.permission !== "granted") return;
    const title = typeof payload.title === "string" ? payload.title : "HelpCenter support update";
    const options = {
      body: typeof payload.body === "string" ? payload.body : "You have a new message from support.",
      tag: typeof payload.tag === "string" ? payload.tag : "helpcenter-guest-support",
      renotify: false,
      data: { url: safeLocalPath(payload.url) },
    };
    try { await self.registration.showNotification(title, options); }
    catch (error) { console.warn("HelpCenter guest notification could not be displayed", error); }
  })());
});

self.addEventListener("notificationclick", event => {
  event.notification.close();
  const target = new URL(safeLocalPath(event.notification.data?.url), self.location.origin).href;
  event.waitUntil((async () => {
    const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    for (const client of windows) {
      let sameOrigin = false;
      try { sameOrigin = new URL(client.url).origin === self.location.origin; } catch {}
      if (sameOrigin) {
        await client.focus();
        if ("navigate" in client) await client.navigate(target);
        return;
      }
    }
    await self.clients.openWindow(target);
  })());
});
