import { describe, expect, it } from "vitest";
import { buildParityReport, loadExpectedMigrationIds } from "../scripts/migration-parity.mjs";

const expectedMigrations = loadExpectedMigrationIds();
const semantic = "a".repeat(64);
const objectHash = "b".repeat(64);
const entityKeys = [
  "ai_conversations", "ai_messages", "ai_escalations",
  "ai_escalation_messages", "hck_tickets", "hck_ticket_messages",
];
const invariantKeys = [
  "orphan_messages", "unmapped_legacy_rows", "duplicate_legacy_mappings",
  "missing_principal_mappings", "sequence_conflicts", "public_internal_note_leaks",
  "missing_attachment_objects", "attachment_checksum_mismatches",
];

function snapshot(system) {
  const value = {
    format: "helpcenter-migration-parity/v1",
    system,
    readOnly: true,
    consistentSnapshot: true,
    snapshotWindowId: "migration-window-2026-12-06",
    capturedAt: "2026-12-06T12:00:00.000Z",
    entities: Object.fromEntries(entityKeys.map((key) => [key, [
      { sourceId: key + "-001", semanticSha256: semantic },
      { sourceId: key + "-002", semanticSha256: "c".repeat(64) },
    ]])),
    attachments: [{ sourceId: "attachment-001", byteSize: 128, sha256: objectHash, ...(system === "target_d1" ? { objectVerified: true } : {}) }],
    invariants: Object.fromEntries(invariantKeys.map((key) => [key, 0])),
  };
  if (system === "target_d1") value.migrationIds = [...expectedMigrations];
  return value;
}

describe("read-only migration parity preflight", () => {
  it("passes when mapped IDs, semantic hashes, attachments and migration ledger match", () => {
    const report = buildParityReport(snapshot("source_mysql"), snapshot("target_d1"), expectedMigrations);
    expect(report.passed).toBe(true);
    expect(report.summary.failed).toBe(0);
    expect(report.checks).toEqual(expect.arrayContaining([
      expect.objectContaining({ name: "parity.attachments", passed: true }),
      expect.objectContaining({ name: "target.migrations_current", passed: true }),
    ]));
  });

  it("fails when target omits a source row or changes normalized semantic content", () => {
    const source = snapshot("source_mysql");
    const target = snapshot("target_d1");
    target.entities.ai_messages.pop();
    target.entities.hck_tickets[0].semanticSha256 = "d".repeat(64);
    const report = buildParityReport(source, target, expectedMigrations);
    expect(report.passed).toBe(false);
    expect(report.checks).toEqual(expect.arrayContaining([
      expect.objectContaining({ name: "parity.ai_messages", passed: false }),
      expect.objectContaining({ name: "parity.hck_tickets", passed: false }),
    ]));
  });

  it("fails when copied attachment bytes do not match or the R2 object is unverified", () => {
    const target = snapshot("target_d1");
    target.attachments[0].sha256 = "e".repeat(64);
    target.attachments[0].objectVerified = false;
    const report = buildParityReport(snapshot("source_mysql"), target, expectedMigrations);
    expect(report.passed).toBe(false);
    expect(report.checks).toContainEqual(expect.objectContaining({ name: "parity.attachments", passed: false }));
  });

  it("fails when any source or target integrity invariant is nonzero", () => {
    const source = snapshot("source_mysql");
    source.invariants.orphan_messages = 1;
    const target = snapshot("target_d1");
    target.invariants.public_internal_note_leaks = 1;
    const report = buildParityReport(source, target, expectedMigrations);
    expect(report.passed).toBe(false);
    expect(report.checks).toContainEqual(expect.objectContaining({ name: "source.invariant.orphan_messages", passed: false }));
    expect(report.checks).toContainEqual(expect.objectContaining({ name: "target.invariant.public_internal_note_leaks", passed: false }));
  });

  it("fails when snapshots are not from the same window or are too far apart", () => {
    const source = snapshot("source_mysql");
    const target = snapshot("target_d1");
    target.snapshotWindowId = "different-window-2026";
    target.capturedAt = "2026-12-06T13:00:00.000Z";
    const report = buildParityReport(source, target, expectedMigrations);
    expect(report.passed).toBe(false);
    expect(report.checks).toContainEqual(expect.objectContaining({ name: "snapshot.window", passed: false }));
    expect(report.checks).toContainEqual(expect.objectContaining({ name: "snapshot.time_skew", passed: false }));
  });

  it("fails when the D1 migration ledger is behind the checked-in registry", () => {
    const target = snapshot("target_d1");
    target.migrationIds.pop();
    const report = buildParityReport(snapshot("source_mysql"), target, expectedMigrations);
    expect(report.passed).toBe(false);
    expect(report.checks).toContainEqual(expect.objectContaining({ name: "target.migrations_current", passed: false }));
  });

  it("rejects duplicate source IDs and non-read-only manifests", () => {
    const source = snapshot("source_mysql");
    source.entities.ai_conversations.push({ ...source.entities.ai_conversations[0] });
    source.readOnly = false;
    const report = buildParityReport(source, snapshot("target_d1"), expectedMigrations);
    expect(report.passed).toBe(false);
    expect(report.checks).toContainEqual(expect.objectContaining({ name: "source.read_only", passed: false }));
    expect(report.checks).toContainEqual(expect.objectContaining({ name: "source.entity.ai_conversations", passed: false }));
  });

  it("loads migration IDs directly from the checked-in migration registry", () => {
    expect(expectedMigrations).toContain("0029_attachment_scan_events");
    expect(expectedMigrations[0]).toBe("0001_identity_core");
    expect([...expectedMigrations].sort()).toEqual(expectedMigrations);
  });
});
