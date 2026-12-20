import type { Env } from "../env";
interface Recipient { principal_id:string; }
interface PushRow {event_id:string;subscription_id:string;principal_id:string;endpoint:string;p256dh:string;auth_secret:string;principal_type:string;is_guest:number;event_type:string;payload_json:string;ticket_id:string|null;ticket_number:string|null;message_content:string|null;message_visibility:string|null;live_chat_id:string|null;guest_ai_conversation_id:string|null;attempts:number;}
const MAX_ATTEMPTS=10;
class PushResponseError extends Error { constructor(readonly status:number){super("Push service HTTP "+status);} get retryable(){return this.status===408||this.status===425||this.status===429||this.status>=500;} }
const enc=new TextEncoder();
const buffer=(bytes:Uint8Array):ArrayBuffer=>Uint8Array.from(bytes).buffer;
const b64=(b:Uint8Array)=>btoa(String.fromCharCode(...b)).replace(/\+/g,"-").replace(/\//g,"_").replace(/=+$/,"");
const unb64=(s:string)=>Uint8Array.from(atob(s.replace(/-/g,"+").replace(/_/g,"/")+"=".repeat((4-s.length%4)%4)),c=>c.charCodeAt(0));
const join=(...parts:Uint8Array[])=>{const out=new Uint8Array(parts.reduce((n,p)=>n+p.length,0));let i=0;for(const p of parts){out.set(p,i);i+=p.length;}return out;};
async function mac(key:Uint8Array,data:Uint8Array){const k=await crypto.subtle.importKey("raw",buffer(key),{name:"HMAC",hash:"SHA-256"},false,["sign"]);return new Uint8Array(await crypto.subtle.sign("HMAC",k,buffer(data)));}
async function expand(prk:Uint8Array,info:Uint8Array,len:number){let prev=new Uint8Array(),out=new Uint8Array();for(let i=1;out.length<len;i++){prev=await mac(prk,join(prev,info,new Uint8Array([i])));out=join(out,prev);}return out.slice(0,len);}
async function encrypt(row:PushRow,body:string){
 const ua=unb64(row.p256dh),auth=unb64(row.auth_secret);if(ua.length!==65||ua[0]!==4||auth.length<16)throw Error("Invalid push encryption keys");
 const user=await crypto.subtle.importKey("raw",buffer(ua),{name:"ECDH",namedCurve:"P-256"},false,[]);
 const pair=await crypto.subtle.generateKey({name:"ECDH",namedCurve:"P-256"},true,["deriveBits"]);
 const server=new Uint8Array(await crypto.subtle.exportKey("raw",pair.publicKey));
 const secret=new Uint8Array(await crypto.subtle.deriveBits({name:"ECDH",public:user},pair.privateKey,256));
 const ikm=await expand(await mac(auth,secret),join(enc.encode("WebPush: info\0"),ua,server),32);
 const salt=crypto.getRandomValues(new Uint8Array(16)),prk=await mac(salt,ikm);
 const cek=await expand(prk,enc.encode("Content-Encoding: aes128gcm\0"),16);
 const nonce=await expand(prk,enc.encode("Content-Encoding: nonce\0"),12);
 const key=await crypto.subtle.importKey("raw",buffer(cek),{name:"AES-GCM"},false,["encrypt"]);
 const cipher=new Uint8Array(await crypto.subtle.encrypt({name:"AES-GCM",iv:buffer(nonce),tagLength:128},key,buffer(join(enc.encode(body),new Uint8Array([2])))));
 return join(salt,new Uint8Array([0,0,16,0,server.length]),server,cipher);
}
async function authorization(endpoint:string,env:Env){
 const pub=unb64(env.WEB_PUSH_VAPID_PUBLIC_KEY??""),priv=unb64(env.WEB_PUSH_VAPID_PRIVATE_KEY??"");
 if(pub.length!==65||pub[0]!==4||priv.length!==32)throw Error("VAPID key configuration is invalid");
 const jwk={kty:"EC",crv:"P-256",x:b64(pub.slice(1,33)),y:b64(pub.slice(33)),d:b64(priv),ext:true,key_ops:["sign"]};
 const key=await crypto.subtle.importKey("jwk",jwk,{name:"ECDSA",namedCurve:"P-256"},false,["sign"]);
 const json=(v:unknown)=>b64(enc.encode(JSON.stringify(v)));
 const unsigned=json({typ:"JWT",alg:"ES256"})+"."+json({aud:new URL(endpoint).origin,exp:Math.floor(Date.now()/1000)+43200,sub:env.WEB_PUSH_SUBJECT??"mailto:support@example.invalid"});
 const sig=new Uint8Array(await crypto.subtle.sign({name:"ECDSA",hash:"SHA-256"},key,buffer(enc.encode(unsigned))));
 return "vapid t="+unsigned+"."+b64(sig)+", k="+env.WEB_PUSH_VAPID_PUBLIC_KEY;
}
async function send(env:Env,row:PushRow,fetcher:typeof fetch){
 const teamMessage=row.event_type==="team.message.created";
 const teamPayload=JSON.parse(row.payload_json||"{}") as Record<string,unknown>;
 const teamConversationId=typeof teamPayload.team_conversation_id==="string"?teamPayload.team_conversation_id:"";
 const teamMessageId=typeof teamPayload.message_id==="string"?teamPayload.message_id:"";
 const message=row.event_type==="message.created",customer=row.principal_type==="customer";
 const title=teamMessage?"New HelpCenter Team message":message?(customer?(row.live_chat_id?"New message in your live chat":"New reply from support"):"New customer message"):
  row.event_type==="live_chat.accepted"&&customer?"A support agent has connected":
  row.event_type==="live_chat.transferred"&&customer?"Your live chat was transferred":
  row.event_type==="live_chat.ended"&&customer?"Your live chat has ended":
  row.event_type==="live_chat.expired"&&customer?"Your live chat request expired":"HelpCenter support update";
 const body=teamMessage?"A colleague posted in one of your Team conversations.":message?"You have a new message in your support conversation.":
  row.event_type==="ticket.assigned"?"A support ticket has been assigned to you.":
  row.event_type==="live_chat.requested"?"A customer is waiting for live support.":
  row.event_type==="live_chat.transferred"?(customer?"Another support agent is now handling your chat.":"A live chat has been transferred to you."):
  row.event_type==="live_chat.accepted"&&customer?"A support agent has joined your live chat.":
  row.event_type==="live_chat.ended"&&customer?"Your live support conversation has ended.":
  row.event_type==="live_chat.expired"&&customer?"We could not connect you to an agent before the waiting limit.":"You have a new support update.";
 const liveChatId=row.live_chat_id||String(teamPayload.live_chat_id||"");
 const waitingQuery=row.event_type==="live_chat.requested"?"&queue=waiting":"";
 const teamUrl=teamConversationId?"/agent/team.html?conversation="+encodeURIComponent(teamConversationId)+(teamMessageId?"&messageId="+encodeURIComponent(teamMessageId):""):"";
 const url=teamUrl||(row.is_guest&&row.guest_ai_conversation_id?"/knowledge.html?hc-ai-open="+encodeURIComponent(row.guest_ai_conversation_id):row.ticket_id?(customer?"/?ticket=":"/agent.html?ticket=")+encodeURIComponent(row.ticket_id):liveChatId?(customer?"/?liveChat=":"/agent.html?chat=")+encodeURIComponent(liveChatId)+(customer?"":waitingQuery):(customer?"/":"/agent.html"));
 const payload=await encrypt(row,JSON.stringify({title,body,tag:row.event_id,url,eventType:row.event_type,recipientPrincipalId:row.principal_id}));
 // Bound provider requests well inside the 2-minute delivery lease.
 const response=await fetcher(row.endpoint,{method:"POST",redirect:"manual",signal:AbortSignal.timeout(15000),headers:{Authorization:await authorization(row.endpoint,env),"Content-Encoding":"aes128gcm","Content-Type":"application/octet-stream","TTL":"86400","Urgency":"high"},body:payload});
 if(response.status===404||response.status===410)return false;
 if(response.status<200||response.status>=300)throw new PushResponseError(response.status);
 return true;
}
export async function enqueueWebPushDeliveries(db:D1Database,eventId:string,recipients:Recipient[],now:string){
 const ids=[...new Set(recipients.map(r=>r.principal_id))];if(!ids.length)return;
 const eventTypes=["message.created","team.message.created","ticket.created","ticket.assigned","ticket.closed","ticket.reopened","ticket.archived","live_chat.requested","live_chat.accepted","live_chat.transferred","live_chat.ended","live_chat.declined","live_chat.expired","ticket.sla_escalated","ticket.sla_escalation_level"];
 const result=await db.prepare(`INSERT OR IGNORE INTO support_web_push_deliveries(event_id,subscription_id,principal_id,status,attempts,available_at)
 SELECT ?,subscription_id,principal_id,'pending',0,? FROM support_push_subscriptions
 WHERE revoked_at IS NULL AND (expiration_time IS NULL OR expiration_time>?) AND principal_id IN (${ids.map(()=>"?").join(",")})
 AND principal_id <> COALESCE((SELECT sender_principal_id FROM support_messages WHERE message_id=(SELECT json_extract(payload_json,'$.message_id') FROM support_outbox WHERE event_id=?)), '')
 AND NOT (principal_id IN (SELECT principal_id FROM support_principals WHERE principal_type='customer') AND (SELECT event_type FROM support_outbox WHERE event_id=?)='ticket.created')
 AND principal_id <> COALESCE((SELECT json_extract(payload_json,'$.agent_principal_id') FROM support_outbox WHERE event_id=? AND event_type='live_chat.accepted'),'')
 AND principal_id <> COALESCE((SELECT CASE event_type
   WHEN 'live_chat.declined' THEN json_extract(payload_json,'$.declined_by_principal_id')
   WHEN 'live_chat.transferred' THEN json_extract(payload_json,'$.transferred_by_principal_id')
   WHEN 'live_chat.ended' THEN json_extract(payload_json,'$.ended_by_principal_id')
   WHEN 'ticket.assigned' THEN json_extract(payload_json,'$.actor_principal_id')
   WHEN 'ticket.closed' THEN json_extract(payload_json,'$.closed_by_principal_id')
   WHEN 'ticket.reopened' THEN json_extract(payload_json,'$.reopened_by_principal_id')
   WHEN 'ticket.archived' THEN json_extract(payload_json,'$.archived_by_principal_id')
   ELSE NULL END FROM support_outbox WHERE event_id=?),'')
 AND NOT EXISTS (
   SELECT 1 FROM support_outbox o
   JOIN support_messages m ON m.message_id=json_extract(o.payload_json,'$.message_id')
   WHERE o.event_id=? AND o.event_type='message.created' AND m.visibility<>'public'
     AND support_push_subscriptions.principal_id IN (SELECT customer_principal.principal_id FROM support_principals AS customer_principal WHERE customer_principal.principal_type='customer')
 )
 AND (
   (SELECT event_type FROM support_outbox WHERE event_id=?)<>'team.message.created'
   OR COALESCE((SELECT settings.desktop_alerts_enabled FROM support_team_notification_settings settings
     WHERE settings.principal_id=support_push_subscriptions.principal_id),1)=1
 )
 AND (SELECT event_type FROM support_outbox WHERE event_id=?) IN (${eventTypes.map(()=>'?').join(',')})`)
 .bind(eventId,now,Date.parse(now),...ids,eventId,eventId,eventId,eventId,eventId,eventId,eventId,...eventTypes).run();
 if(!result.success)throw Error("Could not enqueue Web Push deliveries");
}
export async function flushWebPushDeliveries(env:Env,options:{now?:Date;fetcher?:typeof fetch;limit?:number}={}){
 if(!env.DB||!env.WEB_PUSH_VAPID_PUBLIC_KEY||!env.WEB_PUSH_VAPID_PRIVATE_KEY||!env.WEB_PUSH_SUBJECT)return {processed:0,delivered:0,retried:0,expired:0,failed:0};
 const now=options.now??new Date(),iso=now.toISOString(),limit=Math.max(1,Math.min(100,options.limit??30));
 const leaseOwner=crypto.randomUUID(),leaseUntil=new Date(now.getTime()+120000).toISOString();
 const claimed=await env.DB.prepare(`UPDATE support_web_push_deliveries SET lease_owner=?,lease_expires_at=?
 WHERE rowid IN (SELECT rowid FROM support_web_push_deliveries WHERE status='pending' AND available_at<=?
 AND (lease_owner IS NULL OR lease_expires_at<=?) ORDER BY available_at LIMIT ?) RETURNING event_id,subscription_id`)
 .bind(leaseOwner,leaseUntil,iso,iso,limit).all<{event_id:string;subscription_id:string}>();
 if(!claimed.success)throw Error("Could not claim Web Push deliveries");
 if(!claimed.results.length)return {processed:0,delivered:0,retried:0,expired:0,failed:0};
 const orphaned=await env.DB.prepare(`UPDATE support_web_push_deliveries
 SET status='dead',last_error='Push subscription is unavailable',lease_owner=NULL,lease_expires_at=NULL
 WHERE lease_owner=? AND status='pending' AND NOT EXISTS (
  SELECT 1 FROM support_push_subscriptions s WHERE s.subscription_id=support_web_push_deliveries.subscription_id
   AND s.principal_id=support_web_push_deliveries.principal_id
   AND s.revoked_at IS NULL AND (s.expiration_time IS NULL OR s.expiration_time>?)
   AND EXISTS (SELECT 1 FROM support_principals p WHERE p.principal_id=support_web_push_deliveries.principal_id AND p.status='active')
 )`).bind(leaseOwner,Date.parse(iso)).run();
 if(!orphaned.success)throw Error("Could not close deliveries with unavailable subscriptions");
 const rows=await env.DB.prepare(`SELECT d.event_id,d.subscription_id,d.principal_id,d.attempts,s.endpoint,s.p256dh,s.auth_secret,p.principal_type,
 EXISTS(SELECT 1 FROM support_guest_identities gi WHERE gi.principal_id=d.principal_id) AS is_guest,
 o.event_type,o.payload_json,t.ticket_id,t.ticket_number,m.content AS message_content,m.visibility AS message_visibility,
 lc.live_chat_id AS live_chat_id,COALESCE(lc.origin_ai_conversation_id,t.origin_ai_conversation_id) AS guest_ai_conversation_id
 FROM support_web_push_deliveries d JOIN support_push_subscriptions s ON s.subscription_id=d.subscription_id AND s.principal_id=d.principal_id
 JOIN support_principals p ON p.principal_id=d.principal_id AND p.status='active' JOIN support_outbox o ON o.event_id=d.event_id
 LEFT JOIN support_tickets t ON (t.ticket_id=o.aggregate_id OR t.human_conversation_id=o.aggregate_id OR t.ticket_id=json_extract(o.payload_json,'$.ticket_id'))
 LEFT JOIN support_messages m ON m.message_id=json_extract(o.payload_json,'$.message_id')
 LEFT JOIN support_live_chat_requests lc ON lc.conversation_id=COALESCE(t.human_conversation_id,json_extract(o.payload_json,'$.conversation_id'),CASE WHEN o.aggregate_type='conversation' THEN o.aggregate_id END)
 WHERE d.lease_owner=? AND d.status='pending' AND s.revoked_at IS NULL AND (s.expiration_time IS NULL OR s.expiration_time>?) ORDER BY d.available_at`).bind(leaseOwner,Date.parse(iso)).all<PushRow>();
 if(!rows.success)throw Error("Could not load claimed Web Push deliveries");
 const stats={processed:claimed.results.length,delivered:0,retried:0,expired:orphaned.meta.changes??0,failed:0};
 for(const row of rows.results){try{
  if(row.message_visibility==="internal"&&row.principal_type==="customer"){
   await env.DB.prepare("UPDATE support_web_push_deliveries SET status='dead',last_error='Internal messages are not customer-visible',lease_owner=NULL,lease_expires_at=NULL WHERE event_id=? AND subscription_id=? AND status='pending' AND lease_owner=?").bind(row.event_id,row.subscription_id,leaseOwner).run();
   stats.failed++;continue;
  }
  const ok=await send(env,row,options.fetcher??fetch);
  if(!ok){
   await env.DB.prepare("UPDATE support_push_subscriptions SET revoked_at=?,updated_at=? WHERE subscription_id=?").bind(iso,iso,row.subscription_id).run();
   await env.DB.prepare("UPDATE support_web_push_deliveries SET status='dead',last_error='Push subscription expired',lease_owner=NULL,lease_expires_at=NULL WHERE event_id=? AND subscription_id=? AND lease_owner=?").bind(row.event_id,row.subscription_id,leaseOwner).run();
   stats.expired++;continue;
  }
  await env.DB.prepare("UPDATE support_web_push_deliveries SET status='delivered',delivered_at=?,last_error=NULL,lease_owner=NULL,lease_expires_at=NULL WHERE event_id=? AND subscription_id=? AND status='pending' AND lease_owner=?").bind(iso,row.event_id,row.subscription_id,leaseOwner).run();
  await env.DB.prepare("UPDATE support_push_subscriptions SET last_success_at=?,failure_count=0 WHERE subscription_id=?").bind(iso,row.subscription_id).run();stats.delivered++;
 }catch(error){
  const attempts=row.attempts+1,permanent=error instanceof PushResponseError&&!error.retryable,dead=permanent||attempts>=MAX_ATTEMPTS,delay=Math.min(3600,10*2**Math.min(attempts-1,8));
  await env.DB.prepare("UPDATE support_web_push_deliveries SET attempts=?,status=?,available_at=?,last_error=?,lease_owner=NULL,lease_expires_at=NULL WHERE event_id=? AND subscription_id=? AND status='pending' AND lease_owner=?")
   .bind(attempts,dead?"dead":"pending",new Date(now.getTime()+delay*1000).toISOString(),(error instanceof Error?error.message:"Push delivery failed").slice(0,300),row.event_id,row.subscription_id,leaseOwner).run();
  await env.DB.prepare("UPDATE support_push_subscriptions SET failure_count=failure_count+1 WHERE subscription_id=?").bind(row.subscription_id).run();if(dead)stats.failed++;else stats.retried++;
 }}
 return stats;
}
