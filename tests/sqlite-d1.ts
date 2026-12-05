import { DatabaseSync } from "node:sqlite";

type BoundValue = string | number | null | ArrayBuffer | Uint8Array;

function sqliteValues(values: BoundValue[]): import("node:sqlite").SQLInputValue[] {
  return values.map((value) => value instanceof ArrayBuffer ? new Uint8Array(value) : value) as import("node:sqlite").SQLInputValue[];
}

class SQLitePrepared {
  constructor(
    private readonly database: DatabaseSync,
    private readonly sql: string,
    private readonly values: BoundValue[] = [],
  ) {}

  bind(...values: BoundValue[]) {
    return new SQLitePrepared(this.database, this.sql, values);
  }

  async run() {
    const result = this.database.prepare(this.sql).run(...sqliteValues(this.values));
    return {
      success: true,
      meta: {
        changes: Number(result.changes),
        last_row_id: Number(result.lastInsertRowid),
        duration: 0,
        rows_read: 0,
        rows_written: Number(result.changes),
      },
    };
  }

  async all<T>() {
    const results = this.database.prepare(this.sql).all(...sqliteValues(this.values)) as T[];
    return {
      success: true,
      results,
      meta: { duration: 0, rows_read: results.length, rows_written: 0 },
    };
  }

  async first<T>(columnName?: string): Promise<T | null> {
    const row = this.database.prepare(this.sql).get(...sqliteValues(this.values)) as Record<string, unknown> | undefined;
    if (!row) return null;
    return (columnName ? row[columnName] : row) as T;
  }

  executeBatchStatement() {
    const result = this.database.prepare(this.sql).run(...sqliteValues(this.values));
    return {
      success: true,
      meta: {
        changes: Number(result.changes),
        last_row_id: Number(result.lastInsertRowid),
        duration: 0,
        rows_read: 0,
        rows_written: Number(result.changes),
      },
    };
  }
}

/**
 * Minimal SQLite-backed D1 adapter for integration tests. It intentionally
 * models D1 batch as one sequential transaction, including SQLite changes().
 */
export class SQLiteD1 {
  private readonly database = new DatabaseSync(":memory:");

  prepare(sql: string) {
    return new SQLitePrepared(this.database, sql);
  }

  async batch(statements: unknown[]) {
    this.database.exec("BEGIN IMMEDIATE");
    try {
      const results = statements.map((statement) => {
        if (!(statement instanceof SQLitePrepared)) {
          throw new Error("SQLiteD1 batch received an unsupported statement");
        }
        return statement.executeBatchStatement();
      });
      this.database.exec("COMMIT");
      return results;
    } catch (error) {
      this.database.exec("ROLLBACK");
      throw error;
    }
  }

  close() {
    this.database.close();
  }
}
