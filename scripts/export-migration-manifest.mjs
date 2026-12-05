import { createHash } from "node:crypto";
import { readFileSync, writeFileSync, renameSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

export const PROFILE_FORMAT = "helpcenter-migration-export-profile/v1";
export const MANIFEST_FORMAT = "helpcenter-migration-parity/v1";
export const ENTITY_KEYS = ["ai_conversations","ai_messages","ai_escalations","ai_escalation_messages","hck_tickets","hck_ticket_messages"];
export const INVARIANT_KEYS = ["orphan_messages","unmapped_legacy_rows","duplicate_legacy_mappings","missing_principal_mappings","sequence_conflicts","public_internal_note_leaks","missing_attachment_objects","attachment_checksum_mismatches"];
const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]*$/;
const HASH = /^[a-f0-9]{64}$/i;
const FIELD_TYPES = new Set(["text","timestamp","integer","decimal","boolean","json","sha256"]);
const FORBIDDEN_SQL = /\b(INSERT|UPDATE|DELETE|REPLACE|UPSERT|CREATE|ALTER|DROP|TRUNCATE|ATTACH|DETACH|VACUUM|PRAGMA|BEGIN|COMMIT|ROLLBACK|SAVEPOINT|RELEASE|REINDEX|ANALYZE)\b/i;
const TICK = String.fromCharCode(96);

function record(value) { return value !== null && typeof value === "object" && !Array.isArray(value); }
function required(value, label) {
  if (typeof value !== "string" || !value.trim() || /^(TODO|REPLACE|CHANGE_ME|EXAMPLE)/i.test(value.trim())) {
    throw new Error(label + " must be a verified non-placeholder string.");
  }
  return value.trim();
}
function quoteMysql(value) {
  const parts = String(value).split(".");
  if (!parts.length || parts.some((part) => !IDENTIFIER.test(part))) throw new Error("Invalid MySQL identifier.");
  return parts.map((part) => TICK + part + TICK).join(".");
}
function quoteD1(value) {
  const parts = String(value).split(".");
  if (!parts.length || parts.some((part) => !IDENTIFIER.test(part))) throw new Error("Invalid D1 identifier.");
  return parts.map((part) => '"' + part + '"').join(".");
}
export function validateSelectQuery(sql, label) {
  if (typeof sql !== "string" || !/^\s*SELECT\b/i.test(sql) || sql.includes(";") ||
      sql.includes("--") || sql.includes("/*") || FORBIDDEN_SQL.test(sql)) {
    throw new Error(label + " must be one read-only SELECT statement.");
  }
  return sql;
}
export function validateProfile(profile) {
  if (!record(profile) || profile.format !== PROFILE_FORMAT) throw new Error("Unsupported migration export profile format.");
  required(profile.snapshotWindowId, "snapshotWindowId");
  required(profile.sourceSystem, "sourceSystem");
  if (!record(profile.entities)) throw new Error("Profile entities are required.");
  for (const key of ENTITY_KEYS) {
    const entity = profile.entities[key];
    if (!record(entity) || !record(entity.source) || !record(entity.target)) throw new Error("Missing source/target descriptor for " + key + ".");
    quoteMysql(required(entity.source.table, key + ".source.table"));
    quoteMysql(required(entity.source.idColumn, key + ".source.idColumn"));
    required(entity.source.entityType, key + ".source.entityType");
    quoteD1(required(entity.target.table, key + ".target.table"));
    quoteD1(required(entity.target.idColumn, key + ".target.idColumn"));
    required(entity.target.entityType, key + ".target.entityType");
    for (const side of ["source", "target"]) {
      const fields = entity[side].fields;
      if (!record(fields) || !Object.keys(fields).length) throw new Error("Missing canonical fields for " + key + "." + side + ".");
      for (const [name, descriptor] of Object.entries(fields)) {
        if (!IDENTIFIER.test(name) || !record(descriptor) || !FIELD_TYPES.has(descriptor.type)) throw new Error("Invalid field descriptor " + key + "." + side + "." + name + ".");
        if (side === "source") quoteMysql(required(descriptor.column, name + ".source.column"));
        else quoteD1(required(descriptor.column, name + ".target.column"));
      }
    }
    const a = Object.keys(entity.source.fields).sort();
    const b = Object.keys(entity.target.fields).sort();
    if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error("Source/target canonical field names must match for " + key + ".");
    for (const name of a) if (entity.source.fields[name].type !== entity.target.fields[name].type) throw new Error("Normalizer mismatch for " + key + "." + name + ".");
  }
  for (const side of ["source_mysql","target_d1"]) {
    if (!record(profile.invariants?.[side])) throw new Error("Missing " + side + " invariant queries.");
    for (const key of INVARIANT_KEYS) validateSelectQuery(profile.invariants[side][key], side + "." + key);
  }
  return profile;
}
function canonicalize(value) {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (record(value)) return Object.fromEntries(Object.keys(value).sort().map((key) => [key,canonicalize(value[key])]));
  return value;
}
function decimal(value) {
  const raw = String(value).trim();
  if (!/^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(raw)) throw new Error("Invalid decimal in migration projection.");
  const negative = raw.startsWith("-");
  const unsigned = raw.replace(/^[+-]/,"");
  const parts = unsigned.split(".");
  const integer = parts[0].replace(/^0+(?=\d)/,"") || "0";
  const fraction = (parts[1] || "").replace(/0+$/,"");
  const zero = integer === "0" && !fraction;
  return (negative && !zero ? "-" : "") + integer + (fraction ? "." + fraction : "");
}
export function normalizeField(value, type) {
  if (value === null || value === undefined) return null;
  if (type === "text") return Buffer.isBuffer(value) ? value.toString("utf8") : String(value);
  if (type === "timestamp") {
    let candidate = value instanceof Date ? value.toISOString() : String(value).trim();
    if (/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}(?:\.\d+)?$/.test(candidate)) candidate = candidate.replace(" ","T") + "Z";
    const parsed = Date.parse(candidate);
    if (!Number.isFinite(parsed)) throw new Error("Invalid timestamp in migration projection.");
    return new Date(parsed).toISOString();
  }
  if (type === "integer") {
    const raw = String(value).trim();
    if (!/^[+-]?\d+$/.test(raw)) throw new Error("Invalid integer in migration projection.");
    return BigInt(raw).toString();
  }
  if (type === "decimal") return decimal(value);
  if (type === "boolean") {
    if (value === true || value === 1 || value === 1n || ["1","true","yes"].includes(String(value).toLowerCase())) return true;
    if (value === false || value === 0 || value === 0n || ["0","false","no"].includes(String(value).toLowerCase())) return false;
    throw new Error("Invalid boolean in migration projection.");
  }
  if (type === "json") return canonicalize(typeof value === "string" ? JSON.parse(value) : value);
  if (type === "sha256") {
    const digest = String(value).toLowerCase();
    if (!HASH.test(digest)) throw new Error("Invalid SHA-256 in migration projection.");
    return digest;
  }
  throw new Error("Unsupported canonical field type.");
}
function digestRow(row, fields) {
  const projection = {};
  Object.keys(fields).sort().forEach((name,index) => {
    projection[name] = normalizeField(row["f" + index], fields[name].type);
  });
  return createHash("sha256").update(JSON.stringify(canonicalize(projection)),"utf8").digest("hex");
}
function mapRows(rows, fields) {
  if (!Array.isArray(rows)) throw new Error("Entity query returned no rows.");
  const seen = new Set();
  return rows.map((row) => {
    const sourceId = String(row.sourceId ?? "");
    if (!sourceId.trim() || seen.has(sourceId)) throw new Error("Empty or duplicate source ID detected.");
    seen.add(sourceId);
    return { sourceId, semanticSha256: digestRow(row, fields) };
  });
}
function sourceSql(entity) {
  const fields = Object.keys(entity.source.fields).sort().map((name) => entity.source.fields[name]);
  const selected = fields.map((f,index) => quoteMysql(f.column) + " AS " + TICK + "f" + index + TICK);
  return "SELECT CAST(" + quoteMysql(entity.source.idColumn) + " AS CHAR) AS sourceId, " +
    selected.join(", ") + " FROM " + quoteMysql(entity.source.table) +
    " ORDER BY " + quoteMysql(entity.source.idColumn);
}
function targetSql(entity, sourceSystem) {
  const fields = Object.keys(entity.target.fields).sort().map((name) => entity.target.fields[name]);
  const selected = fields.map((f,index) => "t." + quoteD1(f.column) + ' AS "f' + index + '"');
  return {
    sql: "SELECT m.source_entity_id AS sourceId, " + selected.join(", ") +
      " FROM support_legacy_mappings m JOIN " + quoteD1(entity.target.table) +
      " t ON t." + quoteD1(entity.target.idColumn) + " = m.target_entity_id" +
      " WHERE m.source_system = ? AND m.source_entity_type = ? AND m.target_entity_type = ?" +
      " ORDER BY m.source_entity_id",
    params: [sourceSystem,entity.source.entityType,entity.target.entityType],
  };
}
function attachmentRows(value, target) {
  const rows = Array.isArray(value) ? value : value?.attachments;
  if (!Array.isArray(rows)) throw new Error("Attachment inventory must be a JSON array.");
  const ids = new Set();
  return rows.map((row) => {
    if (!record(row)) throw new Error("Invalid attachment inventory row.");
    const sourceId = required(row.sourceId,"attachment sourceId");
    if (ids.has(sourceId)) throw new Error("Duplicate attachment source ID.");
    ids.add(sourceId);
    if (!Number.isSafeInteger(row.byteSize) || row.byteSize < 1 || typeof row.sha256 !== "string" || !HASH.test(row.sha256)) throw new Error("Attachment inventory requires positive byteSize and SHA-256.");
    if (target && row.objectVerified !== true) throw new Error("Every target attachment needs verified R2 read-back evidence.");
    return { sourceId,byteSize:row.byteSize,sha256:row.sha256.toLowerCase(),...(target ? {objectVerified:true} : {}) };
  });
}
function invariantValue(rows, side, key) {
  if (!Array.isArray(rows) || rows.length !== 1 || !Object.hasOwn(rows[0] ?? {},"value")) throw new Error(side + "." + key + " must return one row with a value column.");
  const value = Number(rows[0].value);
  if (!Number.isSafeInteger(value) || value < 0) throw new Error(side + "." + key + " returned an invalid count.");
  return value;
}
function tableParts(table) {
  const parts = String(table).split(".");
  if (parts.length === 1) return {schema:null,table:parts[0]};
  if (parts.length === 2) return {schema:parts[0],table:parts[1]};
  throw new Error("Source tables may have one schema qualifier.");
}
async function mysqlRows(connection, sql, params = []) {
  const [rows] = await connection.query(sql,params);
  if (!Array.isArray(rows)) throw new Error("MySQL query did not return rows.");
  return rows;
}
export async function exportMysqlManifest({profile,connection,attachments,now=()=>new Date()}) {
  validateProfile(profile);
  const safeAttachments = attachmentRows(attachments,false);
  const tables = [...new Set(ENTITY_KEYS.map((key)=>profile.entities[key].source.table))];
  for (const tableName of tables) {
    const parts = tableParts(tableName);
    const rows = await mysqlRows(connection,
      "SELECT ENGINE AS engine FROM INFORMATION_SCHEMA.TABLES WHERE TABLE_SCHEMA = COALESCE(?, DATABASE()) AND TABLE_NAME = ?",
      [parts.schema,parts.table]);
    if (rows.length !== 1 || String(rows[0].engine).toLowerCase() !== "innodb") throw new Error("Source table " + tableName + " must exist and use InnoDB.");
  }
  const capturedAt = now().toISOString();
  const entities = {};
  for (const key of ENTITY_KEYS) {
    const entity = profile.entities[key];
    entities[key] = mapRows(await mysqlRows(connection,sourceSql(entity)),entity.source.fields);
  }
  const invariants = {};
  for (const key of INVARIANT_KEYS) {
    const rows = await mysqlRows(connection,validateSelectQuery(profile.invariants.source_mysql[key],"source_mysql." + key));
    invariants[key] = invariantValue(rows,"source_mysql",key);
  }
  return {format:MANIFEST_FORMAT,system:"source_mysql",readOnly:true,consistentSnapshot:true,
    snapshotWindowId:profile.snapshotWindowId,capturedAt,entities,attachments:safeAttachments,invariants};
}
async function d1Batch({accountId,databaseId,apiToken,queries,fetchImpl}) {
  const url = "https://api.cloudflare.com/client/v4/accounts/" + encodeURIComponent(accountId) +
    "/d1/database/" + encodeURIComponent(databaseId) + "/query";
  const response = await fetchImpl(url,{
    method:"POST",
    headers:{Authorization:"Bearer " + apiToken,"Content-Type":"application/json"},
    body:JSON.stringify({batch:queries.map((item)=>({sql:item.sql,params:(item.params || []).map(String)}))}),
    signal:AbortSignal.timeout(120000),
  });
  if (!response.ok) throw new Error("Cloudflare D1 read request failed with HTTP " + response.status + ".");
  const payload = await response.json();
  if (payload?.success !== true || !Array.isArray(payload.result) || payload.result.length !== queries.length ||
      payload.result.some((entry)=>entry?.success !== true || !Array.isArray(entry.results))) {
    throw new Error("Cloudflare D1 returned an incomplete or failed read batch.");
  }
  return payload.result.map((entry)=>entry.results);
}
export async function exportD1Manifest({profile,attachments,accountId,databaseId,apiToken,fetchImpl=fetch,now=()=>new Date()}) {
  validateProfile(profile);
  const safeAttachments = attachmentRows(attachments,true);
  if (!/^[a-f0-9]{32}$/i.test(accountId || "")) throw new Error("CLOUDFLARE_ACCOUNT_ID must be 32 hexadecimal characters.");
  if (!/^[a-f0-9-]{36}$/i.test(databaseId || "")) throw new Error("CLOUDFLARE_D1_DATABASE_ID must be a UUID.");
  if (typeof apiToken !== "string" || apiToken.length < 20) throw new Error("CLOUDFLARE_API_TOKEN is required.");
  const queries = [];
  for (const key of ENTITY_KEYS) queries.push(targetSql(profile.entities[key],profile.sourceSystem));
  for (const key of INVARIANT_KEYS) queries.push({sql:validateSelectQuery(profile.invariants.target_d1[key],"target_d1." + key)});
  queries.push({sql:"SELECT id FROM hc_schema_migrations ORDER BY id ASC"});
  const sets = await d1Batch({accountId,databaseId,apiToken,queries,fetchImpl});
  let cursor = 0;
  const entities = {};
  for (const key of ENTITY_KEYS) entities[key] = mapRows(sets[cursor++],profile.entities[key].target.fields);
  const invariants = {};
  for (const key of INVARIANT_KEYS) invariants[key] = invariantValue(sets[cursor++],"target_d1",key);
  const ids = sets[cursor++].map((row)=>String(row.id ?? ""));
  if (ids.some((id)=>!/^[0-9]{4}_[a-z0-9_]+$/.test(id)) || ids.some((id,index)=>index>0 && ids[index-1]>=id)) throw new Error("D1 migration ledger is missing, invalid or unordered.");
  return {format:MANIFEST_FORMAT,system:"target_d1",readOnly:true,consistentSnapshot:true,
    snapshotWindowId:profile.snapshotWindowId,capturedAt:now().toISOString(),entities,
    attachments:safeAttachments,invariants,migrationIds:ids};
}
function readJson(path,label) {
  try { return JSON.parse(readFileSync(path,"utf8")); }
  catch { throw new Error("Could not read valid JSON from " + label + "."); }
}
export function writeManifest(path,manifest) {
  const output = resolve(path);
  const temporary = output + ".tmp-" + process.pid;
  writeFileSync(temporary,JSON.stringify(manifest,null,2) + "\n",{mode:0o600,flag:"wx"});
  renameSync(temporary,output);
  return output;
}
function parseArgs(args) {
  const [mode,...rest] = args;
  if (mode === "--help" || mode === "-h") return {help:true};
  if (mode !== "source" && mode !== "target") throw new Error("First argument must be source or target.");
  const options = {};
  for (let i=0;i<rest.length;i++) {
    const key=rest[i];
    if (!["--profile","--attachments","--output"].includes(key) || !rest[i+1] || rest[i+1].startsWith("--")) throw new Error("Use --profile, --attachments and --output.");
    if (options[key]) throw new Error("Duplicate option " + key + ".");
    options[key]=resolve(rest[++i]);
  }
  for (const key of ["--profile","--attachments","--output"]) if (!options[key]) throw new Error("Missing " + key + ".");
  return {mode,...options};
}
export async function runCli(args=process.argv.slice(2),env=process.env) {
  let connection;
  try {
    const options=parseArgs(args);
    if (options.help) {
      process.stdout.write("Usage: node scripts/export-migration-manifest.mjs <source|target> --profile FILE --attachments FILE --output FILE\nSource requires MYSQL_URL and a SELECT-only account. Target requires CLOUDFLARE_ACCOUNT_ID, CLOUDFLARE_D1_DATABASE_ID and CLOUDFLARE_API_TOKEN with D1 Read permission.\n");
      return 0;
    }
    const profile=readJson(options["--profile"],"profile");
    const attachments=readJson(options["--attachments"],"attachment inventory");
    let manifest;
    if (options.mode==="source") {
      if (!env.MYSQL_URL) throw new Error("MYSQL_URL is required and must belong to a read-only MySQL user.");
      const mysql=await import("mysql2/promise");
      connection=await mysql.createConnection({
        uri:env.MYSQL_URL,dateStrings:true,supportBigNumbers:true,bigNumberStrings:true,
        decimalNumbers:false,timezone:"Z",multipleStatements:false,
      });
      await connection.query("SET SESSION TRANSACTION ISOLATION LEVEL REPEATABLE READ");
      await connection.query("SET SESSION time_zone = '+00:00'");
      await connection.query("START TRANSACTION WITH CONSISTENT SNAPSHOT, READ ONLY");
      manifest=await exportMysqlManifest({profile,connection,attachments});
      await connection.rollback();
      await connection.end();
      connection=null;
    } else {
      manifest=await exportD1Manifest({profile,attachments,accountId:env.CLOUDFLARE_ACCOUNT_ID,
        databaseId:env.CLOUDFLARE_D1_DATABASE_ID,apiToken:env.CLOUDFLARE_API_TOKEN});
    }
    writeManifest(options["--output"],manifest);
    process.stdout.write(JSON.stringify({
      system:manifest.system,snapshotWindowId:manifest.snapshotWindowId,capturedAt:manifest.capturedAt,
      entityRows:Object.fromEntries(ENTITY_KEYS.map((key)=>[key,manifest.entities[key].length])),
      attachments:manifest.attachments.length,
      nonzeroInvariants:Object.entries(manifest.invariants).filter(([,value])=>value!==0).map(([key])=>key),
      output:resolve(options["--output"]),
    }) + "\n");
    return 0;
  } catch (error) {
    if (connection) {
      try { await connection.rollback(); } catch {}
      try { await connection.end(); } catch {}
    }
    process.stderr.write("Migration manifest export failed: " + (error instanceof Error ? error.message : "invalid input") + "\n");
    return 2;
  }
}
if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) process.exitCode=await runCli();
