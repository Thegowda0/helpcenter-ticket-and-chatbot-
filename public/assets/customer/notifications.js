(() => {
"use strict";
const boot=window.__HC_BOOTSTRAP__||{};
const $=id=>document.getElementById(id);
const esc=value=>String(value??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
const date=value=>{const d=new Date(value);return Number.isNaN(d.getTime())?"":d.toLocaleString(undefined,{dateStyle:"medium",timeStyle:"short"});};
const state={items:[],cursor:null,unread:0,loading:false,refreshPending:false};
async function api(path,options={}){const r=await fetch(path,{...options,credentials:"same-origin",cache:"no-store",headers:{"Content-Type":"application/json",...(options.headers||{})}});const b=await r.json().catch(()=>({}));if(r.status===401)throw new Error("Your session expired. Please sign in again.");if(!r.ok)throw new Error(b.message||b.error||"Notification request failed ("+r.status+").");return b.data;}
function render(){
 $("unreadCount").textContent=state.unread+" unread";
 $("resultCount").textContent=state.items.length+" updates";
 $("notificationList").innerHTML=state.items.length?state.items.map(item=>{
  const isLiveChat=Boolean(item.liveChatId&&!item.ticketId);
  const href=isLiveChat?"/?liveChat="+encodeURIComponent(item.liveChatId):"/customer/ticket.html?id="+encodeURIComponent(item.ticketId||"");
  const destination=isLiveChat?"Open live chat":"Open request";
  const reference=isLiveChat?"Live chat":item.ticketNumber?"#"+item.ticketNumber:"Support update";
  return '<article class="notification '+(item.isRead?"":"unread")+'"><span class="dot '+(item.isRead?"read":"")+'"></span><div class="notification-main"><h2>'+esc(item.title)+'</h2><p>'+esc(item.body)+'</p><time>'+esc(date(item.createdAt))+' · '+esc(reference)+'</time><div class="notification-actions"><a href="'+esc(href)+'">'+destination+'</a>'+(item.isRead?"":'<button type="button" data-read="'+esc(item.eventId)+'">Mark as read</button>')+'</div></div></article>';
 }).join(""):'<div class="empty">You are all caught up. New ticket replies and live-chat updates will appear here.</div>';
 $("loadMore").hidden=!state.cursor;
 $("markAll").disabled=state.unread===0;
}
async function load(append=false){
 if(state.loading){if(!append)state.refreshPending=true;return;}
 state.loading=true;
 $("loadMore").disabled=true;
 try{
  const q=new URLSearchParams({limit:"30"});
  if(append&&state.cursor)q.set("cursor",state.cursor);
  const data=await api("/v1/notifications?"+q.toString());
  state.items=append?state.items.concat(data.items||[]):(data.items||[]);
  state.cursor=data.nextCursor||null;
  state.unread=Number(data.unreadCount)||0;
  render();
  $("notificationView").hidden=false;
  $("pageError").hidden=true;
 }catch(e){
  $("pageError").textContent=e.message;
  $("pageError").hidden=false;
 }finally{
  state.loading=false;
  $("loadMore").disabled=false;
  if(state.refreshPending){
   state.refreshPending=false;
   load(false).catch(()=>{});
  }
 }
}
$("notificationList").addEventListener("click",async event=>{const button=event.target.closest("[data-read]");if(!button)return;button.disabled=true;try{await api("/v1/notifications/"+encodeURIComponent(button.dataset.read)+"/read",{method:"POST",body:"{}"});const item=state.items.find(x=>x.eventId===button.dataset.read);if(item&&!item.isRead){item.isRead=true;state.unread=Math.max(0,state.unread-1);}render();}catch(e){$("pageError").textContent=e.message;$("pageError").hidden=false;button.disabled=false;}});
$("markAll").addEventListener("click",async()=>{const button=$("markAll");button.disabled=true;try{await api("/v1/notifications",{method:"POST",body:"{}"});state.items.forEach(item=>item.isRead=true);state.unread=0;render();}catch(e){$("pageError").textContent=e.message;$("pageError").hidden=false;button.disabled=false;}});
$("loadMore").addEventListener("click",()=>load(true));
const customerNotificationEvents=new Set(["message.created","ticket.closed","ticket.reopened","ticket.archived","live_chat.accepted","live_chat.transferred","live_chat.ended","live_chat.expired"]);
let notificationRealtime=null;
let notificationPoll=null;
let currentPollInterval=0;
function setPollInterval(milliseconds){
 if(notificationPoll&&currentPollInterval===milliseconds)return;
 if(notificationPoll)window.clearInterval(notificationPoll);
 currentPollInterval=milliseconds;
 notificationPoll=window.setInterval(()=>{if(!document.hidden)load(false).catch(()=>{});},milliseconds);
}
const fallbackRefresh=()=>{if(!document.hidden)load(false).catch(()=>{});};
if(boot.principalId&&window.HCRealtime?.connect){
 notificationRealtime=window.HCRealtime.connect({
  principalId:boot.principalId,
  onEvent:event=>{
   const type=String(event?.eventType||"");
   if(!customerNotificationEvents.has(type))return;
   Promise.resolve(window.HCNotifications?.notify(event)).catch(()=>{});
   fallbackRefresh();
  },
  onStatus:status=>{
   if(status==="connected"){setPollInterval(30000);fallbackRefresh();}
   else if(status==="polling")setPollInterval(12000);
  }
 });
}
document.addEventListener("visibilitychange",fallbackRefresh);
window.addEventListener("online",fallbackRefresh);
setPollInterval(30000);
window.addEventListener("pagehide",()=>{
 notificationRealtime?.close();
 if(notificationPoll)window.clearInterval(notificationPoll);
},{once:true});
load();
})();