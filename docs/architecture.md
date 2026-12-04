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
- Identity linking accepts only a server-verified assertion; the mapping repository itself does not authenticate assertions.
- Roles are explicit, auditable assignments. A WordPress customer must never gain agent or administrator privileges from profile fields or client input.
- Session issuance, assertion signature verification, replay protection and revocation are separate authentication work and are not implemented by the mapping layer.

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
