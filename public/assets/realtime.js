(() => {
  "use strict";

  let ablyLoadPromise = null;
  function ensureAblyLoaded() {
    if (window.Ably && window.Ably.Realtime) return Promise.resolve(true);
    if (ablyLoadPromise) return ablyLoadPromise;
    ablyLoadPromise = new Promise(resolve => {
      let settled = false;
      const finish = available => {
        if (settled) return;
        settled = true;
        resolve(Boolean(available && window.Ably && window.Ably.Realtime));
      };
      const script = document.createElement("script");
      script.src = "https://cdn.ably.com/lib/ably.min-2.js";
      script.async = true;
      script.onload = () => finish(true);
      script.onerror = () => finish(false);
      document.head.appendChild(script);
      setTimeout(() => finish(false), 1800);
    });
    return ablyLoadPromise;
  }

  function connect(options) {
    const settings = options || {};
    const principalId = typeof settings.principalId === "string" ? settings.principalId : "";
    if (!principalId) {
      settings.onStatus?.("polling");
      return null;
    }
    if (!window.Ably || !window.Ably.Realtime) {
      let cancelled = false;
      let activeConnection = null;
      settings.onStatus?.("connecting");
      ensureAblyLoaded().then(available => {
        if (cancelled) return;
        if (!available) {
          settings.onStatus?.("polling");
          return;
        }
        activeConnection = connect(settings);
      }).catch(() => settings.onStatus?.("polling"));
      return { close() { cancelled = true; activeConnection?.close(); } };
    }

    let closed = false;
    let channelSubscribed = false;
    const seenEventIds = new Set();
    const client = new window.Ably.Realtime({
      authCallback: async (_tokenParams, callback) => {
        try {
          const response = await fetch("/v1/realtime/token", {
            method: "POST",
            credentials: "same-origin",
            headers: { "Content-Type": "application/json" },
            cache: "no-store"
          });
          const body = await response.json().catch(() => ({}));
          const details = body && body.data;
          if (response.status === 401) { window.dispatchEvent(new Event("hc:session-expired")); throw new Error("Support session expired"); }
          if (!response.ok || !details || typeof details.token !== "string" ||
              details.clientId !== principalId ||
              details.channel !== "support:principal:" + principalId) {
            throw new Error("Realtime authorization was rejected");
          }
          callback(null, details.token);
        } catch (error) {
          callback(error instanceof Error ? error : new Error("Realtime authorization failed"));
        }
      },
      autoConnect: true,
      disconnectedRetryTimeout: 15000,
      suspendedRetryTimeout: 30000
    });

    function closeClient() {
      if (closed) return;
      closed = true;
      window.removeEventListener("hc:session-expired", expireSession);
      client.close();
    }
    function expireSession() {
      if (closed) return;
      closeClient();
      settings.onAuthExpired?.();
    }
    window.addEventListener("hc:session-expired", expireSession);

    function subscribeWhenConnected() {
      if (closed || channelSubscribed) return;
      const channel = client.channels.get("support:principal:" + principalId);
      channelSubscribed = true;
      channel.subscribe((message) => {
        if (closed || !message || !message.data) return;
        const eventId = typeof message.data.eventId === "string" ? message.data.eventId : "";
        if (eventId && seenEventIds.has(eventId)) return;
        if (eventId) {
          seenEventIds.add(eventId);
          if (seenEventIds.size > 500) {
            const oldest = seenEventIds.values().next().value;
            if (oldest) seenEventIds.delete(oldest);
          }
        }
        settings.onEvent?.(message.data);
      }, (error) => {
        if (!closed && error) {
          channelSubscribed = false;
          settings.onStatus?.("polling");
        }
      });
    }

    client.connection.on((change) => {
      if (closed) return;
      const state = change && change.current;
      settings.onStatus?.(state === "connected" ? "connected" :
        state === "failed" || state === "suspended" ? "polling" : "connecting");
      if (state === "connected") subscribeWhenConnected();
    });

    return {
      close: closeClient
    };
  }

  window.HCRealtime = { connect };
})();
