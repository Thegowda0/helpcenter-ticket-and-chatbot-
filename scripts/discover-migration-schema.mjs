import { createHash } from "node:crypto";
import { readFileSync, writeFileSync, renameSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

export const SCHEMA_FORMAT = "helpcenter-migration-schema/v1";
const MYSQL_IDENTIFIER = /^[A-Za-z0-9_$]+$/;
const CATALOG_SQL = "SELECT type, name, tbl_name, sql FROM sqlite_master WHERE type IN ('table','view','index','trigger') AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' ORDER BY type, name";

function sha256(value) {
  return createHash("sha256").update(value, "utf8").digest("hex");
}
function stable(value) {
  if (Array.isArray(value)) return value.map(stable);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.keys(value).sort().map((key) => [key, stable(value[key])]));
  }
  return value;
}
function toNumber(value) {
  if (value === null || value === undefined || value === "") return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}
function mysqlIdentifier(value) {
  const name = String(value);
  if (!MYSQL_IDENTIFIER.test(name)) throw new Error("MySQL returned an invalid metadata identifier.");
  return name;
}
function d1Identifier(value) {
  return '"' + String(value).replace(/"/g, '""') + '"';
}
async function mysqlRows(connection, sql, params = []) {
  const [rows] = await connection.query(sql, params);
  if (!Array.isArray(rows)) throw new Error("MySQL metadata query did not return rows.");
  return rows;
}
function groupBy(rows, keyFn) {
  const groups = new Map();
  for (const row of rows) {
    const key = keyFn(row);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(row);
  }
  return groups;
}
function compareText(a, b) {
  return String(a).localeCompare(String(b));
}

export async function discoverMysqlSchema({ connection, database: requestedDatabase } = {}) {
  if (!connection || typeof connection.query !== "function") throw new Error("A MySQL connection is required.");
  const databaseRows = await mysqlRows(connection, "SELECT DATABASE() AS databaseName");
  const database = requestedDatabase || databaseRows[0]?.databaseName;
  if (typeof database !== "string" || !database.trim()) throw new Error("MYSQL_URL must select a database, or database must be supplied.");
  mysqlIdentifier(database);

  const tableRows = await mysqlRows(connection,
    "SELECT TABLE_NAME AS tableName, TABLE_TYPE AS tableType, ENGINE AS engine FROM INFORMATION_SCHEMA.TABLES WHERE TABLE_SCHEMA = ? ORDER BY TABLE_NAME",
    [database]);
  const columnRows = await mysqlRows(connection,
    "SELECT TABLE_NAME AS tableName, COLUMN_NAME AS columnName, ORDINAL_POSITION AS ordinalPosition, COLUMN_TYPE AS columnType, DATA_TYPE AS dataType, IS_NULLABLE AS isNullable, COLUMN_KEY AS columnKey, EXTRA AS extra, CHARACTER_MAXIMUM_LENGTH AS characterMaximumLength, NUMERIC_PRECISION AS numericPrecision, NUMERIC_SCALE AS numericScale FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA = ? ORDER BY TABLE_NAME, ORDINAL_POSITION",
    [database]);
  const indexRows = await mysqlRows(connection,
    "SELECT TABLE_NAME AS tableName, INDEX_NAME AS indexName, NON_UNIQUE AS nonUnique, SEQ_IN_INDEX AS sequenceInIndex, COLUMN_NAME AS columnName, COLLATION AS collation, SUB_PART AS prefixLength, INDEX_TYPE AS indexType FROM INFORMATION_SCHEMA.STATISTICS WHERE TABLE_SCHEMA = ? ORDER BY TABLE_NAME, INDEX_NAME, SEQ_IN_INDEX",
    [database]);
  const foreignRows = await mysqlRows(connection,
    "SELECT TABLE_NAME AS tableName, CONSTRAINT_NAME AS constraintName, COLUMN_NAME AS columnName, ORDINAL_POSITION AS ordinalPosition, REFERENCED_TABLE_SCHEMA AS referencedSchema, REFERENCED_TABLE_NAME AS referencedTable, REFERENCED_COLUMN_NAME AS referencedColumn FROM INFORMATION_SCHEMA.KEY_COLUMN_USAGE WHERE TABLE_SCHEMA = ? AND REFERENCED_TABLE_NAME IS NOT NULL ORDER BY TABLE_NAME, CONSTRAINT_NAME, ORDINAL_POSITION",
    [database]);

  const columnsByTable = groupBy(columnRows, (row) => String(row.tableName));
  const indexesByTable = groupBy(indexRows, (row) => String(row.tableName));
  const foreignByTable = groupBy(foreignRows, (row) => String(row.tableName));
  const tables = {};
  for (const row of tableRows) {
    const name = mysqlIdentifier(row.tableName);
    const columns = (columnsByTable.get(name) || []).map((column) => ({
      name: String(column.columnName),
      ordinal: Number(column.ordinalPosition),
      type: String(column.columnType || column.dataType || ""),
      dataType: String(column.dataType || ""),
      nullable: String(column.isNullable).toUpperCase() === "YES",
      primaryKey: String(column.columnKey).toUpperCase() === "PRI",
      autoIncrement: /auto_increment/i.test(String(column.extra || "")),
      generated: /generated/i.test(String(column.extra || "")),
      ...(toNumber(column.characterMaximumLength) !== null ? { maxLength: toNumber(column.characterMaximumLength) } : {}),
      ...(toNumber(column.numericPrecision) !== null ? { precision: toNumber(column.numericPrecision) } : {}),
      ...(toNumber(column.numericScale) !== null ? { scale: toNumber(column.numericScale) } : {}),
    }));
    const indexGroups = groupBy(indexesByTable.get(name) || [], (item) => String(item.indexName));
    const indexes = [...indexGroups.entries()].map(([indexName, entries]) => {
      const first = entries[0];
      return {
        name: String(indexName),
        unique: Number(first.nonUnique) === 0,
        type: String(first.indexType || ""),
        columns: entries.sort((a,b) => Number(a.sequenceInIndex)-Number(b.sequenceInIndex)).map((item) => ({
          name: item.columnName === null ? null : String(item.columnName),
          sequence: Number(item.sequenceInIndex),
          collation: item.collation === null ? null : String(item.collation),
          prefixLength: toNumber(item.prefixLength),
        })),
      };
    }).sort((a,b) => compareText(a.name,b.name));
    const fkGroups = groupBy(foreignByTable.get(name) || [], (item) => String(item.constraintName));
    const foreignKeys = [...fkGroups.entries()].map(([constraintName, entries]) => {
      const first = entries[0];
      return {
        name: constraintName,
        referencedSchema: String(first.referencedSchema || database),
        referencedTable: String(first.referencedTable),
        columns: entries.sort((a,b) => Number(a.ordinalPosition)-Number(b.ordinalPosition)).map((item) => ({
          from: String(item.columnName), to: String(item.referencedColumn), sequence: Number(item.ordinalPosition),
        })),
      };
    }).sort((a,b) => compareText(a.name,b.name));
    tables[name] = {
      type: String(row.tableType).toUpperCase() === "VIEW" ? "view" : "table",
      engine: row.engine === null || row.engine === undefined ? null : String(row.engine),
      columns,
      primaryKey: columns.filter((column) => column.primaryKey).sort((a,b) => a.ordinal-b.ordinal).map((column) => column.name),
      indexes,
      foreignKeys,
    };
  }
  const sortedTables = Object.fromEntries(Object.keys(tables).sort(compareText).map((name) => [name,tables[name]]));
  const body = { database, tables: sortedTables };
  return {
    format: SCHEMA_FORMAT,
    system: "source_mysql",
    readOnly: true,
    capturedAt: new Date().toISOString(),
    database,
    tableCount: Object.keys(sortedTables).length,
    columnCount: Object.values(sortedTables).reduce((sum, table) => sum + table.columns.length, 0),
    schemaSha256: sha256(JSON.stringify(stable(body))),
    tables: sortedTables,
  };
}

async function d1Batch({ accountId, databaseId, apiToken, queries, fetchImpl }) {
  const url = "https://api.cloudflare.com/client/v4/accounts/" + encodeURIComponent(accountId) +
    "/d1/database/" + encodeURIComponent(databaseId) + "/query";
  const output = [];
  for (let offset = 0; offset < queries.length; offset += 80) {
    const batch = queries.slice(offset, offset + 80);
    const response = await fetchImpl(url, {
      method: "POST",
      headers: { Authorization: "Bearer " + apiToken, "Content-Type": "application/json" },
      body: JSON.stringify({ batch }),
      signal: AbortSignal.timeout(120000),
    });
    if (!response.ok) throw new Error("Cloudflare D1 schema read failed with HTTP " + response.status + ".");
    const payload = await response.json();
    if (payload?.success !== true || !Array.isArray(payload.result) || payload.result.length !== batch.length ||
        payload.result.some((entry) => entry?.success !== true || !Array.isArray(entry.results))) {
      throw new Error("Cloudflare D1 returned an incomplete or failed schema metadata batch.");
    }
    output.push(...payload.result.map((entry) => entry.results));
  }
  return output;
}
async function readCatalog(options) {
  const rows = (await d1Batch({ ...options, queries: [{ sql: CATALOG_SQL }] }))[0];
  if (!Array.isArray(rows)) throw new Error("D1 schema catalogue query returned invalid rows.");
  return rows.map((row) => ({
    type: String(row.type),
    name: String(row.name),
    tableName: String(row.tbl_name || ""),
    definitionSha256: typeof row.sql === "string" ? sha256(row.sql) : null,
  })).filter((item) => item.type === "table" || item.type === "view" || item.type === "index" || item.type === "trigger")
    .filter((item) => !item.name.startsWith("sqlite_") && !item.name.startsWith("_cf_"))
    .sort((a,b) => compareText(a.type,b.type) || compareText(a.name,b.name));
}
function pragmaSql(name, table) {
  const allowed = new Set(["table_xinfo","index_list","foreign_key_list","index_info"]);
  if (!allowed.has(name)) throw new Error("Unsupported D1 schema pragma.");
  return "PRAGMA " + name + "(" + d1Identifier(table) + ")";
}
export async function discoverD1Schema({ accountId, databaseId, apiToken, fetchImpl = fetch } = {}) {
  if (!/^[a-f0-9]{32}$/i.test(accountId || "")) throw new Error("CLOUDFLARE_ACCOUNT_ID must be 32 hexadecimal characters.");
  if (!/^[a-f0-9-]{36}$/i.test(databaseId || "")) throw new Error("CLOUDFLARE_D1_DATABASE_ID must be a UUID.");
  if (typeof apiToken !== "string" || apiToken.length < 20) throw new Error("CLOUDFLARE_API_TOKEN is required.");
  const request = { accountId, databaseId, apiToken, fetchImpl };
  const initialCatalog = await readCatalog(request);
  const schemaObjects = initialCatalog.map(({ type,name,tableName,definitionSha256 }) => ({ type,name,tableName,definitionSha256 }));
  const tableObjects = initialCatalog.filter((item) => item.type === "table" || item.type === "view");
  const metadataQueries = [];
  for (const table of tableObjects) {
    metadataQueries.push({ sql: pragmaSql("table_xinfo",table.name) });
    metadataQueries.push({ sql: pragmaSql("index_list",table.name) });
    metadataQueries.push({ sql: pragmaSql("foreign_key_list",table.name) });
  }
  const metadataSets = metadataQueries.length ? await d1Batch({ ...request, queries: metadataQueries }) : [];
  const tables = {};
  const indexLookups = [];
  for (let i = 0; i < tableObjects.length; i++) {
    const object = tableObjects[i];
    const columnRows = metadataSets[i*3] || [];
    const indexRows = metadataSets[i*3+1] || [];
    const foreignRows = metadataSets[i*3+2] || [];
    const columns = columnRows.map((column) => ({
      name: String(column.name),
      ordinal: Number(column.cid),
      type: String(column.type || ""),
      nullable: Number(column.notnull) !== 1,
      primaryKeyPosition: Number(column.pk) || 0,
      generatedOrHidden: Number(column.hidden) || 0,
    })).sort((a,b) => a.ordinal-b.ordinal);
    const indexes = indexRows.map((index) => ({
      name: String(index.name),
      unique: Number(index.unique) === 1,
      origin: String(index.origin || ""),
      partial: Number(index.partial) === 1,
      columns: [],
    })).sort((a,b) => compareText(a.name,b.name));
    for (const index of indexes) indexLookups.push({ tableName: object.name, indexName: index.name, index });
    const fkGroups = groupBy(foreignRows, (item) => String(item.id));
    const foreignKeys = [...fkGroups.entries()].map(([id, entries]) => {
      const first = entries[0];
      return {
        id: Number(id),
        referencedTable: String(first.table),
        onUpdate: String(first.on_update || ""),
        onDelete: String(first.on_delete || ""),
        match: String(first.match || ""),
        columns: entries.sort((a,b) => Number(a.seq)-Number(b.seq)).map((item) => ({
          from: String(item.from),
          to: item.to === null ? null : String(item.to),
          sequence: Number(item.seq),
        })),
      };
    }).sort((a,b) => a.id-b.id);
    tables[object.name] = {
      type: object.type,
      columns,
      primaryKey: columns.filter((column) => column.primaryKeyPosition > 0)
        .sort((a,b) => a.primaryKeyPosition-b.primaryKeyPosition).map((column) => column.name),
      indexes,
      foreignKeys,
    };
  }
  const indexQueries = indexLookups.map((item) => ({ sql: pragmaSql("index_info",item.indexName) }));
  const indexSets = indexQueries.length ? await d1Batch({ ...request, queries: indexQueries }) : [];
  for (let i = 0; i < indexLookups.length; i++) {
    indexLookups[i].index.columns = (indexSets[i] || []).map((column) => ({
      sequence: Number(column.seqno),
      name: column.name === null ? null : String(column.name),
      expression: Number(column.cid) === -2,
    })).sort((a,b) => a.sequence-b.sequence);
  }
  const finalCatalog = await readCatalog(request);
  if (JSON.stringify(initialCatalog) !== JSON.stringify(finalCatalog)) {
    throw new Error("D1 schema changed during discovery; rerun against a stable schema.");
  }
  const sortedTables = Object.fromEntries(Object.keys(tables).sort(compareText).map((name) => [name,tables[name]]));
  const body = { databaseId, schemaObjects, tables: sortedTables };
  return {
    format: SCHEMA_FORMAT,
    system: "target_d1",
    readOnly: true,
    capturedAt: new Date().toISOString(),
    tableCount: Object.keys(sortedTables).length,
    columnCount: Object.values(sortedTables).reduce((sum, table) => sum + table.columns.length, 0),
    objectCount: schemaObjects.length,
    schemaSha256: sha256(JSON.stringify(stable(body))),
    schemaObjects,
    tables: sortedTables,
  };
}

export function writeSchemaReport(path, report) {
  const output = resolve(path);
  const temporary = output + ".tmp-" + process.pid;
  writeFileSync(temporary, JSON.stringify(report,null,2) + "\n", { mode: 0o600, flag: "wx" });
  renameSync(temporary, output);
  return output;
}
function parseArgs(args) {
  const [mode,...rest] = args;
  if (mode === "--help" || mode === "-h") return { help: true };
  if (mode !== "source" && mode !== "target") throw new Error("First argument must be source or target.");
  const options = {};
  for (let i=0; i<rest.length; i++) {
    const key = rest[i];
    if (key !== "--output" || !rest[i+1] || rest[i+1].startsWith("--")) throw new Error("Use --output FILE.");
    if (options[key]) throw new Error("Duplicate option " + key + ".");
    options[key] = resolve(rest[++i]);
  }
  if (!options["--output"]) throw new Error("Missing --output.");
  return { mode, ...options };
}
export async function runCli(args = process.argv.slice(2), env = process.env) {
  let connection;
  try {
    const options = parseArgs(args);
    if (options.help) {
      process.stdout.write("Usage: node scripts/discover-migration-schema.mjs <source|target> --output FILE\nSource: MYSQL_URL for a SELECT-only MySQL account. Target: CLOUDFLARE_ACCOUNT_ID, CLOUDFLARE_D1_DATABASE_ID and CLOUDFLARE_API_TOKEN with D1 Read permission.\n");
      return 0;
    }
    let report;
    if (options.mode === "source") {
      if (!env.MYSQL_URL) throw new Error("MYSQL_URL is required and must use a read-only MySQL user.");
      const mysql = await import("mysql2/promise");
      const mysqlUrl = new URL(env.MYSQL_URL);
      if (mysqlUrl.protocol !== "mysql:" || !mysqlUrl.hostname || !mysqlUrl.pathname || mysqlUrl.pathname === "/") {
        throw new Error("MYSQL_URL must be a valid mysql:// URL with a host and database.");
      }
      connection = await mysql.createConnection({
        host: mysqlUrl.hostname,
        port: mysqlUrl.port ? Number(mysqlUrl.port) : 3306,
        user: decodeURIComponent(mysqlUrl.username),
        password: decodeURIComponent(mysqlUrl.password),
        database: decodeURIComponent(mysqlUrl.pathname.slice(1)),
        dateStrings: true, supportBigNumbers: true,
        bigNumberStrings: true, decimalNumbers: false, timezone: "Z", multipleStatements: false,
      });
      await connection.query("SET SESSION TRANSACTION ISOLATION LEVEL REPEATABLE READ");
      await connection.query("SET SESSION time_zone = '+00:00'");
      await connection.query("START TRANSACTION WITH CONSISTENT SNAPSHOT, READ ONLY");
      report = await discoverMysqlSchema({ connection });
      await connection.rollback();
      await connection.end();
      connection = null;
    } else {
      report = await discoverD1Schema({
        accountId: env.CLOUDFLARE_ACCOUNT_ID,
        databaseId: env.CLOUDFLARE_D1_DATABASE_ID,
        apiToken: env.CLOUDFLARE_API_TOKEN,
      });
    }
    const output = writeSchemaReport(options["--output"],report);
    process.stdout.write(JSON.stringify({
      system: report.system, database: report.database || "Cloudflare D1",
      tableCount: report.tableCount, columnCount: report.columnCount,
      objectCount: report.objectCount || undefined, schemaSha256: report.schemaSha256, output,
    }) + "\n");
    return 0;
  } catch (error) {
    if (connection) {
      try { await connection.rollback(); } catch {}
      try { await connection.end(); } catch {}
    }
    process.stderr.write("Migration schema discovery failed: " + (error instanceof Error ? error.message : "invalid input") + "\n");
    return 2;
  }
}
if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) process.exitCode = await runCli();
