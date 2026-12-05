(() => {
"use strict";
const boot=window.__HC_ADMIN_BOOTSTRAP__||window.__HC_BOOTSTRAP__||{};
const token=typeof boot.sessionToken==="string"?boot.sessionToken:"";
const $=id=>document.getElementById(id);
const esc=v=>String(v==null?"":v).replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
let refreshTimer=null,toastTimer=null,loading=false;
function toast(message){$("toast").textContent=message;$("toast").classList.add("show");clearTimeout(toastTimer);toastTimer=setTimeout(()=>$("toast").classList.remove("show"),2800);}
function date(value){if(!value)return "—";const d=new Date(value);return Number.isNaN(d.getTime())?"—":d.toLocaleString(undefined,{dateStyle:"medium",timeStyle:"short"});}
function age(value){if(!value)return "—";const ms=Date.now()-new Date(value).getTime();if(!Number.isFinite(ms)||ms<0)return date(value);const mins=Math.floor(ms/60000);if(mins<60)return mins+" min";const hours=Math.floor(mins/60);if(hours<48)return hours+" hr "+(mins%60)+" min";return Math.floor(hours/24)+" days";}
async function api(path,options){const response=await fetch(path,Object.assign({},options||{},{headers:Object.assign({"Authorization":"Bearer "+token,"Content-Type":"application/json"},(options&&options.headers)||{})}));const body=await response.json().catch(()=>({}));if(!response.ok)throw new Error(body.message||body.error||"Request failed ("+response.status+")");return body.data;}
function metric(id,value){$(id).textContent=Number(value||0).toLocaleString();}
function render(data){
 const events=data.events||{},recipients=data.recipients||{},dead=Array.isArray(data.deadLetters)?data.deadLetters:[];
 metric("pending",events.pending);metric("processing",events.processing);metric("delivered",events.delivered);metric("dead",events.dead);
 metric("rPending",recipients.pending);metric("rDelivered",recipients.delivered);metric("rDead",recipients.dead);metric("rAttempts",recipients.attempts);
 $("oldest").textContent=data.oldestPendingAt?age(data.oldestPendingAt)+" · "+date(data.oldestPendingAt):"No pending events";
 $("deadCount").textContent=dead.length+" events";
 $("deadRows").innerHTML=dead.length?dead.map(item=>'<tr><td class="event">'+esc(item.eventId)+'</td><td>'+esc(item.eventType)+'</td><td>'+esc(item.aggregateType)+'<br><small>'+esc(item.aggregateId)+'</small></td><td>'+esc(item.attempts)+'</td><td>'+esc(item.deadRecipients||0)+'</td><td>'+esc(date(item.createdAt))+'</td><td class="error-cell">'+esc(item.lastError||"No error detail")+'</td><td><button class="replay" type="button" data-replay="'+esc(item.eventId)+'">Replay</button></td></tr>').join(""):'<tr><td colspan="8" class="empty">No dead-letter events. The queue is clear.</td></tr>';
 $("updated").textContent="Updated "+new Date().toLocaleTimeString();
}

async function refreshAgents(){
 const data=await api("/v1/admin/agents/presence");
 const agents=Array.isArray(data.items)?data.items:[];
 $("agentCount").textContent=agents.length+" agents";
 $("agentRows").innerHTML=agents.length?agents.map(agent=>{
  const schedule=agent.dailyAvailableFrom&&agent.dailyAvailableUntil?agent.dailyAvailableFrom+"–"+agent.dailyAvailableUntil+" ("+agent.timezone+")":"No daily restriction";
  return '<tr><td class="event">'+esc(agent.displayName)+'<br><small>'+esc(agent.principalId)+'</small></td><td>'+esc((agent.roles||[]).join(", "))+'</td><td><span class="presence-pill '+(agent.isAvailable?"manual-on":"manual-off")+'">'+(agent.isAvailable?"On":"Off")+'</span></td><td><span class="presence-pill '+(agent.effectiveAvailable?"effective-on":"effective-off")+'">'+(agent.effectiveAvailable?"Available":"Not routable")+'</span></td><td>'+esc(schedule)+'</td><td>'+esc(agent.activeLiveChats)+'</td><td>'+esc(agent.openTickets)+'</td><td>'+esc(date(agent.updatedAt||agent.lastSeenAt))+'</td></tr>';
 }).join(""):'<tr><td colspan="8" class="empty">No active support agents found.</td></tr>';
}
async function refresh(silent){if(loading||!token)return;loading=true;$("refresh").disabled=true;$("error").hidden=true;try{const data=await api("/v1/admin/outbox");render(data);await refreshAgents();$("dashboard").hidden=false;$("auth").hidden=true;}catch(error){$("error").textContent=error.message;$("error").hidden=false;if(!silent){$("auth").hidden=false;$("auth").querySelector("strong").textContent="Unable to load administration data";$("auth").querySelector("p").textContent=error.message;}}finally{loading=false;$("refresh").disabled=false;}}
$("refresh").addEventListener("click",()=>refresh(false));
$("deadRows").addEventListener("click",async event=>{const button=event.target.closest("[data-replay]");if(!button||button.disabled)return;const id=button.dataset.replay;if(!window.confirm("Replay this dead-letter event? Previously delivered recipients will remain marked delivered."))return;button.disabled=true;try{await api("/v1/admin/outbox/"+encodeURIComponent(id)+"/replay",{method:"POST",body:"{}"});toast("Replay queued. The event will be picked up by the outbox worker.");await refresh(true);}catch(error){toast(error.message);button.disabled=false;}});
if(!token){$("auth").hidden=false;return;}
refresh(false);
refreshTimer=setInterval(()=>{if(!document.hidden)refresh(true);},30000);
document.addEventListener("visibilitychange",()=>{if(!document.hidden)refresh(true);});
window.addEventListener("pagehide",()=>{if(refreshTimer)clearInterval(refreshTimer);},{once:true});
})();