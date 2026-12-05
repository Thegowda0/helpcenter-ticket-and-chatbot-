import { HttpError } from "../http/errors";

export interface Migration {
  id: string;
  statements: readonly string[];
}

export interface MigrationResult {
  applied: string[];
  already_applied: string[];
}

const MIGRATION_TABLE = "hc_schema_migrations";
const MIGRATION_ID_PATTERN = /^[0-9]{4}_[a-z0-9_]+$/;

function validateMigrations(migrations: readonly Migration[]): void {
  const seen = new Set<string>();
  let previous = "";
  for (const migration of migrations) {
    if (!MIGRATION_ID_PATTERN.test(migration.id)) {
      throw new HttpError(500, "invalid_migration_id", "A migration has an invalid identifier.");
    }
    if (seen.has(migration.id) || migration.id <= previous) {
      throw new HttpError(500, "migration_order_invalid", "Migration identifiers must be unique and ordered.");
    }
    if (migration.statements.length === 0 || migration.statements.some((sql) => !sql.trim())) {
      throw new HttpError(500, "empty_migration", "A migration cannot be empty.");
    }
    seen.add(migration.id);
    previous = migration.id;
  }
}

/**
 * This runner is intentionally an operator-invoked primitive, not an HTTP route.
 * Run exactly one migration process per D1 database at a time. D1 batch keeps
 * each migration's statements and its ledger insert atomic.
 */
export async function applyMigrations(
  database: D1Database,
  migrations: readonly Migration[],
): Promise<MigrationResult> {
  validateMigrations(migrations);

  await database.prepare(`
    CREATE TABLE IF NOT EXISTS ${MIGRATION_TABLE} (
      id TEXT PRIMARY KEY NOT NULL,
      applied_at TEXT NOT NULL
    )
  `).run();

  const rows = await database.prepare(
    `SELECT id FROM ${MIGRATION_TABLE} ORDER BY id ASC`,
  ).all<{ id: string }>();
  if (!rows.success) {
    throw new HttpError(503, "migration_ledger_unavailable", "Could not read the migration ledger.");
  }

  const appliedSet = new Set(rows.results.map((row) => row.id));
  const result: MigrationResult = { applied: [], already_applied: [] };

  for (const migration of migrations) {
    if (appliedSet.has(migration.id)) {
      result.already_applied.push(migration.id);
      continue;
    }

    const statements = migration.statements.map((sql) => database.prepare(sql));
    statements.push(database.prepare(
      `INSERT INTO ${MIGRATION_TABLE} (id, applied_at) VALUES (?, ?)`,
    ).bind(migration.id, new Date().toISOString()));

    try {
      const batchResults = await database.batch(statements);
      if (batchResults.some((entry) => !entry.success)) {
        throw new Error("Migration batch failed");
      }
      result.applied.push(migration.id);
    } catch {
      throw new HttpError(
        503,
        "migration_failed",
        `Migration ${migration.id} failed; inspect the D1 migration ledger before retrying.`,
      );
    }
  }

  return result;
}
