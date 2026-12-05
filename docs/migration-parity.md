# Read-only source-to-D1 migration parity

The parity checker is a cutover gate, not an importer. It reads two operator-generated JSON manifests and emits a machine-readable report. It never connects to MySQL or D1, mutates a database, copies objects, changes traffic routing, or deletes source rows.

## Run

```sh
node scripts/migration-parity.mjs ./source-manifest.json ./target-manifest.json
```

Exit codes: `0` means every check passed; `1` means a parity or integrity check failed; `2` means invalid input or invocation. The JSON report is written to stdout. The checked-in migration registry is read locally and compared with the target D1 migration ledger captured in the target manifest.

## Manifest contract

Each file must use format `helpcenter-migration-parity/v1` and include:

- `system`: `source_mysql` or `target_d1`.
- `readOnly: true` and `consistentSnapshot: true`.
- A matching `snapshotWindowId` and capture timestamps within 15 minutes.
- `entities` arrays for `ai_conversations`, `ai_messages`, `ai_escalations`, `ai_escalation_messages`, `hck_tickets` and `hck_ticket_messages`.
- Every entity row contains only the stable original `sourceId` and a `semanticSha256` digest of its canonical normalized projection. Do not include names, emails, message bodies, credentials, tokens or other customer data.
- `attachments` rows contain `sourceId`, `byteSize` and the raw file `sha256`. The target row must additionally include `objectVerified: true`, set only after the R2 object has been read back and verified.
- `invariants` with all required counters set to zero: `orphan_messages`, `unmapped_legacy_rows`, `duplicate_legacy_mappings`, `missing_principal_mappings`, `sequence_conflicts`, `public_internal_note_leaks`, `missing_attachment_objects` and `attachment_checksum_mismatches`.
- The target manifest also includes `migrationIds` in exact order as recorded by `hc_schema_migrations`.

The canonical semantic projection must normalize timestamps to UTC ISO-8601, normalize enum values according to `docs/schema-mapping.md`, represent null/empty values consistently, and hash message content instead of exporting it. Source and target exporters must use the same projection version. Attachment hashes are computed over original object bytes, not metadata.

## Required behavior

The checker compares every logical entity's source IDs and semantic hashes, attachment IDs/sizes/hashes, R2 verification flags, source and target integrity counters, snapshot window consistency, and exact D1 migration ledger parity. A single mismatch fails the report. It does not offer a force/ignore flag.

The exact deployed HCK ticket-message schema remains an explicit discovery prerequisite in `docs/schema-mapping.md`. Do not generate that entity's manifest until its deployed table and key relationships have been reconciled.

## Safety

Generate both manifests from read-only, transactionally consistent exports. Keep the source MySQL database authoritative. Do not run an importer, apply D1 migrations, enable a write path, or switch customer traffic based on this report alone. A passing report is one gate alongside workflow, load, concurrency, attachment and recovery tests.
