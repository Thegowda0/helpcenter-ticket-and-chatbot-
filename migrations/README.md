# Database migrations

The repository includes an operator-invoked D1 migration runner at `src/db/migrations.ts`. It creates a minimal `hc_schema_migrations` ledger and applies each migration's SQL statements plus its ledger insert through one D1 batch.

## Important operating constraints

- No HelpCenter/HCK business schema is installed yet.
- The runner is not exposed through an HTTP endpoint and is not part of deployment automation.
- Run exactly one migration process per D1 database at a time. D1 does not provide a general application-level migration mutex in this scaffold.
- Each migration is immutable after release and uses an ordered ID such as `0001_create_core_tables`.
- Keep statements D1-compatible. D1 batch is the atomic boundary; do not split a logically atomic migration into separate `run()` calls.
- Test every migration against a fresh local D1-compatible database and an upgrade from the immediately previous schema.
- Keep staging and production databases separate.
- Back up and validate before any production migration.
- Never use destructive schema changes as an automatic deployment side effect.

## Source reconciliation gate

The old WordPress/MySQL schema contains runtime-added columns and indexes. Draft SQL must not be promoted until the complete table definitions, indexes, defaults, data types, and live row invariants have been reconciled. MySQL remains authoritative until parity, concurrency, and load gates pass.
