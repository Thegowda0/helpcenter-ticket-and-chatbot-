import fs from "node:fs";
import path from "node:path";
import ts from "typescript";
import { fileURLToPath } from "node:url";

function loadMigrations() {
  const file = path.resolve("src/db/registry.ts");
  const source = fs.readFileSync(file, "utf8");
  const compiled = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      removeComments: true,
    },
  }).outputText;
  const exports = {};
  new Function("exports", compiled)(exports);
  if (!Array.isArray(exports.migrations) || exports.migrations.length < 1) {
    throw new Error("The HelpCenter D1 migration registry could not be loaded.");
  }
  return exports.migrations;
}

export function expectedSchemaObjects(migrations) {
  const expected = new Set(["table:hc_schema_migrations"]);
  const patterns = [
    { type: "table", regex: /^\s*CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?["\[]?([A-Za-z_][A-Za-z0-9_]*)/i },
    { type: "index", regex: /^\s*CREATE\s+(?:UNIQUE\s+)?INDEX\s+(?:IF\s+NOT\s+EXISTS\s+)?["\[]?([A-Za-z_][A-Za-z0-9_]*)/i },
    { type: "trigger", regex: /^\s*CREATE\s+TRIGGER\s+(?:IF\s+NOT\s+EXISTS\s+)?["\[]?([A-Za-z_][A-Za-z0-9_]*)/i },
  ];
  for (const migration of migrations) {
    for (const statement of migration.statements || []) {
      for (const pattern of patterns) {
        const match = statement.match(pattern.regex);
        if (match) expected.add(pattern.type + ":" + match[1]);
      }
    }
  }
  return [...expected].sort();
}

async function verifySchemaIntegrity(token, accountId, databaseId, migrations) {
  const expected = expectedSchemaObjects(migrations);
  const result = await requestD1(token, accountId, databaseId, {
    sql: "SELECT type, name FROM sqlite_master WHERE type IN ('table','index','trigger') AND name NOT LIKE 'sqlite_%'",
  });
  const rows = result?.[0]?.results;
  if (!Array.isArray(rows)) throw new Error("Could not inspect the D1 schema objects after migration.");
  const actual = new Set(rows.map((row) => String(row.type) + ":" + String(row.name)));
  const missing = expected.filter((name) => !actual.has(name));
  if (missing.length) {
    throw new Error(
      "D1 schema drift detected. Objects were deleted or altered manually after their migration was recorded: " +
      missing.slice(0, 20).join(", ") +
      (missing.length > 20 ? " and " + (missing.length - 20) + " more" : "") +
      ". The installer will not drop or recreate the whole database because that could destroy remaining records. Restore the missing objects from a D1 backup, or intentionally create a fresh HelpCenter installation with a new resource set."
    );
  }
}

async function requestD1(token, accountId, databaseId, body) {
  const url = `https://api.cloudflare.com/client/v4/accounts/${accountId}/d1/database/${databaseId}/query`;
  const response = await fetch(url, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
      Accept: "application/json",
    },
    body: JSON.stringify(body),
  });
  const envelope = await response.json().catch(() => ({}));
  if (!response.ok || envelope.success !== true) {
    const details = Array.isArray(envelope.errors)
      ? envelope.errors.map((item) => item.message).filter(Boolean).join("; ")
      : "";
    throw new Error(`D1 migration query failed (HTTP ${response.status})${details ? ": " + details : ""}`);
  }
  return envelope.result;
}

export async function applySelfHostedMigrations() {
  const token = process.env.CLOUDFLARE_API_TOKEN;
  const accountId = process.env.CLOUDFLARE_ACCOUNT_ID;
  const output = JSON.parse(fs.readFileSync(".hc-self-hosted-setup.json", "utf8"));
  const databaseId = output?.d1?.id;
  if (!token || !accountId || !databaseId) throw new Error("Cloudflare D1 setup values are incomplete.");

  const migrations = loadMigrations();
  let previous = "";
  const ids = new Set();
  for (const migration of migrations) {
    if (!/^[0-9]{4}_[a-z0-9_]+$/.test(migration.id) || ids.has(migration.id) || migration.id <= previous ||
        !Array.isArray(migration.statements) || !migration.statements.length ||
        migration.statements.some((sql) => typeof sql !== "string" || !sql.trim())) {
      throw new Error("The D1 migration registry contains an invalid or unordered migration.");
    }
    ids.add(migration.id);
    previous = migration.id;
  }

  await requestD1(token, accountId, databaseId, {
    sql: "CREATE TABLE IF NOT EXISTS hc_schema_migrations (id TEXT PRIMARY KEY NOT NULL, applied_at TEXT NOT NULL)",
  });
  const ledgerResult = await requestD1(token, accountId, databaseId, {
    sql: "SELECT id FROM hc_schema_migrations ORDER BY id ASC",
  });
  const ledgerRows = ledgerResult?.[0]?.results;
  if (!Array.isArray(ledgerRows)) throw new Error("Could not read the D1 migration ledger.");
  const appliedSet = new Set(ledgerRows.map((row) => row.id));
  const unknown = [...appliedSet].filter((id) => !ids.has(id));
  if (unknown.length) throw new Error("The target database contains HelpCenter migration IDs not present in this release.");

  const newlyApplied = [];
  const alreadyApplied = [];
  for (const migration of migrations) {
    if (appliedSet.has(migration.id)) {
      alreadyApplied.push(migration.id);
      continue;
    }
    const appliedAt = new Date().toISOString();
    const batch = migration.statements.map((sql) => ({ sql }));
    batch.push({
      sql: "INSERT INTO hc_schema_migrations (id, applied_at) VALUES ('" +
        migration.id.replace(/'/g, "''") + "','" + appliedAt.replace(/'/g, "''") + "')",
    });
    const result = await requestD1(token, accountId, databaseId, { batch });
    if (!Array.isArray(result) || result.length !== batch.length || result.some((item) => item.success !== true)) {
      throw new Error(`D1 migration ${migration.id} failed. Its ledger was not advanced; inspect D1 before retrying.`);
    }
    newlyApplied.push(migration.id);
  }

  await verifySchemaIntegrity(token, accountId, databaseId, migrations);

  const finalLedger = await requestD1(token, accountId, databaseId, {
    sql: "SELECT COUNT(*) AS total, MAX(id) AS latest FROM hc_schema_migrations",
  });
  const summary = {
    database: output.d1.name,
    appliedCount: newlyApplied.length,
    alreadyAppliedCount: alreadyApplied.length,
    total: finalLedger?.[0]?.results?.[0]?.total ?? null,
    latest: finalLedger?.[0]?.results?.[0]?.latest ?? null,
  };
  console.log(JSON.stringify(summary, null, 2));
  if (process.env.GITHUB_STEP_SUMMARY) {
    fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY,
      `\n### D1 schema initialized\n\n- Database: ${summary.database}\n- Applied now: ${summary.appliedCount}\n- Already applied: ${summary.alreadyAppliedCount}\n- Total registered: ${summary.total}\n- Latest: ${summary.latest}\n`);
  }
  return summary;
}

const entry = process.argv[1] ? fileURLToPath(new URL("file://" + path.resolve(process.argv[1]))) : "";
if (entry === path.resolve(fileURLToPath(import.meta.url))) {
  applySelfHostedMigrations().catch((error) => {
    console.error(error instanceof Error ? error.message : "D1 migrations failed.");
    process.exitCode = 1;
  });
}
