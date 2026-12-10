import { describe,expect,it,vi } from "vitest";
import { migrations } from "../src/db/registry";
import { applyMigrations } from "../src/db/migrations";
import { readSupportAttachment,uploadSupportAttachment,purgeExpiredStagedAttachments } from "../src/support/attachments";
import { scanPendingSupportAttachments } from "../src/support/attachment-scanner";
import type { Env } from "../src/env";
import { SQLiteD1 } from "./sqlite-d1";

describe("private support attachments",()=>{
 it("validates file signatures and stores a private staged R2 object",async()=>{
  const sqlite=new SQLiteD1();const db=sqlite as unknown as D1Database;await applyMigrations(db,migrations);
  const at="2026-12-05T12:00:00.000Z";
  await sqlite.prepare("INSERT INTO support_principals(principal_id,principal_type,status,created_at,updated_at) VALUES ('customer','customer','active',?,?)").bind(at,at).run();
  await sqlite.prepare("INSERT INTO support_conversations(conversation_id,principal_id,conversation_type,status,title,created_at,updated_at) VALUES ('conv','customer','human','active','Support',?,?)").bind(at,at).run();
  const objects=new Map<string,Uint8Array>();
  const bucket={put:vi.fn(async(key:string,value:Uint8Array)=>{objects.set(key,value);}),delete:vi.fn(async(key:string)=>{objects.delete(key);})};
  const env={DB:db,SUPPORT_ATTACHMENTS:bucket} as unknown as Env;
  const png=new File([Uint8Array.from([137,80,78,71,13,10,26,10,0])],"../../invoice.png",{type:"image/png"});
  const uploaded=await uploadSupportAttachment(env,{database:db,conversationId:"conv",ticketId:null,principalId:"customer",file:png},new Date(at));
  expect(uploaded.fileName).toBe(".._.._invoice.png");
  expect(uploaded.byteSize).toBe(9);
  expect(bucket.put).toHaveBeenCalledOnce();
  const row=await sqlite.prepare("SELECT status,scan_status,object_key FROM support_attachments WHERE attachment_id=?").bind(uploaded.attachmentId).first<{status:string;scan_status:string;object_key:string}>();
  expect(row?.status).toBe("staged");
  expect(row?.scan_status).toBe("pending");
  await sqlite.prepare("UPDATE support_attachments SET status='attached' WHERE attachment_id=?").bind(uploaded.attachmentId).run();
  await expect(readSupportAttachment(env,db,uploaded.attachmentId)).rejects.toMatchObject({status:423,code:"attachment_scan_pending"});
  await expect(uploadSupportAttachment(env,{database:db,conversationId:"conv",ticketId:null,principalId:"customer",file:new File(["<svg/>"],"bad.svg",{type:"image/svg+xml"})},new Date(at))).rejects.toMatchObject({status:415});
  sqlite.close();
 });

 it("supports the original HCK default ZIP and Word document extensions with content-signature checks",async()=>{
  const sqlite=new SQLiteD1();const db=sqlite as unknown as D1Database;await applyMigrations(db,migrations);
  const at="2026-12-05T12:00:00.000Z";
  await sqlite.prepare("INSERT INTO support_principals(principal_id,principal_type,status,created_at,updated_at) VALUES ('customer','customer','active',?,?)").bind(at,at).run();
  await sqlite.prepare("INSERT INTO support_conversations(conversation_id,principal_id,conversation_type,status,title,created_at,updated_at) VALUES ('conv','customer','human','active','Support',?,?)").bind(at,at).run();
  const bucket={put:vi.fn(async()=>{})};
  const env={DB:db,SUPPORT_ATTACHMENTS:bucket} as unknown as Env;
  const zip=Uint8Array.from([0x50,0x4b,0x03,0x04,0,0,0,0]);
  const doc=Uint8Array.from([0xd0,0xcf,0x11,0xe0,0xa1,0xb1,0x1a,0xe1]);
  const docx=Uint8Array.from([0x50,0x4b,0x03,0x04,0,0,0,0]);
  const zipUpload=await uploadSupportAttachment(env,{database:db,conversationId:"conv",ticketId:null,principalId:"customer",file:new File([zip],"archive.zip",{type:"application/zip"})},new Date(at));
  const docUpload=await uploadSupportAttachment(env,{database:db,conversationId:"conv",ticketId:null,principalId:"customer",file:new File([doc],"legacy.doc",{type:"application/msword"})},new Date(at));
  const docxUpload=await uploadSupportAttachment(env,{database:db,conversationId:"conv",ticketId:null,principalId:"customer",file:new File([docx],"modern.docx",{type:"application/vnd.openxmlformats-officedocument.wordprocessingml.document"})},new Date(at));
  expect([zipUpload.contentType,docUpload.contentType,docxUpload.contentType]).toEqual([
    "application/zip","application/msword","application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  ]);
  await expect(uploadSupportAttachment(env,{database:db,conversationId:"conv",ticketId:null,principalId:"customer",file:new File([Uint8Array.from([71,73,70,56,57,97])],"still.gif",{type:"image/gif"})},new Date(at)))
    .rejects.toMatchObject({status:415,code:"attachment_type_unsupported"});
  await expect(uploadSupportAttachment(env,{database:db,conversationId:"conv",ticketId:null,principalId:"customer",file:new File([new Uint8Array(1024*1024+1)],"large.pdf",{type:"application/pdf"}),policy:{maxFileSizeMb:1,allowedExtensions:["pdf"]}},new Date(at)))
    .rejects.toMatchObject({status:413,code:"attachment_size_invalid"});
  sqlite.close();
 });

 it("supports an extension only when the current WordPress policy enables it",async()=>{
  const sqlite=new SQLiteD1();const db=sqlite as unknown as D1Database;await applyMigrations(db,migrations);
  const at="2026-12-05T12:00:00.000Z";
  await sqlite.prepare("INSERT INTO support_principals(principal_id,principal_type,status,created_at,updated_at) VALUES ('customer','customer','active',?,?)").bind(at,at).run();
  await sqlite.prepare("INSERT INTO support_conversations(conversation_id,principal_id,conversation_type,status,title,created_at,updated_at) VALUES ('conv','customer','human','active','Support',?,?)").bind(at,at).run();
  const bucket={put:vi.fn(async()=>{})};
  const env={DB:db,SUPPORT_ATTACHMENTS:bucket} as unknown as Env;
  const gif=Uint8Array.from([71,73,70,56,57,97,0]);
  await expect(uploadSupportAttachment(env,{database:db,conversationId:"conv",ticketId:null,principalId:"customer",file:new File([gif],"allowed.gif",{type:"image/gif"}),policy:{maxFileSizeMb:10,allowedExtensions:["gif"]}},new Date(at)))
    .resolves.toMatchObject({contentType:"image/gif",fileName:"allowed.gif"});
  sqlite.close();
 });

 it("only clears quarantine after an explicit clean scanner verdict",async()=>{
  const sqlite=new SQLiteD1();const db=sqlite as unknown as D1Database;await applyMigrations(db,migrations);
  const at="2026-12-05T12:00:00.000Z";
  await sqlite.prepare("INSERT INTO support_principals(principal_id,principal_type,status,created_at,updated_at) VALUES ('customer','customer','active',?,?)").bind(at,at).run();
  await sqlite.prepare("INSERT INTO support_conversations(conversation_id,principal_id,conversation_type,status,title,created_at,updated_at) VALUES ('conv','customer','human','active','Support',?,?)").bind(at,at).run();
  const bytes=Uint8Array.from([137,80,78,71,13,10,26,10,0]);
  const objects=new Map<string,Uint8Array>();
  const bucket={put:vi.fn(async(key:string,value:Uint8Array)=>{objects.set(key,value);}),get:vi.fn(async(key:string)=>{const value=objects.get(key);return value?{arrayBuffer:async()=>value.buffer.slice(value.byteOffset,value.byteOffset+value.byteLength)}:null;})};
  const scanner={fetch:vi.fn(async(_url: string,init?: RequestInit)=>new Response(JSON.stringify({verdict:"clean",sha256:new Headers(init?.headers).get("X-Content-SHA256")}),{status:200,headers:{"Content-Type":"application/json"}}))};
  const env={DB:db,SUPPORT_ATTACHMENTS:bucket,ATTACHMENT_SCANNER:scanner} as unknown as Env;
  const uploaded=await uploadSupportAttachment(env,{database:db,conversationId:"conv",ticketId:null,principalId:"customer",file:new File([bytes],"proof.png",{type:"image/png"})},new Date(at));
  const result=await scanPendingSupportAttachments(env);
  expect(result.clean).toBe(1);
  const row=await sqlite.prepare("SELECT scan_status FROM support_attachments WHERE attachment_id=?").bind(uploaded.attachmentId).first<{scan_status:string}>();
  expect(row?.scan_status).toBe("clean");
  const scanEvent=await sqlite.prepare("SELECT attempt_number,outcome,error_code,scanner_sha256 FROM support_attachment_scan_events WHERE attachment_id=?").bind(uploaded.attachmentId).first<Record<string,unknown>>();
  expect(scanEvent).toMatchObject({attempt_number:1,outcome:"clean",error_code:null});
  expect(scanEvent?.scanner_sha256).toMatch(/^[a-f0-9]{64}$/);
  expect(scanner.fetch).toHaveBeenCalledOnce();
  sqlite.close();
 });

 it("deletes expired staged R2 objects without touching attached records",async()=>{
  const sqlite=new SQLiteD1();const db=sqlite as unknown as D1Database;await applyMigrations(db,migrations);
  const at="2026-12-05T12:00:00.000Z";
  await sqlite.prepare("INSERT INTO support_principals(principal_id,principal_type,status,created_at,updated_at) VALUES ('customer','customer','active',?,?)").bind(at,at).run();
  await sqlite.prepare("INSERT INTO support_conversations(conversation_id,principal_id,conversation_type,status,title,created_at,updated_at) VALUES ('conv','customer','human','active','Support',?,?)").bind(at,at).run();
  const objects=new Map<string,Uint8Array>();
  const bucket={put:vi.fn(async(key:string,value:Uint8Array)=>{objects.set(key,value);}),delete:vi.fn(async(key:string)=>{objects.delete(key);})};
  const env={DB:db,SUPPORT_ATTACHMENTS:bucket} as unknown as Env;
  const png=new File([Uint8Array.from([137,80,78,71,13,10,26,10,0])],"proof.png",{type:"image/png"});
  const uploaded=await uploadSupportAttachment(env,{database:db,conversationId:"conv",ticketId:null,principalId:"customer",file:png},new Date(at));
  const result=await purgeExpiredStagedAttachments(env,new Date("2026-12-07T13:00:00.000Z"));
  expect(result.deleted).toBe(1);
  expect(objects.size).toBe(0);
  const row=await sqlite.prepare("SELECT status FROM support_attachments WHERE attachment_id=?").bind(uploaded.attachmentId).first<{status:string}>();
  expect(row?.status).toBe("deleted");
  sqlite.close();
 });
 it("keeps rejected attachments quarantined and blocks downloads",async()=>{
  const sqlite=new SQLiteD1();const db=sqlite as unknown as D1Database;await applyMigrations(db,migrations);
  const at="2026-12-05T12:00:00.000Z";
  await sqlite.prepare("INSERT INTO support_principals(principal_id,principal_type,status,created_at,updated_at) VALUES ('customer','customer','active',?,?)").bind(at,at).run();
  await sqlite.prepare("INSERT INTO support_conversations(conversation_id,principal_id,conversation_type,status,title,created_at,updated_at) VALUES ('conv','customer','human','active','Support',?,?)").bind(at,at).run();
  const bytes=Uint8Array.from([137,80,78,71,13,10,26,10,0]);const objects=new Map<string,Uint8Array>();
  const bucket={put:vi.fn(async(key:string,value:Uint8Array)=>{objects.set(key,value);}),get:vi.fn(async(key:string)=>{const value=objects.get(key);return value?{arrayBuffer:async()=>value.buffer.slice(value.byteOffset,value.byteOffset+value.byteLength)}:null;})};
  const scanner={fetch:vi.fn(async(_url:string,init?:RequestInit)=>new Response(JSON.stringify({verdict:"rejected",sha256:new Headers(init?.headers).get("X-Content-SHA256")}),{status:200}))};
  const env={DB:db,SUPPORT_ATTACHMENTS:bucket,ATTACHMENT_SCANNER:scanner} as unknown as Env;
  const uploaded=await uploadSupportAttachment(env,{database:db,conversationId:"conv",ticketId:null,principalId:"customer",file:new File([bytes],"unsafe.png",{type:"image/png"})},new Date(at));
  await sqlite.prepare("UPDATE support_attachments SET status='attached' WHERE attachment_id=?").bind(uploaded.attachmentId).run();
  const result=await scanPendingSupportAttachments(env);
  expect(result.rejected).toBe(1);
  const row=await sqlite.prepare("SELECT scan_status FROM support_attachments WHERE attachment_id=?").bind(uploaded.attachmentId).first<{scan_status:string}>();
  expect(row?.scan_status).toBe("rejected");
  const scanEvent=await sqlite.prepare("SELECT attempt_number,outcome,error_code FROM support_attachment_scan_events WHERE attachment_id=?").bind(uploaded.attachmentId).first<Record<string,unknown>>();
  expect(scanEvent).toMatchObject({attempt_number:1,outcome:"rejected",error_code:null});
  await expect(readSupportAttachment(env,db,uploaded.attachmentId)).rejects.toMatchObject({status:423,code:"attachment_scan_rejected"});
  sqlite.close();
 });

 it("backs off repeated scanner failures while keeping downloads quarantined",async()=>{
  const sqlite=new SQLiteD1();const db=sqlite as unknown as D1Database;await applyMigrations(db,migrations);
  const at="2026-12-05T12:00:00.000Z";
  await sqlite.prepare("INSERT INTO support_principals(principal_id,principal_type,status,created_at,updated_at) VALUES ('customer','customer','active',?,?)").bind(at,at).run();
  await sqlite.prepare("INSERT INTO support_conversations(conversation_id,principal_id,conversation_type,status,title,created_at,updated_at) VALUES ('conv','customer','human','active','Support',?,?)").bind(at,at).run();
  const bytes=Uint8Array.from([137,80,78,71,13,10,26,10,0]);const objects=new Map<string,Uint8Array>();
  const bucket={put:vi.fn(async(key:string,value:Uint8Array)=>{objects.set(key,value);}),get:vi.fn(async(key:string)=>{const value=objects.get(key);return value?{arrayBuffer:async()=>value.buffer.slice(value.byteOffset,value.byteOffset+value.byteLength)}:null;})};
  const scanner={fetch:vi.fn(async()=>new Response(JSON.stringify({verdict:"clean",sha256:"0".repeat(64)}),{status:200}))};
  const env={DB:db,SUPPORT_ATTACHMENTS:bucket,ATTACHMENT_SCANNER:scanner} as unknown as Env;
  const uploaded=await uploadSupportAttachment(env,{database:db,conversationId:"conv",ticketId:null,principalId:"customer",file:new File([bytes],"pending.png",{type:"image/png"})},new Date(at));
  const scanNow=new Date();
  const first=await scanPendingSupportAttachments(env,10,scanNow);
  expect(first.failed).toBe(1);
  const firstState=await sqlite.prepare("SELECT scan_status,scan_attempts,scan_next_attempt_at,scan_last_error FROM support_attachments WHERE attachment_id=?").bind(uploaded.attachmentId).first<{scan_status:string;scan_attempts:number;scan_next_attempt_at:string;scan_last_error:string}>();
  expect(firstState).toMatchObject({scan_status:"pending",scan_attempts:1,scan_last_error:"attachment_scanner_invalid_verdict"});
  expect(Date.parse(firstState!.scan_next_attempt_at)).toBe(scanNow.getTime()+30_000);

  const beforeDue=await scanPendingSupportAttachments(env,10,new Date(scanNow.getTime()+29_000));
  expect(beforeDue.examined).toBe(0);
  expect(scanner.fetch).toHaveBeenCalledOnce();

  scanner.fetch.mockImplementationOnce(async()=>{throw new Error("gateway_timeout");});
  const second=await scanPendingSupportAttachments(env,10,new Date(scanNow.getTime()+30_000));
  expect(second.failed).toBe(1);
  const secondState=await sqlite.prepare("SELECT scan_status,scan_attempts,scan_next_attempt_at,scan_last_error FROM support_attachments WHERE attachment_id=?").bind(uploaded.attachmentId).first<{scan_status:string;scan_attempts:number;scan_next_attempt_at:string;scan_last_error:string}>();
  expect(secondState).toMatchObject({scan_status:"pending",scan_attempts:2,scan_last_error:"gateway_timeout"});
  expect(Date.parse(secondState!.scan_next_attempt_at)).toBe(scanNow.getTime()+90_000);
  const scanEvents=await sqlite.prepare("SELECT attempt_number,outcome,error_code FROM support_attachment_scan_events WHERE attachment_id=? ORDER BY attempt_number ASC").bind(uploaded.attachmentId).all<{attempt_number:number;outcome:string;error_code:string}>();
  expect(scanEvents.results).toEqual([
    {attempt_number:1,outcome:"failed",error_code:"attachment_scanner_invalid_verdict"},
    {attempt_number:2,outcome:"failed",error_code:"gateway_timeout"},
  ]);

  await sqlite.prepare("UPDATE support_attachments SET status='attached' WHERE attachment_id=?").bind(uploaded.attachmentId).run();
  await expect(readSupportAttachment(env,db,uploaded.attachmentId)).rejects.toMatchObject({status:423,code:"attachment_scan_pending"});
  sqlite.close();
 });

 it("uses an atomic lease so concurrent scheduled runs scan an attachment only once",async()=>{
  const sqlite=new SQLiteD1();const db=sqlite as unknown as D1Database;await applyMigrations(db,migrations);
  const at="2026-12-05T12:00:00.000Z";
  await sqlite.prepare("INSERT INTO support_principals(principal_id,principal_type,status,created_at,updated_at) VALUES ('customer','customer','active',?,?)").bind(at,at).run();
  await sqlite.prepare("INSERT INTO support_conversations(conversation_id,principal_id,conversation_type,status,title,created_at,updated_at) VALUES ('conv','customer','human','active','Support',?,?)").bind(at,at).run();
  const bytes=Uint8Array.from([137,80,78,71,13,10,26,10,0]);const objects=new Map<string,Uint8Array>();
  const bucket={put:vi.fn(async(key:string,value:Uint8Array)=>{objects.set(key,value);}),get:vi.fn(async(key:string)=>{const value=objects.get(key);return value?{arrayBuffer:async()=>value.buffer.slice(value.byteOffset,value.byteOffset+value.byteLength)}:null;})};
  let finishScan:(response:Response)=>void=()=>{};
  let scannerStarted:()=>void=()=>{};
  const started=new Promise<void>(resolve=>{scannerStarted=resolve;});
  const scanner={fetch:vi.fn(async()=>{scannerStarted();return new Promise<Response>(resolve=>{finishScan=resolve;});})};
  const env={DB:db,SUPPORT_ATTACHMENTS:bucket,ATTACHMENT_SCANNER:scanner} as unknown as Env;
  const uploaded=await uploadSupportAttachment(env,{database:db,conversationId:"conv",ticketId:null,principalId:"customer",file:new File([bytes],"concurrent.png",{type:"image/png"})},new Date(at));
  const scanNow=new Date();
  const firstPromise=scanPendingSupportAttachments(env,10,scanNow);
  await started;
  const second=await scanPendingSupportAttachments(env,10,scanNow);
  expect(second.examined).toBe(0);
  expect(scanner.fetch).toHaveBeenCalledOnce();
  finishScan(new Response(JSON.stringify({verdict:"clean",sha256:(await sqlite.prepare("SELECT sha256_hex FROM support_attachments WHERE attachment_id=?").bind(uploaded.attachmentId).first<{sha256_hex:string}>())?.sha256_hex}),{status:200}));
  const first=await firstPromise;
  expect(first.clean).toBe(1);
  const row=await sqlite.prepare("SELECT scan_status FROM support_attachments WHERE attachment_id=?").bind(uploaded.attachmentId).first<{scan_status:string}>();
  expect(row?.scan_status).toBe("clean");
  sqlite.close();
 });

 it("reclaims an expired scan lease but does not steal a live lease",async()=>{
  const sqlite=new SQLiteD1();const db=sqlite as unknown as D1Database;await applyMigrations(db,migrations);
  const at="2026-12-05T12:00:00.000Z";
  await sqlite.prepare("INSERT INTO support_principals(principal_id,principal_type,status,created_at,updated_at) VALUES ('customer','customer','active',?,?)").bind(at,at).run();
  await sqlite.prepare("INSERT INTO support_conversations(conversation_id,principal_id,conversation_type,status,title,created_at,updated_at) VALUES ('conv','customer','human','active','Support',?,?)").bind(at,at).run();
  const bytes=Uint8Array.from([137,80,78,71,13,10,26,10,0]);const objects=new Map<string,Uint8Array>();
  const bucket={put:vi.fn(async(key:string,value:Uint8Array)=>{objects.set(key,value);}),get:vi.fn(async(key:string)=>{const value=objects.get(key);return value?{arrayBuffer:async()=>value.buffer.slice(value.byteOffset,value.byteOffset+value.byteLength)}:null;})};
  const scanner={fetch:vi.fn(async(_url:string,init?:RequestInit)=>new Response(JSON.stringify({verdict:"clean",sha256:new Headers(init?.headers).get("X-Content-SHA256")}),{status:200}))};
  const env={DB:db,SUPPORT_ATTACHMENTS:bucket,ATTACHMENT_SCANNER:scanner} as unknown as Env;
  const uploaded=await uploadSupportAttachment(env,{database:db,conversationId:"conv",ticketId:null,principalId:"customer",file:new File([bytes],"lease.png",{type:"image/png"})},new Date(at));
  const scanNow=new Date();
  const liveExpiry=new Date(scanNow.getTime()+2*60*1000).toISOString();
  await sqlite.prepare("INSERT INTO support_attachment_scan_leases(attachment_id,lease_token,lease_expires_at,created_at) VALUES (?,?,?,?)").bind(uploaded.attachmentId,"live-lease",liveExpiry,at).run();
  const blocked=await scanPendingSupportAttachments(env,10,scanNow);
  expect(blocked.examined).toBe(0);
  expect(scanner.fetch).not.toHaveBeenCalled();
  await sqlite.prepare("UPDATE support_attachment_scan_leases SET lease_expires_at=? WHERE attachment_id=?").bind(new Date(scanNow.getTime()-60*1000).toISOString(),uploaded.attachmentId).run();
  const recovered=await scanPendingSupportAttachments(env,10,scanNow);
  expect(recovered.clean).toBe(1);
  expect(scanner.fetch).toHaveBeenCalledOnce();
  sqlite.close();
 });

 it("does not scan an R2 object whose bytes no longer match the stored digest",async()=>{
  const sqlite=new SQLiteD1();const db=sqlite as unknown as D1Database;await applyMigrations(db,migrations);
  const at="2026-12-05T12:00:00.000Z";
  await sqlite.prepare("INSERT INTO support_principals(principal_id,principal_type,status,created_at,updated_at) VALUES ('customer','customer','active',?,?)").bind(at,at).run();
  await sqlite.prepare("INSERT INTO support_conversations(conversation_id,principal_id,conversation_type,status,title,created_at,updated_at) VALUES ('conv','customer','human','active','Support',?,?)").bind(at,at).run();
  const bytes=Uint8Array.from([137,80,78,71,13,10,26,10,0]);const altered=Uint8Array.from([137,80,78,71,13,10,26,10,1]);const objects=new Map<string,Uint8Array>();
  const bucket={put:vi.fn(async(key:string,value:Uint8Array)=>{objects.set(key,value);}),get:vi.fn(async(key:string)=>{const value=objects.get(key);return value?{arrayBuffer:async()=>value.buffer.slice(value.byteOffset,value.byteOffset+value.byteLength)}:null;})};
  const scanner={fetch:vi.fn(async()=>new Response(JSON.stringify({verdict:"clean",sha256:"0".repeat(64)}),{status:200}))};
  const env={DB:db,SUPPORT_ATTACHMENTS:bucket,ATTACHMENT_SCANNER:scanner} as unknown as Env;
  const uploaded=await uploadSupportAttachment(env,{database:db,conversationId:"conv",ticketId:null,principalId:"customer",file:new File([bytes],"tampered.png",{type:"image/png"})},new Date(at));
  const objectKey=(await sqlite.prepare("SELECT object_key FROM support_attachments WHERE attachment_id=?").bind(uploaded.attachmentId).first<{object_key:string}>())!.object_key;
  objects.set(objectKey,altered);
  await sqlite.prepare("UPDATE support_attachments SET status='attached' WHERE attachment_id=?").bind(uploaded.attachmentId).run();
  const result=await scanPendingSupportAttachments(env);
  expect(result.failed).toBe(1);
  expect(scanner.fetch).not.toHaveBeenCalled();
  const row=await sqlite.prepare("SELECT scan_status FROM support_attachments WHERE attachment_id=?").bind(uploaded.attachmentId).first<{scan_status:string}>();
  expect(row?.scan_status).toBe("pending");
  await expect(readSupportAttachment(env,db,uploaded.attachmentId)).rejects.toMatchObject({status:423,code:"attachment_scan_pending"});
  sqlite.close();
 });

 it("skips a leased oldest attachment so newer pending files are not starved",async()=>{
  const sqlite=new SQLiteD1();const db=sqlite as unknown as D1Database;await applyMigrations(db,migrations);
  const at="2026-12-05T12:00:00.000Z";
  await sqlite.prepare("INSERT INTO support_principals(principal_id,principal_type,status,created_at,updated_at) VALUES ('customer','customer','active',?,?)").bind(at,at).run();
  await sqlite.prepare("INSERT INTO support_conversations(conversation_id,principal_id,conversation_type,status,title,created_at,updated_at) VALUES ('conv','customer','human','active','Support',?,?)").bind(at,at).run();
  const bytes=Uint8Array.from([137,80,78,71,13,10,26,10,0]);const objects=new Map<string,Uint8Array>();
  const bucket={put:vi.fn(async(key:string,value:Uint8Array)=>{objects.set(key,value);}),get:vi.fn(async(key:string)=>{const value=objects.get(key);return value?{arrayBuffer:async()=>value.buffer.slice(value.byteOffset,value.byteOffset+value.byteLength)}:null;})};
  const scanner={fetch:vi.fn(async(_url:string,init?:RequestInit)=>new Response(JSON.stringify({verdict:"clean",sha256:new Headers(init?.headers).get("X-Content-SHA256")}),{status:200}))};
  const env={DB:db,SUPPORT_ATTACHMENTS:bucket,ATTACHMENT_SCANNER:scanner} as unknown as Env;
  const oldest=await uploadSupportAttachment(env,{database:db,conversationId:"conv",ticketId:null,principalId:"customer",file:new File([bytes],"oldest.png",{type:"image/png"})},new Date(at));
  const newer=await uploadSupportAttachment(env,{database:db,conversationId:"conv",ticketId:null,principalId:"customer",file:new File([bytes],"newer.png",{type:"image/png"})},new Date(at));
  await sqlite.prepare("UPDATE support_attachments SET created_at=? WHERE attachment_id=?").bind("2026-12-05T11:58:00.000Z",oldest.attachmentId).run();
  await sqlite.prepare("UPDATE support_attachments SET created_at=? WHERE attachment_id=?").bind("2026-12-05T11:59:00.000Z",newer.attachmentId).run();
  const scanNow=new Date();
  await sqlite.prepare("INSERT INTO support_attachment_scan_leases(attachment_id,lease_token,lease_expires_at,created_at) VALUES (?,?,?,?)").bind(oldest.attachmentId,"worker-owning-oldest",new Date(scanNow.getTime()+2*60*1000).toISOString(),new Date(scanNow.getTime()-60*1000).toISOString()).run();
  const result=await scanPendingSupportAttachments(env,1,scanNow);
  expect(result).toMatchObject({examined:1,clean:1,rejected:0,failed:0,scannerConfigured:true});
  expect(scanner.fetch).toHaveBeenCalledOnce();
  expect(new Headers(scanner.fetch.mock.calls[0]?.[1]?.headers).get("X-Attachment-Id")).toBe(newer.attachmentId);
  const states=await sqlite.prepare("SELECT attachment_id,scan_status FROM support_attachments ORDER BY created_at ASC").all<{attachment_id:string;scan_status:string}>();
  expect(states.results).toEqual([
   {attachment_id:oldest.attachmentId,scan_status:"pending"},
   {attachment_id:newer.attachmentId,scan_status:"clean"},
  ]);
  sqlite.close();
 });
 
 it("reports an unconfigured scanner without releasing any attachment",async()=>{
  const result=await scanPendingSupportAttachments({} as Env);
  expect(result).toEqual({examined:0,clean:0,rejected:0,failed:0,scannerConfigured:false});
 });

});
