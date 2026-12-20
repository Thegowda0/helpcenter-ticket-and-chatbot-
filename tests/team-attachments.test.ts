import { describe, expect, it, vi, afterEach } from "vitest";
import { applyMigrations } from "../src/db/migrations";
import { migrations } from "../src/db/registry";
import { createTeamDirectConversation, deleteTeamMessage, getTeamConversation, sendTeamMessage } from "../src/support/team-messaging";
import {
  purgeExpiredStagedTeamAttachments, readTeamAttachment, scanPendingTeamAttachments, uploadTeamAttachment,
} from "../src/support/team-attachments";
import type { Env } from "../src/env";
import { SQLiteD1 } from "./sqlite-d1";

describe("private internal Team attachments", () => {
  let sqlite: SQLiteD1 | undefined;
  afterEach(() => sqlite?.close());

  async function setup() {
    sqlite = new SQLiteD1();
    const database = sqlite as unknown as D1Database;
    await applyMigrations(database,migrations);
    const at = new Date().toISOString();
    await sqlite.prepare(
      `INSERT INTO support_principals
        (principal_id,principal_type,status,display_name,email_normalized,created_at,updated_at)
       VALUES
        ('agent-1','agent','active','Agent One','one@example.test',?,?),
        ('agent-2','agent','active','Agent Two','two@example.test',?,?),
        ('agent-3','agent','active','Agent Three','three@example.test',?,?)`,
    ).bind(at,at,at,at,at,at).run();
    await sqlite.prepare(
      `INSERT INTO principal_roles (assignment_id,principal_id,role,granted_at)
       VALUES ('role-1','agent-1','agent',?),('role-2','agent-2','agent',?),('role-3','agent-3','agent',?)`,
    ).bind(at,at,at).run();
    const direct = await createTeamDirectConversation(database,{actorPrincipalId:"agent-1",targetPrincipalId:"agent-2"});
    const objects = new Map<string,Uint8Array>();
    const bucket = {
      put: vi.fn(async (key:string,value:Uint8Array) => { objects.set(key,new Uint8Array(value)); }),
      get: vi.fn(async (key:string) => {
        const value = objects.get(key);
        if (!value) return null;
        return {
          body: value,
          arrayBuffer: async () => value.buffer.slice(value.byteOffset,value.byteOffset+value.byteLength),
        };
      }),
      delete: vi.fn(async (key:string) => { objects.delete(key); }),
    };
    const scanner = {
      fetch: vi.fn(async (_url:string,init?:RequestInit) => {
        const digest = new Headers(init?.headers).get("X-Content-SHA256") ?? "";
        return new Response(JSON.stringify({verdict:"clean",sha256:digest}),{
          status:200,headers:{"Content-Type":"application/json"},
        });
      }),
    };
    const env = {DB:database,SUPPORT_ATTACHMENTS:bucket,ATTACHMENT_SCANNER:scanner} as unknown as Env;
    return {database,env,direct,objects,bucket,scanner};
  }

  it("keeps uploads quarantined until a digest-matched clean scan and serves only active members", async () => {
    const {database,env,direct,objects,bucket,scanner} = await setup();
    const png = Uint8Array.from([137,80,78,71,13,10,26,10,0]);
    const uploaded = await uploadTeamAttachment(env,{
      database,conversationId:direct.conversationId,principalId:"agent-1",
      file:new File([png],"../../team-map.png",{type:"image/png"}),
    });
    expect(uploaded).toMatchObject({contentType:"image/png",byteSize:9,scanStatus:"pending",status:"staged"});
    expect(bucket.put).toHaveBeenCalledOnce();
    expect(objects.size).toBe(1);
    await expect(readTeamAttachment(env,database,uploaded.attachmentId,"agent-1"))
      .rejects.toMatchObject({status:404,code:"team_attachment_not_found"});

    const sent = await sendTeamMessage(database,{
      conversationId:direct.conversationId,senderPrincipalId:"agent-1",
      body:"Please see the attached map.",clientMessageId:"team-file-message-0001",
      attachmentIds:[uploaded.attachmentId],
    });
    const beforeScan = await getTeamConversation(database,direct.conversationId,"agent-2");
    expect(beforeScan.messages[0].attachments[0]).toMatchObject({
      attachmentId:uploaded.attachmentId,fileName:".._.._team-map.png",scanStatus:"pending",available:false,downloadUrl:null,
    });
    await expect(readTeamAttachment(env,database,uploaded.attachmentId,"agent-2"))
      .rejects.toMatchObject({status:423,code:"team_attachment_scan_pending"});
    await expect(readTeamAttachment(env,database,uploaded.attachmentId,"agent-3"))
      .rejects.toMatchObject({status:404,code:"team_attachment_not_found"});

    const scan = await scanPendingTeamAttachments(env);
    expect(scan).toMatchObject({examined:1,clean:1,rejected:0,failed:0,scannerConfigured:true});
    expect(scanner.fetch).toHaveBeenCalledOnce();
    const afterScan = await getTeamConversation(database,direct.conversationId,"agent-2");
    expect(afterScan.messages[0].attachments[0]).toMatchObject({
      scanStatus:"clean",available:true,downloadUrl:"/v1/agent/team/attachments/"+uploaded.attachmentId,
    });
    const downloaded = await readTeamAttachment(env,database,uploaded.attachmentId,"agent-2");
    expect(downloaded.status).toBe(200);
    expect(new Uint8Array(await downloaded.arrayBuffer())).toEqual(png);
    expect(downloaded.headers.get("cache-control")).toBe("private, no-store");

    await deleteTeamMessage(database,{messageId:sent.messageId,actorPrincipalId:"agent-1"});
    const removed = await sqlite!.prepare("SELECT status FROM support_team_attachments WHERE attachment_id=?")
      .bind(uploaded.attachmentId).first<{status:string}>();
    expect(removed?.status).toBe("deleted");
    const cleanup = await purgeExpiredStagedTeamAttachments(env);
    expect(cleanup.deleted).toBe(1);
    expect(objects.size).toBe(0);
    await expect(readTeamAttachment(env,database,uploaded.attachmentId,"agent-2"))
      .rejects.toMatchObject({status:404,code:"team_attachment_not_found"});
  });

  it("rejects content-type spoofing and uploads from non-members", async () => {
    const {database,env,direct,bucket} = await setup();
    await expect(uploadTeamAttachment(env,{
      database,conversationId:direct.conversationId,principalId:"agent-1",
      file:new File(["not a png"],"fake.png",{type:"image/png"}),
    })).rejects.toMatchObject({status:415,code:"team_attachment_content_mismatch"});
    await expect(uploadTeamAttachment(env,{
      database,conversationId:direct.conversationId,principalId:"agent-3",
      file:new File([Uint8Array.from([137,80,78,71,13,10,26,10])],"valid.png",{type:"image/png"}),
    })).rejects.toMatchObject({status:404,code:"team_conversation_not_found"});
    expect(bucket.put).not.toHaveBeenCalled();
  });

  it("keeps a file quarantined when the scanner returns a digest mismatch", async () => {
    const {database,env,direct,objects,scanner} = await setup();
    const png = Uint8Array.from([137,80,78,71,13,10,26,10,0]);
    const uploaded = await uploadTeamAttachment(env,{
      database,conversationId:direct.conversationId,principalId:"agent-1",
      file:new File([png],"pending.png",{type:"image/png"}),
    });
    await sendTeamMessage(database,{
      conversationId:direct.conversationId,senderPrincipalId:"agent-1",
      body:"File awaiting security verification.",clientMessageId:"team-file-message-0002",
      attachmentIds:[uploaded.attachmentId],
    });
    scanner.fetch.mockImplementationOnce(async () => new Response(JSON.stringify({
      verdict:"clean",sha256:"0".repeat(64),
    }),{status:200}));
    const scan = await scanPendingTeamAttachments(env);
    expect(scan).toMatchObject({examined:1,clean:0,rejected:0,failed:1});
    const row = await sqlite!.prepare(
      "SELECT scan_status,scan_attempts,scan_last_error FROM support_team_attachments WHERE attachment_id=?",
    ).bind(uploaded.attachmentId).first<{scan_status:string;scan_attempts:number;scan_last_error:string|null}>();
    expect(row).toMatchObject({scan_status:"pending",scan_attempts:1,scan_last_error:"team_attachment_scanner_invalid_verdict"});
    await expect(readTeamAttachment(env,database,uploaded.attachmentId,"agent-2"))
      .rejects.toMatchObject({status:423,code:"team_attachment_scan_pending"});
    expect(objects.size).toBe(1);
  });
});
