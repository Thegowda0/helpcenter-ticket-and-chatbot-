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

export function schemaObjectDefinitions(migrations) {
  const definitions = new Map();
  const patterns = [
    { type: "table", regex: /^\s*CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?["\[]?([A-Za-z_][A-Za-z0-9_]*)/i },
    { type: "index", regex: /^\s*CREATE\s+(?:UNIQUE\s+)?INDEX\s+(?:IF\s+NOT\s+EXISTS\s+)?["\[]?([A-Za-z_][A-Za-z0-9_]*)/i },
    { type: "trigger", regex: /^\s*CREATE\s+TRIGGER\s+(?:IF\s+NOT\s+EXISTS\s+)?["\[]?([A-Za-z_][A-Za-z0-9_]*)/i },
  ];
  for (const migration of migrations) {
    for (const statement of migration.statements || []) {
      for (const pattern of patterns) {
        const match = statement.match(pattern.regex);
        if (match) {
          const name = pattern.type + ":" + match[1];
          if (!definitions.has(name)) definitions.set(name, { type: pattern.type, name: match[1], sql: statement });
        }
      }
    }
  }
  return [...definitions.values()];
}

export function expectedSchemaObjects(migrations) {
  return ["table:hc_schema_migrations", ...schemaObjectDefinitions(migrations).map((item) => item.type + ":" + item.name)]
    .filter((value, index, values) => values.indexOf(value) === index)
    .sort();
}

export function existingHelpCenterSchemaObjects(existingObjects, migrations) {
  const expected = new Set(expectedSchemaObjects(migrations));
  return [...existingObjects].filter((name) => expected.has(name) && name !== "table:hc_schema_migrations");
}

export function isApplicationSchemaObject(row) {
  const type = String(row?.type ?? "");
  const name = String(row?.name ?? "");
  return ["table", "index", "trigger"].includes(type) &&
    !name.startsWith("sqlite_") &&
    !name.startsWith("_cf_");
}

async function readSchemaObjects(token, accountId, databaseId) {
  const result = await requestD1(token, accountId, databaseId, {
    // D1 may expose Cloudflare-managed _cf_* objects (for example _cf_KV).
    // They must not make an empty application database look pre-initialized.
    sql: "SELECT type, name FROM sqlite_master WHERE type IN ('table','index','trigger') AND name NOT LIKE 'sqlite_%' AND name NOT GLOB '[_]cf_*'",
  });
  const rows = result?.[0]?.results;
  if (!Array.isArray(rows)) throw new Error("Could not inspect the D1 schema objects.");
  return new Set(rows.filter(isApplicationSchemaObject).map((row) => String(row.type) + ":" + String(row.name)));
}

async function verifySchemaIntegrity(token, accountId, databaseId, migrations) {
  const definitions = schemaObjectDefinitions(migrations);
  let actual = await readSchemaObjects(token, accountId, databaseId);
  const missing = () => definitions.filter((item) => !actual.has(item.type + ":" + item.name));

  // Restore only absent DDL objects, in dependency order. Existing tables and
  // their data are never dropped, truncated or replaced.
  const repaired = [];
  const repairedTables = [];
  const typeOrder = ["table", "index", "trigger"];
  for (const type of typeOrder) {
    for (const item of missing().filter((entry) => entry.type === type)) {
      try {
        await requestD1(token, accountId, databaseId, { sql: item.sql });
        repaired.push(item.type + ":" + item.name);
        if (type === "table") repairedTables.push(item.name);
      } catch (error) {
        throw new Error(
          "D1 schema recovery could not recreate missing " + item.type + " " + item.name + ": " +
          (error instanceof Error ? error.message : "unknown D1 error") +
          ". The installer preserved all remaining objects and data. Restore this object from a D1 backup or inspect its dependent schema before retrying."
        );
      }
    }
    actual = await readSchemaObjects(token, accountId, databaseId);
  }

  const stillMissing = definitions
    .filter((item) => !actual.has(item.type + ":" + item.name))
    .map((item) => item.type + ":" + item.name);
  if (!actual.has("table:hc_schema_migrations")) {
    stillMissing.push("table:hc_schema_migrations");
  }
  if (stillMissing.length) {
    throw new Error("D1 schema recovery is incomplete. Missing objects: " + stillMissing.slice(0, 30).join(", "));
  }

  if (repairedTables.length) {
    console.warn(
      "D1 schema recovery recreated deleted tables with empty contents. Data previously stored in these tables cannot be recovered by recreating their schema: " +
      repairedTables.join(", ")
    );
  }
  if (repaired.length && process.env.GITHUB_STEP_SUMMARY) {
    fs.appendFileSync(
      process.env.GITHUB_STEP_SUMMARY,
      "\n### D1 schema repair\n\n" +
      repaired.map((name) => "- Recreated missing " + name).join("\n") +
      (repairedTables.length
        ? "\n\n**Data-loss warning:** deleted table contents are not restored by recreating the table: " + repairedTables.join(", ")
        : "") +
      "\n"
    );
  }
  return { repaired, repairedTables };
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
  const setupFile = ".hc-self-hosted-setup.json";
  const output = fs.existsSync(setupFile) ? JSON.parse(fs.readFileSync(setupFile, "utf8")) : null;
  let databaseId = output?.d1?.id || process.env.HC_D1_DATABASE_ID || "";
  let databaseName = output?.d1?.name || process.env.HC_D1_DATABASE_NAME || "";
  if (!databaseId) {
    const wrangler = fs.readFileSync("wrangler.toml", "utf8");
    const productionD1 = wrangler.match(/\[\[d1_databases\]\]([\s\S]*?)(?=\n\[\[|\n\[env\.|$)/);
    databaseId = productionD1?.[1]?.match(/database_id\s*=\s*"([^"]+)"/)?.[1] || "";
    databaseName = databaseName || productionD1?.[1]?.match(/database_name\s*=\s*"([^"]+)"/)?.[1] || "";
  }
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

  const ledgerPresence = await requestD1(token, accountId, databaseId, {
    sql: "SELECT name FROM sqlite_master WHERE type='table' AND name='hc_schema_migrations' LIMIT 1",
  });
  const ledgerAlreadyExisted = Array.isArray(ledgerPresence?.[0]?.results) && ledgerPresence[0].results.length > 0;
  if (!ledgerAlreadyExisted) {
    const existingObjects = await readSchemaObjects(token, accountId, databaseId);
    const applicationObjects = existingHelpCenterSchemaObjects(existingObjects, migrations);
    if (applicationObjects.length > 0) {
      throw new Error(
        "The D1 migration ledger table hc_schema_migrations is missing, but HelpCenter schema objects still exist. " +
        "The installer will not replay all migrations over existing tables because that could damage data. " +
        "Restore the migration ledger from a D1 backup. If the whole database was intentionally reset, use a new empty D1 database."
      );
    }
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

  const schemaRepair = await verifySchemaIntegrity(token, accountId, databaseId, migrations);

  const finalLedger = await requestD1(token, accountId, databaseId, {
    sql: "SELECT COUNT(*) AS total, MAX(id) AS latest FROM hc_schema_migrations",
  });
  const summary = {
    database: databaseName || "configured D1 database",
    appliedCount: newlyApplied.length,
    alreadyAppliedCount: alreadyApplied.length,
    total: finalLedger?.[0]?.results?.[0]?.total ?? null,
    latest: finalLedger?.[0]?.results?.[0]?.latest ?? null,
    repairedSchemaObjects: schemaRepair.repaired,
    recreatedEmptyTables: schemaRepair.repairedTables,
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
