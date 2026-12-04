# Database migrations

No business schema is installed in this directory yet.

The earlier draft migrations were not copied into this clean repository because they need to be reconciled against the complete source DDL and live read-only schema. Do not apply draft SQL to any database.

Rules:
1. Use sequential, immutable migration filenames.
2. Test every migration against a fresh local SQLite/D1-compatible database.
3. Test upgrade from the previous migration version.
4. Keep production and staging databases separate.
5. Back up and validate before any production migration.
6. Never use destructive schema changes as an automatic deployment side effect.
