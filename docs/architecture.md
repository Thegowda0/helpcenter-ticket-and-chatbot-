# Architecture baseline

## System boundary

The new support application is an independent Cloudflare Workers application. WordPress is retained as the account and WooCommerce authority during transition; it is not the runtime host for support chat or ticket workflows.

## Services

- Worker: API and application boundary.
- D1: candidate relational system of record, subject to concurrency and capacity gates.
- R2: private attachment/object storage.
- Queues: background jobs, retries and cleanup.
- Ably: realtime transport only.
- Web Push: separate notification channel.
- AI provider: adapter-based; provider choice must not leak into domain workflows.

Durable Objects and Vectorize are excluded.

## Identity boundary

- support_principals are internal support identities, not WordPress user rows.
- external_identities maps a verified WordPress user ID to exactly one internal principal.
- WordPress remains authoritative for account credentials and account lifecycle during transition.
- Browser clients never receive WordPress signing secrets.
- The bridge accepts a server-to-server HMAC-SHA-256 assertion over the base64url-encoded payload. The Worker secret is configured outside source control; the WordPress server holds the matching secret.
- Assertions bind issuer, audience, subject, issued-at, expiry and a cryptographically random nonce. Maximum lifetime is 90 seconds; clock skew tolerance is 15 seconds.
- A unique issuer/nonce record and the support-session insert are committed in one D1 batch. Replays fail closed.
- Session tokens are 256-bit random opaque values; only SHA-256 token hashes are persisted. Sessions are short-lived, revocable and require an active principal.
- Agent/supervisor/admin roles are never accepted from assertion claims. They are resolved from explicit server-side principal_roles assignments by authorization middleware.
- The assertion verifier and session repository are service primitives at this stage; no public authentication route is enabled yet. Cookie/CORS/CSRF and WordPress plugin transport contracts must be completed before exposing a browser flow.

## Reliability invariants

- A message and its outbox event commit atomically.
- A committed per-conversation/per-ticket sequence defines transcript order.
- Auto-increment IDs are not commit cursors.
- Retries are idempotent using stable server-issued IDs and client idempotency keys.
- Realtime delivery failure never loses a committed message.
- Polling remains a recovery path.
- Customer-visible messages, internal notes, system events and handoff summaries are distinct message classes.

## Migration invariants

- MySQL remains authoritative until parity and load tests pass.
- Preserve source IDs in explicit legacy mapping columns/tables.
- Do not delete source records during initial migration.
- Attachments are copied and checksum-verified before references are switched.
- Guest credentials are rotated/reissued rather than blindly trusted across systems.
