import { describe, expect, it, vi } from "vitest";
import { checkDatabase } from "../src/db/health";
import { applyMigrations } from "../src/db/migrations";
import { dbBatch, isRetryableDatabaseError, requireDatabase } from "../src/db/client";

function fakeDatabase(overrides: Record<string, unknown> = {}): D1Database {
  const statement = {
    bind: vi.fn(() => statement),
    first: vi.fn(async () => ({ healthy: 1 })),
    all: vi.fn(async () => ({ success: true, results: [] })),
    run: vi.fn(async () => ({ success: true, results: [], meta: {} })),
  };
  const database = {
    prepare: vi.fn(() => statement),
    batch: vi.fn(async () => [{ success: true, results: [], meta: {} }]),
    ...overrides,
  };
  return database as unknown as D1Database;
}

describe("D1 database foundation", () => {
  it("reports missing D1 binding without failing worker liveness", async () => {
    await expect(checkDatabase(undefined)).resolves.toBe("not_configured");
  });

  it("performs a lightweight D1 health query", async () => {
    await expect(checkDatabase(fakeDatabase())).resolves.toBe("ok");
  });

  it("reports D1 query failures as unavailable", async () => {
    const db = fakeDatabase({
      prepare: vi.fn(() => ({ first: vi.fn(async () => { throw new Error("offline"); }) })),
    });
    await expect(checkDatabase(db)).resolves.toBe("unavailable");
  });

  it("requires a configured database for database operations", () => {
    expect(() => requireDatabase(undefined)).toThrowError("The database is not configured.");
  });

  it("executes a prepared statement batch through D1 batch", async () => {
    const db = fakeDatabase();
    await expect(dbBatch(db, [db.prepare("SELECT 1")])).resolves.toHaveLength(1);
    expect(db.batch).toHaveBeenCalledTimes(1);
  });

  it("classifies transient lock and capacity errors", () => {
    expect(isRetryableDatabaseError(new Error("database is busy"))).toBe(true);
    expect(isRetryableDatabaseError(new Error("invalid column"))).toBe(false);
  });

  it("creates migration ledger and applies migration with ledger insert in same batch", async () => {
    const db = fakeDatabase({
      prepare: vi.fn((sql: string) => {
        const statement = {
          bind: vi.fn(() => statement),
          first: vi.fn(async () => null),
          all: vi.fn(async () => ({ success: true, results: [] })),
          run: vi.fn(async () => ({ success: true, results: [], meta: {} })),
          sql,
        };
        return statement;
      }),
      batch: vi.fn(async (statements: unknown[]) =>
        statements.map(() => ({ success: true, results: [], meta: {} })),
      ),
    });

    const result = await applyMigrations(db, [{
      id: "0001_test_table",
      statements: ["CREATE TABLE example (id TEXT PRIMARY KEY)"],
    }]);

    expect(result.applied).toEqual(["0001_test_table"]);
    expect(db.batch).toHaveBeenCalledTimes(1);
  });

  it("rejects unordered or invalid migration identifiers", async () => {
    await expect(applyMigrations(fakeDatabase(), [
      { id: "0002_second", statements: ["SELECT 1"] },
      { id: "0001_first", statements: ["SELECT 1"] },
    ])).rejects.toMatchObject({ code: "migration_order_invalid" });
  });
});
