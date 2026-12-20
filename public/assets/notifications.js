(() => {
"use strict";
const bootstrap=window.__HC_AGENT_BOOTSTRAP__||window.__HC_BOOTSTRAP__||{};
const hasSession=Boolean(bootstrap.principalId);
const fingerprintSource=String(bootstrap.principalId||"");
const sessionSignalKey="hc_support_session_ended_v1";
const notificationScope=encodeURIComponent(String(bootstrap.principalId||"anonymous"));
const pushDisabledKey="hc_push_disabled_v1:"+notificationScope;
const soundPreferenceKey="hc_notification_sound_v2:"+notificationScope;
const sessionFingerprint=(()=>{
 let h=2166136261;
 for(let i=0;i<fingerprintSource.length;i++){h^=fingerprintSource.charCodeAt(i);h=Math.imul(h,16777619);}
 return (h>>>0).toString(36);
})();
function storageGet(key){try{return window.localStorage?.getItem(key)??null;}catch{return null;}}
function storageSet(key,value){try{window.localStorage?.setItem(key,value);return true;}catch{return false;}}
function storageRemove(key){try{window.localStorage?.removeItem(key);return true;}catch{return false;}}
let sessionEndAnnounced=false;
function announceSessionEnd(){
 if(sessionEndAnnounced)return;
 sessionEndAnnounced=true;
 const signal={principalId:bootstrap.principalId||"",fingerprint:sessionFingerprint,at:Date.now()};
 storageSet(sessionSignalKey,JSON.stringify(signal));
 if(channel)channel.postMessage({type:"session-ended",...signal});
 window.dispatchEvent(new Event("hc:session-expired"));
}
function receiveSessionEnd(signal){
 if(!signal||signal.principalId!==(bootstrap.principalId||"")||signal.fingerprint!==sessionFingerprint)return;
 sessionEndAnnounced=true;
 window.dispatchEvent(new Event("hc:session-expired"));
}
window.addEventListener("storage",event=>{
 if(event.key===sessionSignalKey&&event.newValue){try{receiveSessionEnd(JSON.parse(event.newValue));}catch{}}
});
let audioContext=null,soundEnabled=storageGet(soundPreferenceKey)!=="off";
let pushDisabled=storageGet(pushDisabledKey)==="1";
let teamNotificationPreferences={notifyMode:"all",desktopAlertsEnabled:true,soundAlertsEnabled:true};
let teamNotificationSettingsPromise=Promise.resolve();
function setTeamNotificationPreferences(value,broadcast=true){
 if(!value||typeof value!=="object")return;
 teamNotificationPreferences={
  notifyMode:["all","mentions","off"].includes(value.notifyMode)?value.notifyMode:"all",
  desktopAlertsEnabled:value.desktopAlertsEnabled!==false,
  soundAlertsEnabled:value.soundAlertsEnabled!==false
 };
 if(broadcast&&channel)channel.postMessage({type:"team-notification-settings",settings:teamNotificationPreferences});
}

const seenKey="hc_support_notification_seen_v2:"+notificationScope;
function loadSeen(){
 try{
  const value=JSON.parse(storageGet(seenKey)||"[]");
  return new Set(Array.isArray(value)?value.filter(x=>typeof x==="string").slice(-500):[]);
 }catch{return new Set();}
}
const seen=loadSeen(),tabId=crypto.randomUUID?crypto.randomUUID():String(Math.random());
function markSeen(id){
 if(!id)return;
 seen.add(id);
 while(seen.size>500)seen.delete(seen.values().next().value);
 storageSet(seenKey,JSON.stringify([...seen]));
}
const candidateSets=new Map();
let channel=null;
try{
 if(typeof BroadcastChannel==="function"){
  channel=new BroadcastChannel("hc-support-notifications:"+notificationScope);
 }
}catch{channel=null;}
window.addEventListener("storage",event=>{
 if(event.key===seenKey){for(const id of loadSeen())seen.add(id);}
 if(event.key===soundPreferenceKey&&event.newValue!==null)soundEnabled=event.newValue!=="off";
 if(event.key===pushDisabledKey)pushDisabled=event.newValue==="1";
});
if(channel)channel.addEventListener("message",event=>{
 const message=event.data||{};
 if(message.type==="session-ended"){receiveSessionEnd(message);return;}
 if(message.type==="done"&&typeof message.id==="string"){markSeen(message.id);return;}
 if(message.type==="push-setting"&&typeof message.disabled==="boolean"){
  pushDisabled=message.disabled;
  return;
 }
 if(message.type==="sound-setting"&&typeof message.enabled==="boolean"){
  soundEnabled=message.enabled;
  return;
 }
 if(message.type==="team-notification-settings"){
  setTeamNotificationPreferences(message.settings,false);
  return;
 }
 if(message.type==="candidate"&&typeof message.id==="string"&&typeof message.tabId==="string"){
  let set=candidateSets.get(message.id);
  if(!set){set=new Map();candidateSets.set(message.id,set);}
  set.set(message.tabId,Boolean(message.focused));
 }
});
async function api(path,options={}){const r=await fetch(path,{...options,credentials:"same-origin",headers:{"Content-Type":"application/json",...(options.headers||{})}});const b=await r.json().catch(()=>({}));if(r.status===401){announceSessionEnd();throw new Error("Your support session has expired. Please sign in again.");}if(!r.ok)throw new Error(b.message||b.error||"Notification request failed");return b.data;}
if(hasSession&&bootstrap.principalType!=="customer"){
 teamNotificationSettingsPromise=api("/v1/agent/team/notification-settings")
  .then(setTeamNotificationPreferences).catch(()=>{});
}
function playSound(force=false){if(!force&&!soundEnabled)return;const Audio=window.AudioContext||window.webkitAudioContext;if(!Audio)return;try{audioContext ||= new Audio();if(audioContext.state==="suspended")audioContext.resume().catch(()=>{});const now=audioContext.currentTime;[660,880].forEach((frequency,i)=>{const o=audioContext.createOscillator(),g=audioContext.createGain(),start=now+i*.17;o.type="sine";o.frequency.value=frequency;g.gain.setValueAtTime(.0001,start);g.gain.exponentialRampToValueAtTime(.13,start+.025);g.gain.exponentialRampToValueAtTime(.0001,start+.15);o.connect(g);g.connect(audioContext.destination);o.start(start);o.stop(start+.16);});}catch{}}
async function deliver(event,id){
 const type=String(event.eventType||""),data=event.data||{};
 const teamMessage=type==="team.message.created";
 if(teamMessage)await teamNotificationSettingsPromise;
 if(type==="message.created"&&data.senderPrincipalId===bootstrap.principalId)return false;
 if(typeof data.actorPrincipalId==="string"&&data.actorPrincipalId===bootstrap.principalId)return false;
 if(type==="live_chat.accepted"&&(data.agentPrincipalId||data.agent_principal_id)===bootstrap.principalId)return false;
 const important=type==="message.created"||teamMessage||["ticket.created","ticket.assigned","ticket.closed","ticket.reopened","ticket.archived","live_chat.requested","live_chat.accepted","live_chat.transferred","live_chat.ended","live_chat.declined","live_chat.expired","ticket.sla_escalated","ticket.sla_escalation_level"].includes(type);
 if(!important)return false;
 const background=document.hidden||!document.hasFocus();
 const liveChatId=typeof data.liveChatId==="string"?data.liveChatId:typeof data.live_chat_id==="string"?data.live_chat_id:"";
 const teamConversationId=typeof data.teamConversationId==="string"?data.teamConversationId:"";
 const requestedUrl=typeof event.url==="string"&&event.url.startsWith("/")&&!event.url.startsWith("//")?event.url:
  teamMessage&&teamConversationId?"/agent/team.html?conversation="+encodeURIComponent(teamConversationId):
  bootstrap.principalType==="customer"&&liveChatId?"/?liveChat="+encodeURIComponent(liveChatId):bootstrap.principalType==="customer"?"/":"/agent.html";
 if(teamMessage){if(teamNotificationPreferences.soundAlertsEnabled)playSound(true);}
 else playSound();
 if(background){
  if(teamMessage&&!teamNotificationPreferences.desktopAlertsEnabled)return true;
  if(!("Notification"in window)||Notification.permission!=="granted")return false;
  const title=teamMessage?"New HelpCenter Team message":type==="message.created"?(location.pathname.includes("agent")?"New customer message":liveChatId?"New message in your live chat":"New reply from support"):type==="live_chat.accepted"?"A support agent has connected":type==="live_chat.transferred"?"Your live chat was transferred":type==="live_chat.ended"?"Your live chat has ended":type==="live_chat.expired"?"Your live chat request expired":"HelpCenter update";
  const body=teamMessage?"A colleague posted in one of your Team conversations.":type==="message.created"?"A new message has arrived in your support conversation.":type==="live_chat.accepted"?"A support agent has joined your live chat.":type==="live_chat.transferred"?"Another support agent is now handling your chat.":type==="live_chat.ended"?"Your live support conversation has ended.":type==="live_chat.expired"?"We could not connect you to an agent before the waiting limit.":"A support update needs your attention.";
  try{
   if("serviceWorker"in navigator){const registration=await navigator.serviceWorker.ready;await registration.showNotification(title,{body,tag:id||type,renotify:false,data:{url:requestedUrl}});}
   else new Notification(title,{body,tag:id||type,renotify:false});
   return true;
  }catch{return false;}
 }
 // The foreground workspace is visible and will render the event in its conversation or inbox.
 return true;
}
const pendingNotifications=new Map();
async function notify(event){
 if(!event||typeof event!=="object")return false;
 const id=typeof event.eventId==="string"?event.eventId:"";
 if(!id)return deliver(event,"");
 if(seen.has(id)||loadSeen().has(id))return true;
 if(pendingNotifications.has(id))return pendingNotifications.get(id);
 if(!channel){const handled=await deliver(event,id);if(handled)markSeen(id);return handled;}
 const candidates=candidateSets.get(id)||new Map();
 candidates.set(tabId,!document.hidden&&document.hasFocus());
 candidateSets.set(id,candidates);
 let resolveResult;
 const result=new Promise(resolve=>{resolveResult=resolve;});
 pendingNotifications.set(id,result);
 channel.postMessage({type:"candidate",id,tabId,focused:!document.hidden&&document.hasFocus()});
 setTimeout(async()=>{
  const winner=[...candidates.entries()].sort((a,b)=>Number(b[1])-Number(a[1])||a[0].localeCompare(b[0]))[0];
  const handled=Boolean(winner&&winner[0]===tabId&&await deliver(event,id));
  if(handled){markSeen(id);channel.postMessage({type:"done",id});}
  candidateSets.delete(id);
  pendingNotifications.delete(id);
  resolveResult(handled);
 },120);
 return result;
}
function decodeKey(value){const padded=value+"=".repeat((4-value.length%4)%4),raw=atob(padded.replace(/-/g,"+").replace(/_/g,"/"));return Uint8Array.from(raw,c=>c.charCodeAt(0));}
async function revokeCurrentSubscription(){if(!("serviceWorker"in navigator)||!hasSession)return false;const registration=await navigator.serviceWorker.getRegistration("/");const subscription=await registration?.pushManager.getSubscription();if(!subscription)return false;await api("/v1/push/subscriptions",{method:"DELETE",body:JSON.stringify({endpoint:subscription.endpoint})});await subscription.unsubscribe();return true;}
async function registerPushSubscriptionPayload(subscription){
 if(sessionEndAnnounced||!hasSession||!("Notification"in window)||Notification.permission!=="granted"||!subscription)return false;
 await api("/v1/push/subscriptions",{method:"POST",body:JSON.stringify(subscription)});
 return true;
}
let subscriptionSync=null;
function syncCurrentAccountSubscription(){
 if(sessionEndAnnounced||!hasSession||!("Notification"in window)||Notification.permission!=="granted"||!("serviceWorker"in navigator)||pushDisabled||storageGet(pushDisabledKey)==="1")return Promise.resolve(false);
 if(subscriptionSync)return subscriptionSync;
 subscriptionSync=(async()=>{
  const registration=await navigator.serviceWorker.getRegistration("/")||await navigator.serviceWorker.register("/sw.js",{scope:"/"});
  let subscription=await registration.pushManager.getSubscription();
  if(sessionEndAnnounced||pushDisabled||storageGet(pushDisabledKey)==="1")return false;
  if(!subscription){
   const config=await api("/v1/push/config");
   if(!config.enabled||!config.publicKey)return false;
   subscription=await registration.pushManager.subscribe({userVisibleOnly:true,applicationServerKey:decodeKey(config.publicKey)});
  }
  return registerPushSubscriptionPayload(subscription.toJSON());
 })().finally(()=>{subscriptionSync=null;});
 return subscriptionSync;
}
function recoverPushSubscription(){
 if(sessionEndAnnounced||document.visibilityState==="hidden"||!navigator.onLine)return;
 syncCurrentAccountSubscription().catch(()=>{});
}
async function refreshPushStatus(status,controls){
 const enable=controls.querySelector("[data-enable-push]");
 const disable=controls.querySelector("[data-disable-push]");
 const test=controls.querySelector("[data-test-notification]");
 const setState=(state,message)=>{
  status.dataset.state=state;
  status.textContent=message;
 };
 const supported=("Notification"in window)&&("serviceWorker"in navigator)&&("PushManager"in window);
 enable.disabled=!supported||Notification.permission==="denied";
 test.disabled=!supported&&!(window.AudioContext||window.webkitAudioContext);
 if(!supported){
  disable.disabled=true;
  setState("unavailable","Browser push notifications are not supported in this browser.");
  return false;
 }
 if(Notification.permission==="denied"){
  disable.disabled=true;
  enable.disabled=true;
  enable.textContent="Notifications blocked";
  setState("blocked","Notifications are blocked in browser settings. Allow notifications for this site to receive alerts.");
  return false;
 }
 if(pushDisabled||storageGet(pushDisabledKey)==="1"){
  pushDisabled=true;
  disable.disabled=true;
  enable.textContent="Enable browser notifications";
  setState("disabled","Browser notifications are off for this account on this device.");
  return false;
 }
 if(Notification.permission!=="granted"){
  disable.disabled=true;
  enable.textContent="Enable browser notifications";
  setState("waiting","Browser notifications are not enabled. Enable them to receive alerts when this page is inactive.");
  return false;
 }
 setState("checking","Checking this device's browser notification registration…");
 try{
  await syncCurrentAccountSubscription();
  const registration=await navigator.serviceWorker.getRegistration("/");
  const subscription=await registration?.pushManager.getSubscription();
  const active=Boolean(subscription)&&!pushDisabled&&!sessionEndAnnounced;
  disable.disabled=!active;
  enable.disabled=false;
  enable.textContent=active?"Refresh registration":"Enable browser notifications";
  if(active){
   setState("active","Browser notifications are active on this device.");
   return true;
  }
  setState("waiting","Permission is granted, but this device is not registered. Select Enable to retry.");
  return false;
 }catch(error){
  disable.disabled=true;
  enable.disabled=false;
  enable.textContent="Retry registration";
  setState("error","Could not verify this device's notification registration. Select Retry registration.");
  return false;
 }
}
window.addEventListener("online",recoverPushSubscription);
window.addEventListener("pageshow",recoverPushSubscription);
window.addEventListener("focus",recoverPushSubscription);
document.addEventListener("visibilitychange",()=>{if(!document.hidden)recoverPushSubscription();});
if("serviceWorker"in navigator)navigator.serviceWorker.addEventListener("controllerchange",recoverPushSubscription);
async function disablePush(){
 await revokeCurrentSubscription();
 pushDisabled=true;
 storageSet(pushDisabledKey,"1");
 if(channel)channel.postMessage({type:"push-setting",disabled:true});
 return {disabled:true};
}
async function signOut(){const button=document.querySelector("[data-sign-out]");if(button)button.disabled=true;try{let subscription=null;try{const registration=await navigator.serviceWorker?.getRegistration("/");subscription=await registration?.pushManager.getSubscription();}catch(error){console.warn("Could not inspect this device push subscription",error);}await api("/v1/session/logout",{method:"POST",body:JSON.stringify(subscription?{endpoint:subscription.endpoint}:{})});if(subscription)try{await subscription.unsubscribe();}catch(error){console.warn("Browser push unsubscribe failed after server revocation",error);}announceSessionEnd();location.assign("/");}catch(error){if(button)button.disabled=false;const status=document.querySelector("[data-push-status]");if(status)status.textContent="Sign out failed: "+error.message;}}
async function syncNotificationPermission(status){if(!("Notification"in window)||Notification.permission==="granted")return;try{const revoked=await revokeCurrentSubscription();if(revoked&&status)status.textContent="Browser permission is off; this device subscription was removed.";}catch(error){if(status)status.textContent="Permission is off, but server cleanup will retry when this page is active.";}}
async function enablePush(){if(!hasSession||!("serviceWorker"in navigator)||!("PushManager"in window)||!("Notification"in window))throw new Error("This browser does not support web push notifications.");const config=await api("/v1/push/config");if(!config.enabled||!config.publicKey)throw new Error("Web Push is not configured on the server yet.");const permission=await Notification.requestPermission();if(permission!=="granted")throw new Error("Notification permission was not granted.");if(sessionEndAnnounced)throw new Error("Your session has ended. Sign in again to enable notifications.");const registration=await navigator.serviceWorker.register("/sw.js",{scope:"/"});await navigator.serviceWorker.ready;const sub=await registration.pushManager.getSubscription()||await registration.pushManager.subscribe({userVisibleOnly:true,applicationServerKey:decodeKey(config.publicKey)});if(sessionEndAnnounced)throw new Error("Your session has ended. Sign in again to enable notifications.");await api("/v1/push/subscriptions",{method:"POST",body:JSON.stringify(sub.toJSON())});if(sessionEndAnnounced)throw new Error("Your session has ended. Sign in again to enable notifications.");pushDisabled=false;
 storageRemove(pushDisabledKey);
 if(channel)channel.postMessage({type:"push-setting",disabled:false});
 playSound();
 return registration;
}
function mount(){
 const signOutButton=document.querySelector("[data-sign-out]");
 if(signOutButton&&hasSession){
  signOutButton.hidden=false;
  signOutButton.addEventListener("click",signOut);
 }
 const host=document.querySelector("[data-notification-controls]");
 if(!host||!hasSession)return;
 let controls=host.querySelector(":scope > [data-push-settings]");
 if(!controls){
  controls=document.createElement("div");
  controls.dataset.pushSettings="true";
  controls.className="push-device-controls";
  controls.setAttribute("role","group");
  controls.setAttribute("aria-label","Browser notification settings");
  const legacyControls=Array.from(host.children).filter(node=>
   node.matches("button[data-enable-push],button[data-disable-push],button[data-test-notification],span[data-push-status]")||
   (node.tagName==="LABEL"&&node.querySelector("[data-sound-toggle]"))
  );
  legacyControls.forEach(node=>controls.append(node));
  host.prepend(controls);
 }
 controls.innerHTML='<button type="button" data-enable-push>Enable browser notifications</button><button type="button" data-disable-push>Disable on this device</button><button type="button" data-test-notification>Test notification</button><label style="display:flex;gap:6px;align-items:center"><input type="checkbox" data-sound-toggle checked> Sound alerts</label><span data-push-status data-state="checking" role="status" aria-live="polite">Checking notification settings…</span>';
 controls.querySelector("[data-sound-toggle]").checked=soundEnabled;
 const status=controls.querySelector("[data-push-status]");
 const enable=controls.querySelector("[data-enable-push]");
 const disable=controls.querySelector("[data-disable-push]");
 const test=controls.querySelector("[data-test-notification]");
 enable.addEventListener("click",async()=>{
  status.dataset.state="checking";
  status.textContent="Enabling browser notifications…";
  try{
   await enablePush();
   await refreshPushStatus(status,controls);
  }catch(error){
   status.dataset.state="error";
   status.textContent=error.message;
  }
 });
 disable.addEventListener("click",async()=>{
  disable.disabled=true;
  try{
   await disablePush();
   await refreshPushStatus(status,controls);
  }catch(error){
   status.dataset.state="error";
   status.textContent=error.message;
   disable.disabled=false;
  }
 });
 test.addEventListener("click",async()=>{
  playSound();
  if("Notification"in window&&Notification.permission==="granted"&&"serviceWorker"in navigator){
   try{
    const reg=await navigator.serviceWorker.ready;
    await reg.showNotification("HelpCenter test notification",{body:"Your browser notification and sound settings are working.",tag:"helpcenter-test",renotify:false});
    status.dataset.state="active";
    status.textContent="Test notification sent to this browser.";
   }catch(error){
    status.dataset.state="error";
    status.textContent="Test sound played, but the desktop notification could not be displayed.";
   }
  }else{
   status.dataset.state="waiting";
   status.textContent="Test sound played. Enable browser notifications to test desktop alerts.";
  }
 });
 controls.querySelector("[data-sound-toggle]").addEventListener("change",event=>{
  soundEnabled=event.target.checked;
  storageSet(soundPreferenceKey,soundEnabled?"on":"off");
  if(channel)channel.postMessage({type:"sound-setting",enabled:soundEnabled});
  if(soundEnabled)playSound();
 });
 function unlockAudio(){
  const Audio=window.AudioContext||window.webkitAudioContext;
  if(!Audio)return;
  try{audioContext ||= new Audio();if(audioContext.state==="suspended")audioContext.resume().catch(()=>{});}catch{}
 }
 document.addEventListener("pointerdown",unlockAudio,{once:true});
 document.addEventListener("keydown",unlockAudio,{once:true});
 if("serviceWorker"in navigator)navigator.serviceWorker.register("/sw.js",{scope:"/"}).catch(()=>{});
 const refresh=()=>{
  syncNotificationPermission(status).finally(()=>refreshPushStatus(status,controls).catch(()=>{}));
 };
 refresh();
 window.addEventListener("focus",refresh);
 document.addEventListener("visibilitychange",()=>{if(!document.hidden)refresh();});
 if("permissions"in navigator&&navigator.permissions?.query){
  navigator.permissions.query({name:"notifications"}).then(permission=>
   permission.addEventListener("change",refresh)
  ).catch(()=>{});
 }
}

window.HCNotifications={notify,playSound,playTeamSound:()=>playSound(true),enablePush,setTeamPreferences:setTeamNotificationPreferences};
if("serviceWorker" in navigator)navigator.serviceWorker.addEventListener("message",async event=>{
 if(event.data?.type==="hc-push-subscription-changed"){
  const subscription=event.data.subscription;
  if(subscription)registerPushSubscriptionPayload(subscription).catch(()=>recoverPushSubscription());
  else recoverPushSubscription();
  return;
 }
 if(event.data?.type==="hc-push-active"){
  const payload=event.data.payload||{};let handled=false;
  if(typeof payload.recipientPrincipalId==="string"&&payload.recipientPrincipalId!==(bootstrap.principalId||"")){
   event.ports?.[0]?.postMessage({handled:false,ignore:true});return;
  }
  if(payload.recipientPrincipalId===bootstrap.principalId){try{handled=await notify({eventId:payload.tag,eventType:payload.eventType||"message.created",url:payload.url,data:{}});}catch{handled=false;}}
  event.ports?.[0]?.postMessage({handled,ignore:false});
 }
});
if(document.readyState==="loading")document.addEventListener("DOMContentLoaded",mount,{once:true});else mount();
})();