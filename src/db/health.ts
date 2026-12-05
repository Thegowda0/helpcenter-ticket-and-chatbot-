export type DatabaseHealth = "ok" | "unavailable" | "not_configured";

export async function checkDatabase(database?: D1Database): Promise<DatabaseHealth> {
  if (!database) return "not_configured";
  try {
    const row = await database.prepare("SELECT 1 AS healthy").first<{ healthy: number }>();
    return row?.healthy === 1 ? "ok" : "unavailable";
  } catch {
    return "unavailable";
  }
}
