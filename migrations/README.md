# Database migrations

The repository includes an operator-invoked D1 migration runner at src/db/migrations.ts and a checked-in registry at src/db/registry.ts.

The first registered migration creates only the internal identity foundation:
- support_principals
- external_identities
- principal_roles

It does not create ticket, chat, message, attachment, AI, realtime, push or customer-order tables. Those schemas remain gated on reconciliation against the complete legacy MySQL DDL and live schema.

## Operating constraints

- The runner is not exposed through an HTTP endpoint and is not part of deployment automation.
- Run exactly one migration process per D1 database at a time. This initial runner does not implement a distributed migration lock.
- Migration IDs are ordered and immutable after release.
- Each migration's statements and ledger insert execute in one D1 batch.
- Test every migration against a fresh local D1-compatible database and an upgrade from the immediately previous schema.
- Keep staging and production databases separate.
- Back up and validate before any production migration.
- Never run destructive schema changes as an automatic deployment side effect.

## Source reconciliation gate

The old WordPress/MySQL schema contains runtime-added columns and indexes. Draft SQL must not be promoted until table definitions, indexes, defaults, data types and live row invariants have been reconciled. MySQL remains authoritative until parity, concurrency and load gates pass.
