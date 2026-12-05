import { describe, expect, it, vi } from "vitest";
import { discoverD1Schema, discoverMysqlSchema, SCHEMA_FORMAT } from "../scripts/discover-migration-schema.mjs";

describe("read-only migration schema discovery", () => {
  it("discovers MySQL columns, composite indexes and foreign-key relationships without row queries", async () => {
    const calls = [];
    const connection = {
      async query(sql, params = []) {
        calls.push({ sql, params });
        if (sql.includes("SELECT DATABASE()")) return [[{ databaseName: "legacy_support" }], []];
        if (sql.includes("INFORMATION_SCHEMA.TABLES")) return [[
          { tableName: "wp_hck_tickets", tableType: "BASE TABLE", engine: "InnoDB" },
          { tableName: "wp_hck_ticket_messages", tableType: "BASE TABLE", engine: "InnoDB" },
        ], []];
        if (sql.includes("INFORMATION_SCHEMA.COLUMNS")) return [[
          { tableName: "wp_hck_tickets", columnName: "id", ordinalPosition: 1, columnType: "bigint unsigned", dataType: "bigint", isNullable: "NO", columnKey: "PRI", extra: "auto_increment" },
          { tableName: "wp_hck_tickets", columnName: "customer_id", ordinalPosition: 2, columnType: "bigint", dataType: "bigint", isNullable: "YES", columnKey: "", extra: "" },
          { tableName: "wp_hck_ticket_messages", columnName: "id", ordinalPosition: 1, columnType: "bigint unsigned", dataType: "bigint", isNullable: "NO", columnKey: "PRI", extra: "auto_increment" },
          { tableName: "wp_hck_ticket_messages", columnName: "ticket_id", ordinalPosition: 2, columnType: "bigint", dataType: "bigint", isNullable: "NO", columnKey: "MUL", extra: "" },
        ], []];
        if (sql.includes("INFORMATION_SCHEMA.STATISTICS")) return [[
          { tableName: "wp_hck_ticket_messages", indexName: "idx_ticket_created", nonUnique: 1, sequenceInIndex: 1, columnName: "ticket_id", collation: "A", prefixLength: null, indexType: "BTREE" },
          { tableName: "wp_hck_ticket_messages", indexName: "idx_ticket_created", nonUnique: 1, sequenceInIndex: 2, columnName: "id", collation: "A", prefixLength: null, indexType: "BTREE" },
        ], []];
        if (sql.includes("INFORMATION_SCHEMA.KEY_COLUMN_USAGE")) return [[
          { tableName: "wp_hck_ticket_messages", constraintName: "fk_ticket", columnName: "ticket_id", ordinalPosition: 1, referencedSchema: "legacy_support", referencedTable: "wp_hck_tickets", referencedColumn: "id" },
        ], []];
        throw new Error("Unexpected non-schema query");
      },
    };
    const report = await discoverMysqlSchema({ connection });
    expect(report.format).toBe(SCHEMA_FORMAT);
    expect(report.system).toBe("source_mysql");
    expect(report.tables.wp_hck_tickets.primaryKey).toEqual(["id"]);
    expect(report.tables.wp_hck_tickets.columns[0].autoIncrement).toBe(true);
    expect(report.tables.wp_hck_ticket_messages.indexes[0].columns.map((column) => column.name)).toEqual(["ticket_id","id"]);
    expect(report.tables.wp_hck_ticket_messages.foreignKeys[0].referencedTable).toBe("wp_hck_tickets");
    expect(calls.every((call) => call.sql.includes("INFORMATION_SCHEMA") || call.sql.includes("SELECT DATABASE()"))).toBe(true);
    expect(JSON.stringify(report)).not.toContain("customer message body");
  });

  it("refuses a MySQL connection without a selected database", async () => {
    const connection = { query: vi.fn().mockResolvedValue([[{ databaseName: null }], []]) };
    await expect(discoverMysqlSchema({ connection })).rejects.toThrow("MYSQL_URL must select a database");
  });

  it("discovers D1 tables, columns, indexes and foreign keys using metadata-only PRAGMAs", async () => {
    const catalog = [
      { type: "table", name: "support_tickets", tbl_name: "support_tickets", sql: "CREATE TABLE support_tickets(ticket_id TEXT PRIMARY KEY)" },
      { type: "index", name: "idx_ticket_status", tbl_name: "support_tickets", sql: "CREATE INDEX idx_ticket_status ON support_tickets(status)" },
      { type: "view", name: "agent_ticket_view", tbl_name: "agent_ticket_view", sql: "CREATE VIEW agent_ticket_view AS SELECT ticket_id FROM support_tickets" },
      { type: "table", name: "_cf_KV", tbl_name: "_cf_KV", sql: "CREATE TABLE _cf_KV(k TEXT)" },
    ];
    const calls = [];
    const fetchImpl = vi.fn(async (_url, init) => {
      const request = JSON.parse(init.body);
      calls.push(request.batch);
      const results = request.batch.map((query) => {
        if (query.sql === "SELECT type, name, tbl_name, sql FROM sqlite_master WHERE type IN ('table','view','index','trigger') AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' ORDER BY type, name") {
          return catalog;
        }
        if (query.sql === 'PRAGMA table_xinfo("support_tickets")') return [
          { cid: 0, name: "ticket_id", type: "TEXT", notnull: 1, pk: 1, hidden: 0 },
          { cid: 1, name: "status", type: "TEXT", notnull: 1, pk: 0, hidden: 0 },
        ];
        if (query.sql === 'PRAGMA index_list("support_tickets")') return [
          { seq: 0, name: "idx_ticket_status", unique: 0, origin: "c", partial: 0 },
        ];
        if (query.sql === 'PRAGMA foreign_key_list("support_tickets")') return [
          { id: 0, seq: 0, table: "support_principals", from: "customer_id", to: "principal_id", on_update: "NO ACTION", on_delete: "RESTRICT", match: "NONE" },
        ];
        if (query.sql === 'PRAGMA table_xinfo("agent_ticket_view")') return [
          { cid: 0, name: "ticket_id", type: "TEXT", notnull: 0, pk: 0, hidden: 0 },
        ];
        if (query.sql === 'PRAGMA index_list("agent_ticket_view")' || query.sql === 'PRAGMA foreign_key_list("agent_ticket_view")') return [];
        if (query.sql === 'PRAGMA index_info("idx_ticket_status")') return [
          { seqno: 0, cid: 1, name: "status" },
        ];
        throw new Error("Unexpected D1 metadata query: " + query.sql);
      });
      return { ok: true, status: 200, async json() {
        return { success: true, result: results.map((rows) => ({ success: true, results: rows })) };
      } };
    });
    const report = await discoverD1Schema({
      accountId: "a".repeat(32), databaseId: "12345678-1234-1234-1234-123456789abc",
      apiToken: "test-token-that-is-long-enough", fetchImpl,
    });
    expect(report.system).toBe("target_d1");
    expect(report.tableCount).toBe(2);
    expect(report.tables.support_tickets.primaryKey).toEqual(["ticket_id"]);
    expect(report.tables.support_tickets.indexes[0].columns[0].name).toBe("status");
    expect(report.tables.support_tickets.foreignKeys[0].columns[0]).toEqual({
      from: "customer_id", to: "principal_id", sequence: 0,
    });
    expect(report.schemaObjects.some((item) => item.name === "_cf_KV")).toBe(false);
    const submittedSql = calls.flat().map((query) => query.sql);
    expect(submittedSql.every((sql) => sql === "SELECT type, name, tbl_name, sql FROM sqlite_master WHERE type IN ('table','view','index','trigger') AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' ORDER BY type, name" || /^PRAGMA (table_xinfo|index_list|foreign_key_list|index_info)\(/.test(sql))).toBe(true);
  });

  it("rejects a D1 schema that changes while it is being inspected", async () => {
    let catalogReads = 0;
    const fetchImpl = async (_url, init) => {
      const batch = JSON.parse(init.body).batch;
      return { ok: true, status: 200, async json() {
        const results = batch.map((query) => {
          if (query.sql.includes("sqlite_master")) {
            catalogReads++;
            return catalogReads === 1
              ? [{ type: "table", name: "one", tbl_name: "one", sql: "CREATE TABLE one(id TEXT)" }]
              : [{ type: "table", name: "one", tbl_name: "one", sql: "CREATE TABLE one(id TEXT, changed TEXT)" }];
          }
          if (query.sql.includes("table_xinfo")) return [{ cid: 0, name: "id", type: "TEXT", notnull: 0, pk: 0, hidden: 0 }];
          return [];
        });
        return { success: true, result: results.map((rows) => ({ success: true, results: rows })) };
      } };
    };
    await expect(discoverD1Schema({
      accountId: "b".repeat(32), databaseId: "12345678-1234-1234-1234-123456789abc",
      apiToken: "test-token-that-is-long-enough", fetchImpl,
    })).rejects.toThrow("D1 schema changed during discovery");
  });

  it("rejects D1 API failures without exposing credentials", async () => {
    await expect(discoverD1Schema({
      accountId: "c".repeat(32), databaseId: "12345678-1234-1234-1234-123456789abc",
      apiToken: "test-token-that-is-long-enough",
      fetchImpl: async () => ({ ok: false, status: 403 }),
    })).rejects.toThrow("HTTP 403");
  });
});
