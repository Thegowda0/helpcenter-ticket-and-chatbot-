# Browser push notifications

The notification feature uses the existing D1 outbox as its event source, Ably for connected browser tabs, and the Web Push protocol for background/closed-tab delivery. Browser subscriptions are scoped to the authenticated support principal and can be registered on multiple devices.

## VAPID setup

Generate a P-256 VAPID key pair locally:

```sh
node scripts/generate-vapid-keys.mjs
```

Set `WEB_PUSH_VAPID_PUBLIC_KEY` to the printed public key as a Worker variable (or secret). Store `WEB_PUSH_VAPID_PRIVATE_KEY` using `wrangler secret put WEB_PUSH_VAPID_PRIVATE_KEY`. Set `WEB_PUSH_SUBJECT` to a real support contact such as `mailto:help@example.com`. All three values must be configured before delivery is enabled. Never commit the private key or paste it into browser code.

Apply migrations `0024_web_push_subscriptions` and `0025_web_push_delivery_leases` to the intended staging D1 database before testing subscriptions. Production migration and Worker deployment remain explicit operator actions.

## Browser behavior

Users enable push from the customer portal or agent workspace. The browser prompts for permission and registers `/sw.js`; each device subscription is saved against the signed-in principal. Sound alerts are played by the foreground page after a user gesture has unlocked audio. Background delivery is handled by the service worker. Browser permissions, OS focus modes, battery restrictions and provider delivery policies can still suppress visible alerts.

Use the Test notification control to verify local sound and desktop display. Test actual remote push only after VAPID configuration and migration have been applied to staging.
