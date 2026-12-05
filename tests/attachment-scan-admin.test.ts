import { afterEach, describe, expect, it } from "vitest";
import { applyMigrations } from "../src/db/migrations";
import { migrations } from "../src/db/registry";
import { getSupportAttachmentScanSummary, rescanSupportAttachment } from "../src/support/attachment-scan-admin";
import { handleRequest } from "../src/app";
import { SQLiteD1 } from "./sqlite-d1";

describe("attachment scan operations", () => {
  let sqlite: SQLiteD1 | undefined;
  afterEach(() => sqlite?.close());

  async function setup() {
    sqlite = new SQLiteD1();
    const db = sqlite as unknown as D1Database;
    await applyMigrations(db, migrations);
    const at = "2026-12-06T10:00:00.000Z";
    await sqlite.prepare("INSERT INTO support_principals(principal_id,principal_type,status,created_at,updated_at) VALUES ('customer','customer','active',?,?),('admin','admin','active',?,?)").bind(at,at,at,at).run();
    await sqlite.prepare("INSERT INTO principal_roles(assignment_id,principal_id,role,granted_at) VALUES ('customer-role','customer','customer',?),('admin-role','admin','admin',?)").bind(at,at).run();
    await sqlite.prepare("INSERT INTO support_conversations(conversation_id,principal_id,conversation_type,status,title,created_at,updated_at) VALUES ('conv','customer','human','active','Support',?,?)").bind(at,at).run();
    return { db, at };
  }

  async function addAttachment(db: D1Database, input: {
    id: string; scanStatus: string; createdAt?: string; attempts?: number;
    nextAttemptAt?: string | null; lastError?: string | null;
  }) {
    const at = input.createdAt ?? "2026-12-06T10:00:00.000Z";
    await db.prepare(`INSERT INTO support_attachments
      (attachment_id,conversation_id,uploaded_by_principal_id,storage_provider,object_key,
       original_filename,content_type,byte_size,sha256_hex,scan_status,status,
       scan_attempts,scan_next_attempt_at,scan_last_error,created_at)
      VALUES (?,'conv','customer','r2',?,?, 'image/png',9,? ,?,'attached',?,?,?,?)`)
      .bind(input.id,"support-attachments/customer/"+input.id,input.id+".png","0".repeat(64),
        input.scanStatus,input.attempts??0,input.nextAttemptAt??null,input.lastError??null,at).run();
  }

  async function createSession(db: D1Database, principalId: string) {
    const token = (principalId === "admin" ? "A" : "C").repeat(43);
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
    const tokenHash = Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2,"0")).join("");
    await db.prepare("INSERT INTO support_sessions(session_id,token_hash,principal_id,issued_at,expires_at,revoked_at,last_seen_at) VALUES (?,?,?,1790000000,2000000000,NULL,1790000000)")
      .bind("session-"+principalId,tokenHash,principalId).run();
    return token;
  }

  it("reports quarantine totals, due/backoff split, oldest pending and bounded retry diagnostics", async () => {
    const { db } = await setup();
    await addAttachment(db,{id:"due",scanStatus:"pending",createdAt:"2026-12-06T08:00:00.000Z",attempts:2,nextAttemptAt:"2026-12-06T11:59:00.000Z",lastError:"gateway_timeout"});
    await addAttachment(db,{id:"backoff",scanStatus:"pending",createdAt:"2026-12-06T09:00:00.000Z",attempts:1,nextAttemptAt:"2026-12-06T12:30:00.000Z",lastError:"scanner_unavailable"});
    await addAttachment(db,{id:"clean",scanStatus:"clean"});
    await addAttachment(db,{id:"rejected",scanStatus:"rejected"});
    await addAttachment(db,{id:"error",scanStatus:"error"});
    await db.prepare("INSERT INTO support_attachment_scan_events(event_id,attachment_id,attempt_number,outcome,error_code,scanner_sha256,created_at) VALUES ('evt-fail','due',2,'failed','gateway_timeout',NULL,'2026-12-06T11:59:00.000Z'),('evt-reject','rejected',1,'rejected',NULL,?,'2026-12-06T10:01:00.000Z')")
      .bind("a".repeat(64)).run();
    await db.prepare("INSERT INTO support_audit_events(audit_event_id,actor_principal_id,target_type,target_id,action,details_json,created_at) VALUES ('evt-requeue','admin','support_attachment','rejected','attachment.scan_requeued','{}','2026-12-06T10:02:00.000Z')").run();
    const result = await getSupportAttachmentScanSummary(db,{now:new Date("2026-12-06T12:00:00.000Z"),limit:1});
    expect(result.counts).toMatchObject({pending:2,pendingDue:1,pendingBackoff:1,clean:1,rejected:1,error:1,total:5});
    expect(result.oldestPendingAt).toBe("2026-12-06T08:00:00.000Z");
    expect(result.recentFailures).toHaveLength(1);
    expect(result.recentFailures[0]).toMatchObject({attachmentId:"due",scanStatus:"pending",scanAttempts:2,lastError:"gateway_timeout"});
    expect(result.recentEvents).toHaveLength(1);
    expect(result.recentEvents[0]).toMatchObject({attachmentId:"due",outcome:"failed",attemptNumber:2,errorCode:"gateway_timeout"});
    const allFailures = await getSupportAttachmentScanSummary(db,{now:new Date("2026-12-06T12:00:00.000Z"),limit:10});
    expect(allFailures.recentFailures).toHaveLength(3);
    expect(allFailures.recentEvents).toHaveLength(3);
    expect(allFailures.recentEvents).toEqual(expect.arrayContaining([
      expect.objectContaining({attachmentId:"rejected",outcome:"rejected",attemptNumber:1}),
      expect.objectContaining({attachmentId:"rejected",outcome:"requeued",actorPrincipalId:"admin"}),
      expect.objectContaining({attachmentId:"due",outcome:"failed",attemptNumber:2}),
    ]));
    expect(allFailures.recentFailures).toEqual(expect.arrayContaining([
      expect.objectContaining({attachmentId:"rejected",scanStatus:"rejected"}),
      expect.objectContaining({attachmentId:"due",scanStatus:"pending"}),
      expect.objectContaining({attachmentId:"backoff",scanStatus:"pending"}),
    ]));
  });

  it("requeues a rejected attachment into quarantine and audits the operator action", async () => {
    const { db } = await setup();
    await addAttachment(db,{id:"rejected",scanStatus:"rejected",attempts:4,lastError:"malware_signature"});
    const now = new Date("2026-12-06T12:00:00.000Z");
    const result = await rescanSupportAttachment(db,{attachmentId:"rejected",actorPrincipalId:"admin",now});
    expect(result).toMatchObject({attachmentId:"rejected",scanStatus:"pending",queuedAt:now.toISOString()});
    const row = await db.prepare("SELECT scan_status,scan_attempts,scan_next_attempt_at,scan_last_error FROM support_attachments WHERE attachment_id='rejected'")
      .first<{scan_status:string;scan_attempts:number;scan_next_attempt_at:string|null;scan_last_error:string|null}>();
    expect(row).toEqual({scan_status:"pending",scan_attempts:0,scan_next_attempt_at:null,scan_last_error:null});
    const audit = await db.prepare("SELECT actor_principal_id,action,target_type,target_id FROM support_audit_events WHERE target_id='rejected'").first<Record<string,string>>();
    expect(audit).toMatchObject({actor_principal_id:"admin",action:"attachment.scan_requeued",target_type:"support_attachment",target_id:"rejected"});
  });

  it("does not steal an active scan lease or allow a redundant requeue", async () => {
    const { db } = await setup();
    await addAttachment(db,{id:"leased",scanStatus:"pending",attempts:2,lastError:"gateway_timeout",nextAttemptAt:"2026-12-06T13:00:00.000Z"});
    await db.prepare("INSERT INTO support_attachment_scan_leases(attachment_id,lease_token,lease_expires_at,created_at) VALUES ('leased','scanner-lease','2026-12-06T12:05:00.000Z','2026-12-06T11:59:00.000Z')").run();
    await expect(rescanSupportAttachment(db,{attachmentId:"leased",actorPrincipalId:"admin",now:new Date("2026-12-06T12:00:00.000Z")}))
      .rejects.toMatchObject({status:409,code:"attachment_scan_in_progress"});
    await db.prepare("DELETE FROM support_attachment_scan_leases WHERE attachment_id='leased'").run();
    await rescanSupportAttachment(db,{attachmentId:"leased",actorPrincipalId:"admin",now:new Date("2026-12-06T12:00:00.000Z")});
    await expect(rescanSupportAttachment(db,{attachmentId:"leased",actorPrincipalId:"admin",now:new Date("2026-12-06T12:00:00.000Z")}))
      .rejects.toMatchObject({status:409,code:"attachment_scan_already_queued"});
  });

  it("records only one audit event when two administrators race to rescan the same attachment", async () => {
    const { db } = await setup();
    await addAttachment(db,{id:"race",scanStatus:"pending",attempts:2,lastError:"gateway_timeout",nextAttemptAt:"2026-12-06T12:30:00.000Z"});
    const now = new Date("2026-12-06T12:00:00.000Z");
    const results = await Promise.allSettled([
      rescanSupportAttachment(db,{attachmentId:"race",actorPrincipalId:"admin",now}),
      rescanSupportAttachment(db,{attachmentId:"race",actorPrincipalId:"admin",now}),
    ]);
    expect(results.filter(result=>result.status==="fulfilled")).toHaveLength(1);
    expect(results.filter(result=>result.status==="rejected")).toHaveLength(1);
    const audit = await db.prepare("SELECT COUNT(*) AS total FROM support_audit_events WHERE target_type='support_attachment' AND target_id='race' AND action='attachment.scan_requeued'")
      .first<{total:number}>();
    expect(audit?.total).toBe(1);
    const row = await db.prepare("SELECT scan_status,scan_attempts FROM support_attachments WHERE attachment_id='race'")
      .first<{scan_status:string;scan_attempts:number}>();
    expect(row).toEqual({scan_status:"pending",scan_attempts:0});
  });

  it("exposes scan diagnostics only to supervisors and administrators", async () => {
    const { db } = await setup();
    await addAttachment(db,{id:"pending",scanStatus:"pending"});
    const adminToken = await createSession(db,"admin");
    const customerToken = await createSession(db,"customer");
    const adminResponse = await handleRequest(new Request("https://support.test/v1/admin/attachment-scans",{
      headers:{authorization:"Bearer "+adminToken},
    }),{DB:db} as never);
    expect(adminResponse?.status).toBe(200);
    expect(await adminResponse?.json()).toMatchObject({data:{counts:{pending:1,total:1},scannerConfigured:false}});
    const configuredResponse = await handleRequest(new Request("https://support.test/v1/admin/attachment-scans",{
      headers:{authorization:"Bearer "+adminToken},
    }),{DB:db,ATTACHMENT_SCANNER:{fetch:async()=>new Response(null,{status:200})}} as never);
    expect(await configuredResponse?.json()).toMatchObject({data:{scannerConfigured:true}});
    const customerResponse = await handleRequest(new Request("https://support.test/v1/admin/attachment-scans",{
      headers:{authorization:"Bearer "+customerToken},
    }),{DB:db} as never);
    expect(customerResponse?.status).toBe(403);
  });

  it("requires an elevated session for manual rescan and returns an accepted result", async () => {
    const { db } = await setup();
    await addAttachment(db,{id:"rejected",scanStatus:"rejected",attempts:3,lastError:"malware_signature"});
    const adminToken = await createSession(db,"admin");
    const response = await handleRequest(new Request("https://support.test/v1/admin/attachments/rejected/rescan",{
      method:"POST",headers:{authorization:"Bearer "+adminToken},
    }),{DB:db} as never);
    expect(response?.status).toBe(202);
    expect(await response?.json()).toMatchObject({data:{attachmentId:"rejected",scanStatus:"pending"}});
  });
});
