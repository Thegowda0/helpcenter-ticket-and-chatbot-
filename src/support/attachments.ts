import type { Env } from "../env";
import { HttpError } from "../http/errors";

export const SUPPORT_ATTACHMENT_MAX_BYTES = 10 * 1024 * 1024;

export interface SupportAttachmentPolicy {
  maxFileSizeMb: number;
  allowedExtensions: string[];
}

export const DEFAULT_SUPPORT_ATTACHMENT_POLICY: SupportAttachmentPolicy = {
  maxFileSizeMb: 10,
  allowedExtensions: ["jpg", "jpeg", "png", "webp", "pdf", "zip", "doc", "docx"],
};

type AttachmentType = { mime: string; extension: string; signature: (bytes: Uint8Array) => boolean };
const TYPES_BY_EXTENSION: Record<string, AttachmentType> = {
 "jpg":{mime:"image/jpeg",extension:"jpg",signature:b=>b.length>=3&&b[0]===0xff&&b[1]===0xd8&&b[2]===0xff},
 "jpeg":{mime:"image/jpeg",extension:"jpg",signature:b=>b.length>=3&&b[0]===0xff&&b[1]===0xd8&&b[2]===0xff},
 "png":{mime:"image/png",extension:"png",signature:b=>b.length>=8&&[137,80,78,71,13,10,26,10].every((v,i)=>b[i]===v)},
 "gif":{mime:"image/gif",extension:"gif",signature:b=>b.length>=6&&new TextDecoder().decode(b.slice(0,6)).startsWith("GIF8")},
 "webp":{mime:"image/webp",extension:"webp",signature:b=>b.length>=12&&new TextDecoder().decode(b.slice(0,4))==="RIFF"&&new TextDecoder().decode(b.slice(8,12))==="WEBP"},
 "pdf":{mime:"application/pdf",extension:"pdf",signature:b=>b.length>=5&&new TextDecoder().decode(b.slice(0,5))==="%PDF-"},
 "zip":{mime:"application/zip",extension:"zip",signature:b=>b.length>=4&&b[0]===0x50&&b[1]===0x4b&&[0x03,0x05,0x07].includes(b[2])},
 "doc":{mime:"application/msword",extension:"doc",signature:b=>b.length>=8&&[0xd0,0xcf,0x11,0xe0,0xa1,0xb1,0x1a,0xe1].every((v,i)=>b[i]===v)},
 "docx":{mime:"application/vnd.openxmlformats-officedocument.wordprocessingml.document",extension:"docx",signature:b=>b.length>=4&&b[0]===0x50&&b[1]===0x4b&&[0x03,0x05,0x07].includes(b[2])},
 "txt":{mime:"text/plain",extension:"txt",signature:b=>{try{new TextDecoder("utf-8",{fatal:true}).decode(b);return !b.includes(0);}catch{return false;}}}
};
function safeFilename(value:string,mime:string){
 const type=TYPES[mime];
 const base=value.normalize("NFKC").replace(/[\/\\]/g,"_").replace(/[\u0000-\u001f\u007f]/g,"").replace(/[^A-Za-z0-9._ -]/g,"_").trim().slice(0,100);
 const stem=base.replace(/\.[^.]*$/,"").trim()||"attachment";
 return stem+"."+type.extension;
}
function hex(bytes:Uint8Array){return [...bytes].map(v=>v.toString(16).padStart(2,"0")).join("");}
export interface UploadedSupportAttachment {attachmentId:string;fileName:string;contentType:string;byteSize:number;downloadUrl:string;}
export async function uploadSupportAttachment(env:Env,input:{database:D1Database;conversationId:string;ticketId:string|null;principalId:string;file:File;policy?:SupportAttachmentPolicy},now=new Date()):Promise<UploadedSupportAttachment>{
 if(!env.SUPPORT_ATTACHMENTS)throw new HttpError(503,"attachment_storage_unavailable","Attachment storage is not configured.");
 const {file}=input;
 const policy=input.policy ?? DEFAULT_SUPPORT_ATTACHMENT_POLICY;
 const maxFileSizeMb=Math.max(1,Math.min(10,Math.floor(Number(policy.maxFileSizeMb)||10)));
 const maxBytes=Math.min(SUPPORT_ATTACHMENT_MAX_BYTES,maxFileSizeMb*1024*1024);
 if(!file||file.size<1||file.size>maxBytes)throw new HttpError(413,"attachment_size_invalid","Attachments must be between 1 byte and "+maxFileSizeMb+" MB.");
 const originalExtension=file.name.split(".").pop()?.trim().toLowerCase() ?? "";
 const allowedExtensions=Array.isArray(policy.allowedExtensions)?policy.allowedExtensions:[];
 if(!/^[a-z0-9]{1,10}$/.test(originalExtension)||!allowedExtensions.includes(originalExtension)) {
  throw new HttpError(415,"attachment_type_unsupported","This file extension is not enabled by your support team.");
 }
 const type=TYPES_BY_EXTENSION[originalExtension];
 if(!type)throw new HttpError(415,"attachment_type_unsupported","This file type is not supported by the secure attachment pipeline.");
 const bytes=new Uint8Array(await file.arrayBuffer());
 if(!type.signature(bytes))throw new HttpError(415,"attachment_content_mismatch","The file content does not match its declared file extension.");
 const attachmentId=crypto.randomUUID(),objectKey="support-attachments/"+input.principalId+"/"+attachmentId;
 const fileName=safeFilename(file.name,type.mime),createdAt=now.toISOString(),expiresAt=new Date(now.getTime()+24*60*60*1000).toISOString();
 const digest=hex(new Uint8Array(await crypto.subtle.digest("SHA-256",bytes)));
 const inserted=await input.database.prepare(`INSERT INTO support_attachments
 (attachment_id,conversation_id,ticket_id,uploaded_by_principal_id,storage_provider,object_key,original_filename,content_type,byte_size,sha256_hex,scan_status,status,expires_at,created_at)
 VALUES (?,?,?,?,'r2',?,?,?,?,?,'pending','staged',?,?)`).bind(attachmentId,input.conversationId,input.ticketId,input.principalId,objectKey,fileName,type.mime,bytes.byteLength,digest,expiresAt,createdAt).run();
 if(!inserted.success||inserted.meta.changes!==1)throw new HttpError(503,"attachment_record_failed","The attachment could not be registered.");
 try{
  await env.SUPPORT_ATTACHMENTS.put(objectKey,bytes,{httpMetadata:{contentType:type.mime,contentDisposition:'attachment; filename="' + fileName.replace(/["\\]/g,"_") + '"'},customMetadata:{attachmentId,uploadedBy:input.principalId}});
 }catch{
  await input.database.prepare("UPDATE support_attachments SET status='orphaned',scan_status='error' WHERE attachment_id=? AND status='staged'").bind(attachmentId).run();
  throw new HttpError(503,"attachment_upload_failed","The file could not be stored. Please retry.");
 }
 return {attachmentId,fileName,contentType:type.mime,byteSize:bytes.byteLength,downloadUrl:"/v1/attachments/"+attachmentId};
}
export async function readSupportAttachment(env:Env,database:D1Database,attachmentId:string){
 if(!env.SUPPORT_ATTACHMENTS)throw new HttpError(503,"attachment_storage_unavailable","Attachment storage is not configured.");
 const row=await database.prepare(`SELECT attachment_id AS attachmentId,object_key AS objectKey,original_filename AS fileName,content_type AS contentType,byte_size AS byteSize,status,scan_status AS scanStatus
 FROM support_attachments WHERE attachment_id=? LIMIT 1`).bind(attachmentId).first<{attachmentId:string;objectKey:string;fileName:string;contentType:string;byteSize:number;status:string;scanStatus:string}>();
 if(!row||row.status!=="attached")throw new HttpError(404,"attachment_not_found","The attachment was not found.");
 if(row.scanStatus==="rejected")throw new HttpError(423,"attachment_scan_rejected","This attachment was blocked by the security scanner.");
 if(row.scanStatus!=="clean")throw new HttpError(423,"attachment_scan_pending","This attachment is not available until its security review is complete.");
 const object=await env.SUPPORT_ATTACHMENTS.get(row.objectKey);
 if(!object)throw new HttpError(404,"attachment_object_missing","The attachment file is no longer available.");
 const safeName=row.fileName.replace(/["\\\r\n]/g,"_");
 return new Response(object.body,{headers:{
  "Content-Type":"application/octet-stream",
  "Content-Disposition": 'attachment; filename="' + safeName + '"',
  "Content-Length":String(row.byteSize),
  "Cache-Control":"private, no-store",
  "X-Content-Type-Options":"nosniff"
 }});
}

export async function purgeExpiredStagedAttachments(env:Env,now=new Date(),limit=100){
 if(!env.DB||!env.SUPPORT_ATTACHMENTS)return {examined:0,deleted:0,failed:0};
 const iso=now.toISOString();
 const rows=await env.DB.prepare("SELECT attachment_id AS attachmentId,object_key AS objectKey FROM support_attachments WHERE (status='staged' AND expires_at IS NOT NULL AND expires_at<=?) OR status='orphaned' ORDER BY expires_at LIMIT ?").bind(iso,Math.max(1,Math.min(500,limit))).all<{attachmentId:string;objectKey:string}>();
 if(!rows.success)throw new HttpError(503,"attachment_cleanup_unavailable","Expired attachments could not be listed.");
 const result={examined:rows.results.length,deleted:0,failed:0};
 for(const row of rows.results){
  try{
   const claimed=await env.DB.prepare("UPDATE support_attachments SET status='orphaned' WHERE attachment_id=? AND ((status='staged' AND expires_at IS NOT NULL AND expires_at<=?) OR status='orphaned')").bind(row.attachmentId,iso).run();
   if(!claimed.success)throw new Error("attachment_cleanup_claim_failed");
   if(claimed.meta.changes===0)continue;
   await env.SUPPORT_ATTACHMENTS.delete(row.objectKey);
   const updated=await env.DB.prepare("UPDATE support_attachments SET status='deleted',deleted_at=? WHERE attachment_id=? AND status='orphaned'").bind(iso,row.attachmentId).run();
   if(updated.success&&updated.meta.changes>0)result.deleted++;
   else if(!updated.success)throw new Error("attachment_cleanup_finalize_failed");
  }catch{result.failed++;}
 }
 return result;
}
