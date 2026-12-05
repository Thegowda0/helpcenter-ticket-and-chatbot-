export type EntityKey =
  | "ai_conversations"
  | "ai_messages"
  | "ai_escalations"
  | "ai_escalation_messages"
  | "hck_tickets"
  | "hck_ticket_messages";

export type InvariantKey =
  | "orphan_messages"
  | "unmapped_legacy_rows"
  | "duplicate_legacy_mappings"
  | "missing_principal_mappings"
  | "sequence_conflicts"
  | "public_internal_note_leaks"
  | "missing_attachment_objects"
  | "attachment_checksum_mismatches";

export interface CanonicalField {
  column: string;
  type: "text" | "timestamp" | "integer" | "decimal" | "boolean" | "json" | "sha256";
}

export interface EntityDescriptor {
  source: { table: string; idColumn: string; entityType: string; fields: Record<string, CanonicalField> };
  target: { table: string; idColumn: string; entityType: string; fields: Record<string, CanonicalField> };
}

export interface MigrationExportProfile {
  format: string;
  snapshotWindowId: string;
  sourceSystem: string;
  entities: Record<EntityKey, EntityDescriptor>;
  invariants: Record<"source_mysql" | "target_d1", Record<InvariantKey, string>>;
}

export interface AttachmentInventoryRow {
  sourceId: string;
  byteSize: number;
  sha256: string;
  objectVerified?: true;
}

export interface MigrationManifest {
  format: string;
  system: "source_mysql" | "target_d1";
  readOnly: true;
  consistentSnapshot: true;
  snapshotWindowId: string;
  capturedAt: string;
  entities: Record<EntityKey, Array<{ sourceId: string; semanticSha256: string }>>;
  attachments: AttachmentInventoryRow[];
  invariants: Record<InvariantKey, number>;
  migrationIds?: string[];
}

export const PROFILE_FORMAT: string;
export const MANIFEST_FORMAT: string;
export const ENTITY_KEYS: readonly EntityKey[];
export const INVARIANT_KEYS: readonly InvariantKey[];

export function validateSelectQuery(sql: string, label: string): string;
export function validateProfile(profile: MigrationExportProfile): MigrationExportProfile;
export function normalizeField(value: unknown, type: string): unknown;

export function exportMysqlManifest(input: {
  profile: MigrationExportProfile;
  connection: { query(sql: string, params?: unknown[]): Promise<[unknown[], unknown]> };
  attachments: unknown;
  now?: () => Date;
}): Promise<MigrationManifest>;

export function exportD1Manifest(input: {
  profile: MigrationExportProfile;
  attachments: unknown;
  accountId: string;
  databaseId: string;
  apiToken: string;
  fetchImpl?: typeof fetch;
  now?: () => Date;
}): Promise<MigrationManifest>;

export function writeManifest(path: string, manifest: MigrationManifest): string;
export function runCli(args?: string[], env?: Record<string, string | undefined>): Promise<number>;
