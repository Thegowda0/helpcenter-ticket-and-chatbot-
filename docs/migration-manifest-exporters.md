# Migration manifest exporters

The exporter writes the source or target input consumed by the migration parity checker. Both exporters hash canonical semantic projections in memory and write only stable legacy IDs and SHA-256 digests. Raw message bodies, names, emails, session keys, credentials and object keys are never written to a manifest.

## Run

    node scripts/export-migration-manifest.mjs source --profile ./migration-export.profile.json --attachments ./source-attachments.json --output ./source-manifest.json
    node scripts/export-migration-manifest.mjs target --profile ./migration-export.profile.json --attachments ./target-r2-verified-attachments.json --output ./target-manifest.json
    node scripts/migration-parity.mjs ./source-manifest.json ./target-manifest.json

Source export requires MYSQL_URL and mysql2. Use a dedicated SELECT-only MySQL account. The exporter additionally sets REPEATABLE READ and UTC, then starts a READ ONLY transaction with a consistent snapshot. It rejects source tables that are not InnoDB. MySQL documents READ ONLY as a transaction access mode and WITH CONSISTENT SNAPSHOT as an InnoDB consistent-read mechanism that depends on REPEATABLE READ. See https://dev.mysql.com/doc/refman/8.4/en/commit.html.

Target export requires CLOUDFLARE_ACCOUNT_ID, CLOUDFLARE_D1_DATABASE_ID and CLOUDFLARE_API_TOKEN with D1 Read permission. All target entity and invariant SELECT statements plus the D1 migration ledger query are submitted in one D1 API batch. Cloudflare documents the query API and its D1 batch transaction semantics. See https://developers.cloudflare.com/api/resources/d1/subresources/database/methods/query/ and https://developers.cloudflare.com/d1/worker-api/d1-database/.

## Profile requirements

Run the read-only schema inventory first: `node scripts/discover-migration-schema.mjs source --output ./migration-source-schema.json` and `node scripts/discover-migration-schema.mjs target --output ./migration-target-schema.json`. See [migration schema discovery](./migration-schema-discovery.md). Then start with migration-export.profile.example.json and replace every placeholder only after inspecting the deployed MySQL and D1 schemas. The six source entity descriptors are mandatory. Each canonical field maps to a verified source and target column and a normalizer type: text, timestamp, integer, decimal, boolean, json or sha256. Each target descriptor also specifies the exact target_entity_type value used by support_legacy_mappings.

The profile contains a shared snapshotWindowId, a sourceSystem mapping key, and eight SELECT-only integrity count queries per database. Each query must return exactly one row with a numeric value alias. Never leave the sample zero-query in place; zero counters must be demonstrated by actual integrity SQL.

The exact deployed HCK ticket-message table and key relationships remain unresolved. The exporter intentionally refuses placeholder table/column values. Reconcile that deployed table before completing the hck_ticket_messages descriptor and associated integrity SQL.

## Attachment inventories

The source attachment inventory contains only sourceId, byteSize and sha256 for every legacy attachment. Hash the original bytes, not metadata. The target inventory contains the same fields plus objectVerified: true; set that flag only after each copied R2 object has been read back and its byte size and SHA-256 verified. The exporter refuses an unverified target object. Inventory records contain no paths or object keys.

## Snapshot discipline

Use the same freeze window for both exports. Run both within 15 minutes, with writes paused or a verified migration watermark held constant. Source tables must be InnoDB. Target D1 SELECTs run as a single API batch. The exporter never writes either database, applies migrations, copies R2 objects or changes traffic routing.

Manifest files are written with owner-only permissions (0600). Store them in a restricted local directory. Although they contain no message bodies or direct identity attributes, treat opaque identifiers and hashes as sensitive operational artifacts.
