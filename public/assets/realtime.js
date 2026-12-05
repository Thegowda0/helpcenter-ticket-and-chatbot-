(() => {
  "use strict";

  function connect(options) {
    const settings = options || {};
    const token = typeof settings.sessionToken === "string" ? settings.sessionToken : "";
    const principalId = typeof settings.principalId === "string" ? settings.principalId : "";
    if (!token || !principalId || !window.Ably || !window.Ably.Realtime) {
      settings.onStatus?.("polling");
      return null;
    }

    let closed = false;
    let channelSubscribed = false;
    const seenEventIds = new Set();
    const client = new window.Ably.Realtime({
      authCallback: async (_tokenParams, callback) => {
        try {
          const response = await fetch("/v1/realtime/token", {
            method: "POST",
            headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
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
