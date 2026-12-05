import { describe, expect, it, vi } from "vitest";
import type { MigrationExportProfile } from "../scripts/export-migration-manifest.mjs";
import {
  ENTITY_KEYS, INVARIANT_KEYS, PROFILE_FORMAT, exportD1Manifest,
  exportMysqlManifest, normalizeField, validateProfile, validateSelectQuery,
} from "../scripts/export-migration-manifest.mjs";

function invariantQueries(): Record<MigrationExportProfile["invariants"]["source_mysql"] extends infer T ? keyof T : never, string> {
  return {
    orphan_messages: "SELECT 0 AS value",
    unmapped_legacy_rows: "SELECT 0 AS value",
    duplicate_legacy_mappings: "SELECT 0 AS value",
    missing_principal_mappings: "SELECT 0 AS value",
    sequence_conflicts: "SELECT 0 AS value",
    public_internal_note_leaks: "SELECT 0 AS value",
    missing_attachment_objects: "SELECT 0 AS value",
    attachment_checksum_mismatches: "SELECT 0 AS value",
  };
}

function makeProfile(): MigrationExportProfile {
  const entities = {} as MigrationExportProfile["entities"];
  for (const key of ENTITY_KEYS) {
    const table = key==="ai_conversations" ? "support_conversations" :
      key==="ai_messages" || key==="ai_escalation_messages" ? "support_messages" : "support_tickets";
    const idColumn=key==="ai_conversations" ? "conversation_id" :
      key==="ai_messages" || key==="ai_escalation_messages" ? "message_id" : "ticket_id";
    entities[key]={
      source:{table:"wp_"+key,idColumn:"id",entityType:key,fields:{
        status:{column:"status",type:"text"},createdAt:{column:"created_at",type:"timestamp"},
      }},
      target:{table,idColumn,entityType:key,fields:{
        status:{column:"status",type:"text"},createdAt:{column:"created_at",type:"timestamp"},
      }},
    };
  }
  return {
    format:PROFILE_FORMAT,snapshotWindowId:"migration-window-2026-12-06-a",sourceSystem:"wordpress_hck",entities,
    invariants:{
      source_mysql:invariantQueries(),
      target_d1:invariantQueries(),
    },
  };
}
const attachments=[{sourceId:"attachment-1",byteSize:12,sha256:"a".repeat(64)}];
const verifiedAttachments=[{...attachments[0],objectVerified:true}];

describe("migration manifest exporter safety",()=>{
  it("requires explicit descriptors for all source and target entities",()=>{
    const profile=makeProfile();
    expect(()=>validateProfile(profile)).not.toThrow();
    delete (profile.entities.hck_ticket_messages.source as { table?: string }).table;
    expect(()=>validateProfile(profile)).toThrow(/verified non-placeholder/);
  });
  it("rejects SQL writes and injection in invariant statements",()=>{
    expect(()=>validateSelectQuery("SELECT 1; DELETE FROM users","test")).toThrow();
    expect(()=>validateSelectQuery("UPDATE users SET active=0","test")).toThrow();
  });
  it("normalizes driver-specific representations into stable semantic values",()=>{
    expect(normalizeField("2026-12-06 12:30:00","timestamp")).toBe("2026-12-06T12:30:00.000Z");
    expect(normalizeField("00042","integer")).toBe("42");
    expect(normalizeField("001.2300","decimal")).toBe("1.23");
    expect(normalizeField(1,"boolean")).toBe(true);
    expect(normalizeField('{"z":1,"a":2}',"json")).toEqual({a:2,z:1});
  });
  it("exports only source IDs and semantic hashes from InnoDB snapshot rows",async()=>{
    const profile=makeProfile();
    const connection: { query(sql: string, params?: unknown[]): Promise<[unknown[], unknown]> } = {
      async query(sql: string): Promise<[unknown[], unknown]> {
        if(sql.includes("INFORMATION_SCHEMA.TABLES"))return [[{engine:"InnoDB"}],[]];
        if(sql.startsWith("SELECT 0 AS value"))return [[{value:0}],[]];
        if(sql.includes("FROM "+String.fromCharCode(96)+"wp_"))return [[{sourceId:"42",f0:"2026-12-06 12:30:00",f1:"open"}],[]];
        throw new Error("Unexpected query");
      },
    };
    const manifest=await exportMysqlManifest({profile,connection,attachments,now:()=>new Date("2026-12-06T12:31:00Z")});
    expect(manifest.system).toBe("source_mysql");
    expect(manifest.consistentSnapshot).toBe(true);
    expect(manifest.entities.ai_conversations[0].sourceId).toBe("42");
    expect(manifest.entities.ai_conversations[0]).not.toHaveProperty("status");
    expect(manifest.attachments).toEqual(attachments);
  });
  it("exports D1 entity mappings, invariants and migration IDs in one read batch",async()=>{
    const profile=makeProfile();
    const responseRows=[
      ...ENTITY_KEYS.map(()=>({success:true,results:[{sourceId:"42",f0:"2026-12-06 12:30:00",f1:"open"}]})),
      ...INVARIANT_KEYS.map(()=>({success:true,results:[{value:0}]})),
      {success:true,results:[{id:"0001_identity_core"},{id:"0002_auth_sessions"}]},
    ];
    const fetchImpl: typeof fetch = vi.fn(async(_url: string | URL | Request,init?: RequestInit)=>{
      const body=JSON.parse(String(init?.body));
      expect(body.batch).toHaveLength(ENTITY_KEYS.length+INVARIANT_KEYS.length+1);
      return new Response(JSON.stringify({success:true,result:responseRows}),{status:200});
    });
    const manifest=await exportD1Manifest({
      profile,attachments:verifiedAttachments,accountId:"a".repeat(32),
      databaseId:"12345678-1234-1234-1234-123456789012",apiToken:"test-token-with-minimum-length",
      fetchImpl,now:()=>new Date("2026-12-06T12:32:00Z"),
    });
    expect(manifest.system).toBe("target_d1");
    expect(manifest.migrationIds).toEqual(["0001_identity_core","0002_auth_sessions"]);
    expect(manifest.entities.hck_ticket_messages[0].semanticSha256).toMatch(/^[a-f0-9]{64}$/);
    expect(manifest.attachments[0].objectVerified).toBe(true);
    expect(fetchImpl).toHaveBeenCalledOnce();
  });
  it("fails closed on partial D1 result batches",async()=>{
    await expect(exportD1Manifest({
      profile:makeProfile(),attachments:verifiedAttachments,accountId:"a".repeat(32),
      databaseId:"12345678-1234-1234-1234-123456789012",apiToken:"test-token-with-minimum-length",
      fetchImpl:async()=>new Response(JSON.stringify({success:true,result:[]}),{status:200}),
    })).rejects.toThrow(/incomplete or failed/);
  });
  it("refuses target attachment inventories without R2 read-back verification",async()=>{
    await expect(exportD1Manifest({
      profile:makeProfile(),attachments,accountId:"a".repeat(32),
      databaseId:"12345678-1234-1234-1234-123456789012",apiToken:"test-token-with-minimum-length",
      fetchImpl:async()=>{throw new Error("must not query D1");},
    })).rejects.toThrow(/verified R2 read-back/);
  });
});
