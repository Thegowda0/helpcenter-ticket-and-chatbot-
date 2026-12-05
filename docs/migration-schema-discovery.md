# Read-only migration schema discovery

The schema discovery command creates a metadata-only inventory for the legacy MySQL database or the target Cloudflare D1 database. It does not read customer/message rows, export values, apply migrations, or mutate either database.

## Commands

Run from the repository root:

    node scripts/discover-migration-schema.mjs source --output ./migration-source-schema.json
    node scripts/discover-migration-schema.mjs target --output ./migration-target-schema.json

The source command requires \`MYSQL_URL\` to select the legacy database and a dedicated SELECT-only MySQL account. It additionally starts a REPEATABLE READ, UTC, READ ONLY consistent-snapshot transaction. It reads only \`INFORMATION_SCHEMA.TABLES\`, \`COLUMNS\`, \`STATISTICS\`, and \`KEY_COLUMN_USAGE\`.

The target command requires \`CLOUDFLARE_ACCOUNT_ID\`, \`CLOUDFLARE_D1_DATABASE_ID\`, and \`CLOUDFLARE_API_TOKEN\` with D1 Read permission. It inspects \`sqlite_master\` and the read-only D1 metadata PRAGMAs \`table_xinfo\`, \`index_list\`, \`foreign_key_list\`, and \`index_info\`. D1's compatible PRAGMA list and table/index inspection semantics are documented at https://developers.cloudflare.com/d1/sql-api/sql-statements/.

The D1 catalogue is read before and after inspection. Discovery fails rather than emitting a report if the catalogue changed during the run.

## Report contents

Each report records table/view names, column names and types, nullability, primary keys, indexes, foreign-key relationships, and a canonical schema SHA-256. D1 additionally records the names and definition hashes of indexes, views, and triggers. Defaults, table rows, message bodies, customer identities, credentials, and object keys are deliberately excluded. D1 internal \`sqlite_*\` and \`_cf_*\` objects are excluded.

Output files are written with owner-only permissions (0600). Store them in a restricted directory because table and column names can disclose application structure.

## Next migration step

Generate both reports and compare the six source entities in \`migration-export.profile.example.json\` against the actual schema. Use the discovered metadata to fill exact source/target table and column names; do not infer or invent a ticket-message table. The schema report does not automatically create a migration profile because semantic relationships, legacy keys, internal/public message visibility, and content-normalization rules still require explicit review.

After profile mapping, run the profile validator and migration manifest exporters. Schema discovery itself is read-only and safe to run before a freeze window.
