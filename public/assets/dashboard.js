(()=>{"use strict";
const boot=window.__HC_DASHBOARD_BOOTSTRAP__||{};
const $=id=>document.getElementById(id);
const esc=v=>String(v??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
const count=v=>Number.isFinite(Number(v))?Math.max(0,Number(v)):0;
async function api(path){const response=await fetch(path,{credentials:"same-origin",cache:"no-store"});const body=await response.json().catch(()=>({}));if(!response.ok)throw Error(body.message||body.error||"Request failed ("+response.status+")");return body.data||{};}
function renderSla(data){
 const totals=data.totals||{},alerts=data.escalations||{};
 const total=count(totals.totalBreaches),affected=count(totals.affectedTickets);
 $("slaBreaches").textContent=String(total);
 $("slaAffected").textContent=affected+" affected tickets";
 $("slaFirstResponse").textContent=String(count(totals.firstResponseBreaches));
 $("slaResolution").textContent=String(count(totals.resolutionBreaches));
 const dueSoon=count(alerts.dueSoon),breached=count(alerts.breached);
 $("slaEscalations").textContent=String(count(alerts.total));
 $("slaEscalationBreakdown").textContent=dueSoon+" due soon · "+breached+" breached";
 const days=Array.isArray(data.daily)?data.daily:[];
 const max=Math.max(1,...days.map(day=>count(day.total)));
 $("slaDaily").innerHTML=days.length?days.map(day=>{
  const value=count(day.total),width=Math.round(value/max*100);
  return '<div class="sla-day"><span>'+esc(day.day)+'</span><div class="sla-track" role="img" aria-label="'+esc(day.day)+': '+value+' breaches"><i style="width:'+width+'%"></i></div><b>'+value+'</b></div>';
 }).join(""):'<p class="sla-empty">No SLA breaches were recorded in this period.</p>';
}
async function refresh(){
 const button=$("refresh");if(button.disabled)return;
 button.disabled=true;$("error").hidden=true;
 const paths=["/v1/admin/agents/presence","/v1/tickets?queue=all&limit=50","/v1/agent/live-chats?queue=waiting","/v1/admin/tickets/sla-analytics?days=7"];
 const results=await Promise.allSettled(paths.map(api));
 try{
  if(results[0].status==="fulfilled"){
   const agents=results[0].value.items||[];
   $("online").textContent=String(agents.filter(agent=>agent.effectiveAvailable).length);
   $("staffCount").textContent=agents.length+" active staff";
   $("agents").innerHTML=agents.map(agent=>'<tr><td>'+esc(agent.displayName)+'</td><td>'+(agent.effectiveAvailable?"Available":"Unavailable")+'</td><td>'+count(agent.openTickets)+'</td><td>'+count(agent.openTickets)+' / '+count(agent.maxActiveTickets||1)+'</td><td>'+count(agent.activeLiveChats)+'</td></tr>').join("")||'<tr><td colspan="5">No active agents.</td></tr>';
  }else $("agents").innerHTML='<tr><td colspan="5">'+esc(results[0].reason?.message||"Agent workload unavailable")+'</td></tr>';
  if(results[1].status==="fulfilled"){
   const tickets=results[1].value.items||[],open=tickets.filter(ticket=>!["closed","archived","converted"].includes(ticket.status));
   $("open").textContent=String(open.length);
   $("unassigned").textContent=String(open.filter(ticket=>!ticket.assignedAgentName).length);
   $("tickets").innerHTML=tickets.slice(0,12).map(ticket=>'<article class="ticket"><b>#'+esc(ticket.ticketNumber)+' · '+esc(ticket.subject)+'</b><span>'+esc(ticket.status)+' · '+esc(ticket.priority)+' · '+esc(ticket.assignedAgentName||"Unassigned")+'</span></article>').join("")||"No tickets returned.";
  }else $("tickets").textContent=results[1].reason?.message||"Ticket data unavailable";
  $("waiting").textContent=results[2].status==="fulfilled"?String((results[2].value.items||[]).length):"Unavailable";
  if(results[3].status==="fulfilled")renderSla(results[3].value);
  else $("slaDaily").innerHTML='<p class="sla-empty">'+esc(results[3].reason?.message||"SLA analytics unavailable")+'</p>';
  if(results.some(result=>result.status==="rejected")){
   $("error").textContent="One or more dashboard data sources failed. Available sections remain visible.";
   $("error").hidden=false;
  }
 }finally{button.disabled=false;}
}
$("refresh").addEventListener("click",()=>refresh().catch(error=>{$("error").textContent=error.message;$("error").hidden=false;}));
document.querySelector("[data-sign-out]")?.addEventListener("click",async()=>{try{await fetch("/v1/session/logout",{method:"POST",credentials:"same-origin",headers:{"Content-Type":"application/json"},body:"{}"});}finally{location.href="/";}});
if(boot.principalId){$("auth").hidden=true;$("dashboard").hidden=false;refresh().catch(error=>{$("error").textContent=error.message;$("error").hidden=false;});setInterval(()=>{if(!document.hidden)refresh().catch(()=>{});},60000);}
})();