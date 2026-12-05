# Architecture baseline

## System boundary

The new support application is an independent Cloudflare Workers application. WordPress is retained as the account and WooCommerce authority during transition; it is not the runtime host for support chat or ticket workflows.

## Services

- Worker: API and application boundary.
- D1: candidate relational system of record, subject to concurrency and capacity gates.
- R2: private attachment/object storage.
- Queues: background jobs, retries and cleanup.
- Ably: realtime transport only. Browser credentials are short-lived, server-issued, subscribe-only tokens scoped to the authenticated principal channel. The Ably API key is a Worker secret and is never exposed to browser clients.
- Web Push: separate notification channel.
- AI provider: adapter-based; provider choice must not leak into domain workflows.

Durable Objects and Vectorize are excluded.

## Identity and authorization boundary

- support_principals are internal support identities, not WordPress user rows.
- external_identities maps a verified WordPress user ID to exactly one internal principal.
- WordPress remains authoritative for account credentials and account lifecycle during transition.
- Browser clients never receive WordPress signing secrets.
- The bridge accepts a server-to-server HMAC-SHA-256 assertion over the base64url-encoded payload. The Worker secret is configured outside source control; the WordPress server holds the matching secret.
- Assertions bind issuer, audience, subject, issued-at, expiry and a cryptographically random nonce. Maximum lifetime is 90 seconds; clock skew tolerance is 15 seconds.
- A unique issuer/nonce record and the support-session insert are committed in one D1 batch. Replays fail closed.
- Session tokens are 256-bit random opaque values; only SHA-256 token hashes are persisted. Sessions are short-lived, revocable and require an active principal.
- Authorization roles are loaded from active principal_roles rows on the server. Assertion claims, browser fields and principal type do not grant agent/admin privileges.
- Principal type and support role are checked independently.
- These are authorization primitives only; protected business routes and browser cookie/CSRF transport are not enabled yet.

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

## Support domain schema (migration 0003)

The first additive support-domain migration introduces principals-linked conversations and tickets, public/internal messages, per-conversation and per-ticket sequence columns, assignment history, conversation participants, per-principal read cursors, idempotency keys, transactional outbox records, private attachment metadata, audit events, agent presence, and legacy source mappings.

The legacy mapping table preserves source system/entity IDs and import checksums. Initial migration must not delete source rows. AI and human transcripts are separate conversation types; a ticket can retain its originating AI conversation and a distinct human conversation. Internal notes and handoff summaries are message kinds with internal visibility.

The sequence counters are schema primitives only at this stage. The message-write repository must increment the relevant parent counter and insert the message and outbox event in one D1 batch. Auto-increment IDs and timestamps are not synchronization cursors. The migration is additive and does not provision or connect a live D1 database.


## Outbox-to-Ably delivery

A scheduled Worker dispatcher leases due support_outbox rows and publishes minimal event envelopes to each active conversation participant's private principal channel. It resolves the conversation and recipient set from D1; message visibility is checked against the persisted message row, and internal events exclude customer principals. Realtime payloads contain identifiers and committed sequence metadata only, never message bodies or internal-note content. Failed sends are retried with bounded exponential backoff and a maximum of twelve attempts before the event is marked dead. A 45-second lease permits recovery after worker interruption. D1 remains the source of truth; clients must fetch message pages after receiving an event, and polling remains the recovery path. The current dispatcher is scheduled once per minute as a safety-net delivery mechanism; this is not yet immediate post-commit publication or browser subscription/reconnect integration.
