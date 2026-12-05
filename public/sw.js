"use strict";
function safeLocalPath(value){if(typeof value!=="string"||!value.startsWith("/")||value.startsWith("//"))return "/";try{const parsed=new URL(value,self.location.origin);if(parsed.origin!==self.location.origin)return "/";return parsed.pathname+parsed.search+parsed.hash;}catch{return "/";}}
self.addEventListener("push",event=>{
 let payload={};try{payload=event.data?event.data.json():{};}catch{}
 event.waitUntil((async()=>{
  const windows=await self.clients.matchAll({type:"window",includeUncontrolled:true});
  if(windows.length){const acknowledgements=await Promise.all(windows.map(client=>new Promise(resolve=>{const channel=new MessageChannel();let settled=false;const finish=value=>{if(settled)return;settled=true;resolve(value&&typeof value==="object"?value:{});};channel.port1.onmessage=message=>finish(message.data);client.postMessage({type:"hc-push-active",payload},[channel.port2]);setTimeout(()=>finish({}),250);})));if(acknowledgements.some(result=>result.handled===true))return;}
  const title=typeof payload.title==="string"?payload.title:"HelpCenter";
  const options={body:typeof payload.body==="string"?payload.body:"You have a new support update.",tag:typeof payload.tag==="string"?payload.tag:"helpcenter-update",renotify:false,data:{url:safeLocalPath(payload.url)}};
  if(self.Notification&&self.Notification.permission!=="granted")return;
  try{await self.registration.showNotification(title,options);}catch(error){console.warn("HelpCenter push notification could not be displayed",error);}
 })());
});
self.addEventListener("pushsubscriptionchange",event=>{
 event.waitUntil((async()=>{
  const windows=await self.clients.matchAll({type:"window",includeUncontrolled:true});
  const subscription=event.newSubscription?.toJSON?.()||null;
  for(const client of windows)client.postMessage({type:"hc-push-subscription-changed",subscription});
 })());
});
self.addEventListener("notificationclick",event=>{
 event.notification.close();
 const target=new URL(safeLocalPath(event.notification.data?.url),self.location.origin).href;
 event.waitUntil((async()=>{
  const windows=await self.clients.matchAll({type:"window",includeUncontrolled:true});
  for(const client of windows){let sameOrigin=false;try{sameOrigin=new URL(client.url).origin===self.location.origin;}catch{}if(sameOrigin){await client.focus();if("navigate"in client)await client.navigate(target);return;}}
  await self.clients.openWindow(target);
 })());
});
