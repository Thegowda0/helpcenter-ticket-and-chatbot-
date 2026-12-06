import { readFileSync, writeFileSync, renameSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const TABLES = [
  "wp_hc_ai_conversations",
  "wp_hc_ai_messages",
  "wp_hc_ai_escalations",
  "wp_hc_ai_escalation_messages",
  "wp_hck_tickets",
  "wp_hck_ticket_messages",
  "wp_hck_hc_links",
];

const QUERIES = {
  conversations: "SELECT CAST(id AS CHAR) AS id FROM wp_hc_ai_conversations ORDER BY id",
  aiMessages: "SELECT CAST(id AS CHAR) AS id, CAST(conversation_id AS CHAR) AS conversation_id, conversation_sequence, created_at FROM wp_hc_ai_messages ORDER BY conversation_id, conversation_sequence, id",
  escalations: "SELECT CAST(id AS CHAR) AS id, CAST(conversation_id AS CHAR) AS conversation_id, status FROM wp_hc_ai_escalations ORDER BY id",
  escalationMessages: "SELECT CAST(id AS CHAR) AS id, CAST(ticket_id AS CHAR) AS ticket_id, CAST(conversation_id AS CHAR) AS conversation_id, ticket_sequence, created_at, sender_type, client_message_id FROM wp_hc_ai_escalation_messages ORDER BY ticket_id, ticket_sequence, id",
  hckTickets: "SELECT CAST(id AS CHAR) AS id, CAST(hc_ticket_id AS CHAR) AS hc_ticket_id, status FROM wp_hck_tickets ORDER BY id",
  hckMessages: "SELECT CAST(id AS CHAR) AS id, CAST(ticket_id AS CHAR) AS ticket_id, created_at, sender_type, is_admin, is_internal, is_system, CAST(source_message_id AS CHAR) AS source_message_id, client_message_id FROM wp_hck_ticket_messages ORDER BY ticket_id, created_at, id",
  links: "SELECT CAST(hc_ticket_id AS CHAR) AS hc_ticket_id, CAST(hck_ticket_id AS CHAR) AS hck_ticket_id, CAST(conversation_id AS CHAR) AS conversation_id FROM wp_hck_hc_links ORDER BY hc_ticket_id",
};

export async function exportLegacyReconciliationInput(connection) {
  const [tableRows] = await connection.query(
    "SELECT TABLE_NAME AS tableName, ENGINE AS engine FROM INFORMATION_SCHEMA.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME IN (" +
    TABLES.map(() => "?").join(",") + ")",
    TABLES,
  );
  const engines = new Map(tableRows.map((row) => [row.tableName, String(row.engine ?? "").toLowerCase()]));
  for (const table of TABLES) {
    if (engines.get(table) !== "innodb") throw new Error("Required source table " + table + " is missing or is not InnoDB.");
  }
  const output = {};
  for (const [key, sql] of Object.entries(QUERIES)) {
    const [rows] = await connection.query(sql);
    if (!Array.isArray(rows)) throw new Error("Source query did not return rows for " + key + ".");
    output[key] = rows;
  }
  return {
    format: "helpcenter-legacy-reconciliation-input/v1",
    readOnly: true,
    contentExcluded: true,
    sourceTables: TABLES,
    ...output,
  };
}

function parseArgs(args) {
  if (args.length === 1 && ["--help", "-h"].includes(args[0])) return { help: true };
  if (args.length !== 2 || args[0] !== "--output") throw new Error("Use --output FILE.");
  return { output: resolve(args[1]) };
}

export async function runCli(args = process.argv.slice(2), env = process.env) {
  let connection;
  try {
    const options = parseArgs(args);
    if (options.help) {
      process.stdout.write("Usage: MYSQL_URL=mysql://... node scripts/export-legacy-reconciliation-input.mjs --output FILE\nRequires a SELECT-only MySQL account or a READ ONLY transaction. Exports metadata only; no message bodies, personal details, tokens or attachment paths.\n");
      return 0;
    }
    if (!env.MYSQL_URL) throw new Error("MYSQL_URL is required.");
    const mysql = await import("mysql2/promise");
    connection = await mysql.createConnection({
      uri: env.MYSQL_URL,
      dateStrings: true,
      supportBigNumbers: true,
      bigNumberStrings: true,
      decimalNumbers: false,
      timezone: "Z",
      multipleStatements: false,
    });
    await connection.query("SET SESSION TRANSACTION ISOLATION LEVEL REPEATABLE READ");
    await connection.query("SET SESSION time_zone = '+00:00'");
    await connection.query("START TRANSACTION WITH CONSISTENT SNAPSHOT, READ ONLY");
    const input = await exportLegacyReconciliationInput(connection);
    await connection.rollback();
    await connection.end();
    connection = null;

    const output = options.output;
    const temporary = output + ".tmp-" + process.pid;
    writeFileSync(temporary, JSON.stringify(input, null, 2) + "\n", { mode: 0o600, flag: "wx" });
    renameSync(temporary, output);
    process.stdout.write(JSON.stringify({
      output,
      contentExcluded: true,
      rowCounts: Object.fromEntries(Object.entries(input).filter(([, value]) => Array.isArray(value)).map(([key, value]) => [key, value.length])),
    }) + "\n");
    return 0;
  } catch (error) {
    if (connection) {
      try { await connection.rollback(); } catch {}
      try { await connection.end(); } catch {}
    }
    process.stderr.write("Legacy reconciliation input export failed: " + (error instanceof Error ? error.message : "invalid input") + "\n");
    return 2;
  }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  process.exitCode = await runCli();
}
