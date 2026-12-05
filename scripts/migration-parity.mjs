import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ENTITY_KEYS = [
  "ai_conversations",
  "ai_messages",
  "ai_escalations",
  "ai_escalation_messages",
  "hck_tickets",
  "hck_ticket_messages",
];
const INVARIANT_KEYS = [
  "orphan_messages",
  "unmapped_legacy_rows",
  "duplicate_legacy_mappings",
  "missing_principal_mappings",
  "sequence_conflicts",
  "public_internal_note_leaks",
  "missing_attachment_objects",
  "attachment_checksum_mismatches",
];
const HASH_PATTERN = /^[a-f0-9]{64}$/i;
const MIGRATION_PATTERN = /^[0-9]{4}_[a-z0-9_]+$/;
const FORMAT = "helpcenter-migration-parity/v1";

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function check(checks, name, passed, details) {
  checks.push({ name, passed: Boolean(passed), details });
}

function validateSnapshot(snapshot, system, label, checks) {
  const prefix = label + ".";
  if (!isRecord(snapshot)) {
    check(checks, prefix + "manifest", false, "Manifest must be a JSON object.");
    return;
  }
  check(checks, prefix + "format", snapshot.format === FORMAT, "Expected " + FORMAT + ".");
  check(checks, prefix + "system", snapshot.system === system, "Expected system " + system + ".");
  check(checks, prefix + "read_only", snapshot.readOnly === true, "Snapshot must be explicitly marked read-only.");
  check(checks, prefix + "consistent_snapshot", snapshot.consistentSnapshot === true, "Snapshot must come from a consistent database snapshot.");
  check(checks, prefix + "window_id", typeof snapshot.snapshotWindowId === "string" && snapshot.snapshotWindowId.trim().length >= 8, "A shared snapshotWindowId is required.");

  const capturedAt = typeof snapshot.capturedAt === "string" ? Date.parse(snapshot.capturedAt) : NaN;
  check(checks, prefix + "captured_at", Number.isFinite(capturedAt), "capturedAt must be a valid ISO-8601 timestamp.");

  const entities = isRecord(snapshot.entities) ? snapshot.entities : {};
  for (const key of ENTITY_KEYS) {
    const rows = entities[key];
    if (!Array.isArray(rows)) {
      check(checks, prefix + "entity." + key, false, "Entity must be an array, including when empty.");
      continue;
    }
    let valid = true;
    const seen = new Set();
    for (const row of rows) {
      if (!isRecord(row) || typeof row.sourceId !== "string" || !row.sourceId.trim() ||
          typeof row.semanticSha256 !== "string" || !HASH_PATTERN.test(row.semanticSha256)) {
        valid = false;
        continue;
      }
      if (seen.has(row.sourceId)) valid = false;
      seen.add(row.sourceId);
    }
    check(checks, prefix + "entity." + key, valid, "Rows require unique sourceId values and a 64-character semanticSha256.");
  }

  if (!Array.isArray(snapshot.attachments)) {
    check(checks, prefix + "attachments", false, "Attachments must be an array, including when empty.");
  } else {
    let valid = true;
    const seen = new Set();
    for (const row of snapshot.attachments) {
      if (!isRecord(row) || typeof row.sourceId !== "string" || !row.sourceId.trim() ||
          !Number.isSafeInteger(row.byteSize) || row.byteSize < 1 ||
          typeof row.sha256 !== "string" || !HASH_PATTERN.test(row.sha256)) {
        valid = false;
        continue;
      }
      if (seen.has(row.sourceId)) valid = false;
      seen.add(row.sourceId);
      if (system === "target_d1" && row.objectVerified !== true) valid = false;
    }
    check(checks, prefix + "attachments", valid, system === "target_d1"
      ? "Attachment rows require unique source IDs, positive byte sizes, SHA-256 and verified R2 objects."
      : "Attachment rows require unique source IDs, positive byte sizes and SHA-256.");
  }

  const invariants = isRecord(snapshot.invariants) ? snapshot.invariants : {};
  for (const key of INVARIANT_KEYS) {
    const value = invariants[key];
    check(checks, prefix + "invariant." + key, Number.isSafeInteger(value) && value === 0,
      "Invariant " + key + " must be present and equal zero.");
  }

  if (system === "target_d1") {
    const migrationIds = snapshot.migrationIds;
    const valid = Array.isArray(migrationIds) &&
      migrationIds.every((id) => typeof id === "string" && MIGRATION_PATTERN.test(id)) &&
      new Set(migrationIds).size === migrationIds.length &&
      migrationIds.every((id, index) => index === 0 || migrationIds[index - 1] < id);
    check(checks, prefix + "migration_ids", valid, "D1 migration IDs must be unique, valid and ordered.");
  }
}

function compareEntityRows(sourceRows, targetRows) {
  if (!Array.isArray(sourceRows) || !Array.isArray(targetRows)) return { passed: false, details: "Missing entity rows." };
  const source = new Map(sourceRows.filter(isRecord).map((row) => [row.sourceId, row.semanticSha256]));
  const target = new Map(targetRows.filter(isRecord).map((row) => [row.sourceId, row.semanticSha256]));
  if (source.size !== sourceRows.length || target.size !== targetRows.length) return { passed: false, details: "Invalid or duplicate source IDs." };
  if (source.size !== target.size) return { passed: false, details: "Source and target row counts differ." };
  let semanticMismatches = 0;
  let missing = 0;
  for (const [id, digest] of source) {
    if (!target.has(id)) missing++;
    else if (target.get(id) !== digest) semanticMismatches++;
  }
  let unexpected = 0;
  for (const id of target.keys()) if (!source.has(id)) unexpected++;
  const passed = missing === 0 && unexpected === 0 && semanticMismatches === 0;
  return {
    passed,
    details: passed ? "Row IDs and semantic digests match." :
      "Missing rows: " + missing + "; unexpected rows: " + unexpected + "; semantic mismatches: " + semanticMismatches + ".",
  };
}

function compareAttachments(sourceRows, targetRows) {
  if (!Array.isArray(sourceRows) || !Array.isArray(targetRows)) return { passed: false, details: "Missing attachment rows." };
  const source = new Map(sourceRows.filter(isRecord).map((row) => [row.sourceId, row]));
  const target = new Map(targetRows.filter(isRecord).map((row) => [row.sourceId, row]));
  if (source.size !== sourceRows.length || target.size !== targetRows.length) return { passed: false, details: "Invalid or duplicate attachment source IDs." };
  let missing = 0;
  let unexpected = 0;
  let mismatches = 0;
  for (const [id, row] of source) {
    const copy = target.get(id);
    if (!copy) {
      missing++;
      continue;
    }
    if (row.byteSize !== copy.byteSize || row.sha256 !== copy.sha256 || copy.objectVerified !== true) mismatches++;
  }
  for (const id of target.keys()) if (!source.has(id)) unexpected++;
  const passed = missing === 0 && unexpected === 0 && mismatches === 0;
  return {
    passed,
    details: passed ? "Attachment IDs, byte sizes and SHA-256 values match; all target objects are verified." :
      "Missing: " + missing + "; unexpected: " + unexpected + "; size/digest/object-verification mismatches: " + mismatches + ".",
  };
}

export function loadExpectedMigrationIds() {
  const registryPath = new URL("../src/db/registry.ts", import.meta.url);
  const source = readFileSync(registryPath, "utf8");
  const ids = [...source.matchAll(/\bid:\s*"([0-9]{4}_[a-z0-9_]+)"/g)].map((match) => match[1]);
  if (!ids.length || new Set(ids).size !== ids.length) {
    throw new Error("Could not safely read a unique ordered migration registry.");
  }
  return ids;
}

/**
 * Compare read-only source and target manifests. This function never accesses a
 * database and never performs writes. semanticSha256 is computed by each export
 * using the documented canonical projection of fields meaningful to support.
 */
export function buildParityReport(source, target, expectedMigrationIds = loadExpectedMigrationIds()) {
  const checks = [];
  validateSnapshot(source, "source_mysql", "source", checks);
  validateSnapshot(target, "target_d1", "target", checks);

  if (isRecord(source) && isRecord(target)) {
    check(checks, "snapshot.window", source.snapshotWindowId === target.snapshotWindowId,
      "Source and target must belong to the same frozen snapshot window.");
    const sourceAt = Date.parse(source.capturedAt ?? "");
    const targetAt = Date.parse(target.capturedAt ?? "");
    check(checks, "snapshot.time_skew", Number.isFinite(sourceAt) && Number.isFinite(targetAt) &&
      Math.abs(sourceAt - targetAt) <= 15 * 60 * 1000,
      "Source and target snapshots must be captured within 15 minutes.");

    const sourceEntities = isRecord(source.entities) ? source.entities : {};
    const targetEntities = isRecord(target.entities) ? target.entities : {};
    for (const key of ENTITY_KEYS) {
      const comparison = compareEntityRows(sourceEntities[key], targetEntities[key]);
      check(checks, "parity." + key, comparison.passed, comparison.details);
    }
    const attachmentComparison = compareAttachments(source.attachments, target.attachments);
    check(checks, "parity.attachments", attachmentComparison.passed, attachmentComparison.details);

    const actual = Array.isArray(target.migrationIds) ? target.migrationIds : [];
    const migrationsMatch = actual.length === expectedMigrationIds.length &&
      actual.every((id, index) => id === expectedMigrationIds[index]);
    check(checks, "target.migrations_current", migrationsMatch,
      "Target D1 migration ledger must exactly match the checked-in ordered migration registry.");
  } else {
    check(checks, "snapshot.comparison", false, "Both source and target manifests are required.");
  }

  const failed = checks.filter((item) => !item.passed);
  return {
    format: FORMAT,
    passed: failed.length === 0,
    summary: { checks: checks.length, passed: checks.length - failed.length, failed: failed.length },
    checks,
  };
}

function readJson(path) {
  return JSON.parse(readFileSync(resolve(path), "utf8"));
}

export function runCli(args = process.argv.slice(2)) {
  if (args.length === 1 && (args[0] === "--help" || args[0] === "-h")) {
    process.stdout.write("Usage: node scripts/migration-parity.mjs <source-manifest.json> <target-manifest.json>\n");
    return 0;
  }
  if (args.length !== 2) {
    process.stderr.write("Expected a source and target manifest. Use --help for usage.\n");
    return 2;
  }
  try {
    const source = readJson(args[0]);
    const target = readJson(args[1]);
    const report = buildParityReport(source, target);
    process.stdout.write(JSON.stringify(report, null, 2) + "\n");
    return report.passed ? 0 : 1;
  } catch (error) {
    process.stderr.write("Migration parity preflight failed: " + (error instanceof Error ? error.message : "invalid input") + "\n");
    return 2;
  }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  process.exitCode = runCli();
}
