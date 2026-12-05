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

    client.connection.on((change) => {
      if (closed) return;
      const state = change && change.current;
      settings.onStatus?.(state === "connected" ? "connected" :
        state === "failed" || state === "suspended" ? "polling" : "connecting");
    });

    client.connection.once("connected", () => {
      if (closed) return;
      const channel = client.channels.get("support:principal:" + principalId);
      channel.subscribe((message) => {
        if (closed || !message || !message.data) return;
        settings.onEvent?.(message.data);
      }, (error) => {
        if (!closed && error) settings.onStatus?.("polling");
      });
    });

    return {
      close() {
        if (closed) return;
        closed = true;
        client.close();
      }
    };
  }

  window.HCRealtime = { connect };
})();
