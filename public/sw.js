"use strict";
self.addEventListener("push",event=>{
 let payload={};try{payload=event.data?event.data.json():{};}catch{}
 event.waitUntil((async()=>{
  const windows=await self.clients.matchAll({type:"window",includeUncontrolled:true});
  const focused=windows.filter(client=>client.focused&&client.visibilityState==="visible");
  if(focused.length){const acknowledgements=await Promise.all(focused.map(client=>new Promise(resolve=>{const channel=new MessageChannel();let settled=false;const finish=value=>{if(settled)return;settled=true;resolve(value);};channel.port1.onmessage=message=>finish(message.data?.handled===true);client.postMessage({type:"hc-push-active",payload},[channel.port2]);setTimeout(()=>finish(false),250);})));if(acknowledgements.some(Boolean))return;}
  const title=typeof payload.title==="string"?payload.title:"HelpCenter";
  const options={body:typeof payload.body==="string"?payload.body:"You have a new support update.",tag:typeof payload.tag==="string"?payload.tag:"helpcenter-update",renotify:false,data:{url:typeof payload.url==="string"&&payload.url.startsWith("/")?payload.url:"/"}};
  await self.registration.showNotification(title,options);
 })());
});
self.addEventListener("notificationclick",event=>{
 event.notification.close();
 const target=new URL(event.notification.data?.url||"/",self.location.origin).href;
 event.waitUntil((async()=>{
  const windows=await self.clients.matchAll({type:"window",includeUncontrolled:true});
  for(const client of windows){if(client.url.startsWith(self.location.origin)){await client.focus();if("navigate"in client)await client.navigate(target);return;}}
  await self.clients.openWindow(target);
 })());
});
