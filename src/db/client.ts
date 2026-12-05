import { HttpError } from "../http/errors";

export type D1Value = string | number | null | ArrayBuffer;

export function requireDatabase(database?: D1Database): D1Database {
  if (!database) {
    throw new HttpError(503, "database_not_configured", "The database is not configured.");
  }
  return database;
}

export async function dbFirst<T>(
  database: D1Database,
  sql: string,
  values: D1Value[] = [],
): Promise<T | null> {
  try {
    return await database.prepare(sql).bind(...values).first<T>();
  } catch {
    throw new HttpError(503, "database_unavailable", "The database operation could not be completed.");
  }
}

export async function dbAll<T>(
  database: D1Database,
  sql: string,
  values: D1Value[] = [],
): Promise<T[]> {
  try {
    const result = await database.prepare(sql).bind(...values).all<T>();
    if (!result.success) throw new Error("D1 query reported failure");
    return result.results;
  } catch {
    throw new HttpError(503, "database_unavailable", "The database operation could not be completed.");
  }
}

export async function dbRun(
  database: D1Database,
  sql: string,
  values: D1Value[] = [],
): Promise<D1Result> {
  try {
    const result = await database.prepare(sql).bind(...values).run();
    if (!result.success) throw new Error("D1 statement reported failure");
    return result;
  } catch {
    throw new HttpError(503, "database_unavailable", "The database operation could not be completed.");
  }
}

/**
 * D1 batch executes its prepared statements sequentially as one atomic batch.
 * Do not replace this with independent run() calls for message + outbox writes.
 */
export async function dbBatch(
  database: D1Database,
  statements: D1PreparedStatement[],
): Promise<D1Result[]> {
  if (statements.length === 0) return [];
  try {
    const results = await database.batch(statements);
    if (results.some((result) => !result.success)) {
      throw new Error("D1 batch reported failure");
    }
    return results;
  } catch {
    throw new HttpError(503, "database_batch_failed", "The database batch could not be committed.");
  }
}

export function isRetryableDatabaseError(error: unknown): boolean {
  const message = error instanceof Error ? error.message.toLowerCase() : String(error).toLowerCase();
  return /busy|locked|temporar|overload|rate.?limit|capacity|unavailable/.test(message);
}
