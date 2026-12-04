# Database migrations

The repository includes an operator-invoked D1 migration runner at src/db/migrations.ts and a checked-in registry at src/db/registry.ts.

Registered migrations create:
- 0001: support_principals, external_identities, principal_roles.
- 0002: wp_assertion_nonces and support_sessions.

No ticket, chat, message, attachment, AI, realtime, push or customer-order tables are created. Those schemas remain gated on reconciliation against the complete legacy MySQL DDL and live schema.

## Operating constraints

- The runner is not exposed through an HTTP endpoint and is not part of deployment automation.
- Run exactly one migration process per D1 database at a time. This initial runner does not implement a distributed migration lock.
- Migration IDs are ordered and immutable after release.
- Each migration's statements and ledger insert execute in one D1 batch.
- Test every migration against a fresh local D1-compatible database and an upgrade from the immediately previous schema.
- Keep staging and production databases separate.
- Back up and validate before any production migration.
- Never run destructive schema changes as an automatic deployment side effect.

## Authentication bridge gate

- Configure WP_ASSERTION_HMAC_SECRET as a Worker secret, not a checked-in variable.
- Use the exact same high-entropy key only on the WordPress server; never emit it to browser JavaScript or logs.
- Issuer and audience must be fixed deployment configuration, not client-controlled values.
- The WordPress server must generate a fresh unpredictable nonce for every assertion and use a lifetime no longer than 90 seconds.
- The session repository only issues sessions for an already-linked active principal. Identity provisioning and browser cookie transport are separate steps not yet enabled.

## Source reconciliation gate

The old WordPress/MySQL schema contains runtime-added columns and indexes. Draft SQL must not be promoted until table definitions, indexes, defaults, data types and live row invariants have been reconciled. MySQL remains authoritative until parity, concurrency and load gates pass.
