(() => {
"use strict";
const boot=window.__HC_SETTINGS_BOOTSTRAP__||{},$=id=>document.getElementById(id),esc=v=>String(v??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
const admin=boot.roles?.includes("admin")===true;
async function api(path,options={}){const r=await fetch(path,{...options,credentials:"same-origin",cache:"no-store",headers:{"Content-Type":"application/json",...(options.headers||{})}});const b=await r.json().catch(()=>({}));if(!r.ok)throw new Error(b.message||"Request failed ("+r.status+")");return b.data;}
function err(e){$("pageError").hidden=false;$("pageError").textContent=e.message||"Unable to load settings.";}
function controls(){document.querySelectorAll("#settings button[type=submit],#addLevel").forEach(b=>b.disabled=!admin);document.querySelectorAll("#settings input,#settings select,#settings textarea").forEach(i=>i.disabled=!admin);const notice=$("permissionNotice");if(notice){notice.hidden=admin;notice.textContent=admin?"":"You are signed in with supervisor access. Settings are visible in read-only mode; an administrator account is required to save changes.";} }
async function loadGeneral(){const d=await api("/v1/admin/workspace-profile");$("organizationName").value=d.organizationName||"HelpCenter";$("supportEmail").value=d.supportEmail||"";$("supportWebsite").value=d.supportWebsite||"";$("supportPhone").value=d.supportPhone||"";$("liveChatUrl").value=d.liveChatUrl||"";$("ticketsEnabled").checked=d.ticketsEnabled!==false;$("showContactFaqs").checked=d.showContactFaqs!==false;$("workspaceTimezone").value=d.timezone||"UTC";$("generalExpectedVersion").value=String(d.version||0);$("generalVersion").textContent="Profile v"+Number(d.version||0);}
async function loadSla(){const d=await api("/v1/admin/tickets/sla-policy");$("slaRows").innerHTML=d.targets.map(t=>'<tr data-priority="'+esc(t.priority)+'"><td><strong>'+esc(t.priority.toUpperCase())+'</strong></td><td><input type="number" min="1" max="10080" required data-response value="'+Number(t.firstResponseMinutes)+'"></td><td><input type="number" min="1" max="43200" required data-resolution value="'+Number(t.resolutionMinutes)+'"></td></tr>').join("");$("slaVersion").textContent="Policy v"+Math.max(...d.targets.map(t=>Number(t.version||1)));}
async function loadHours(){const d=await api("/v1/admin/tickets/sla-business-hours");$("hoursEnabled").checked=!!d.enabled;$("timezone").value=d.timezone||"UTC";$("startTime").value=d.startTime||"09:00";$("endTime").value=d.endTime||"17:00";$("holidays").value=(d.holidays||[]).join(", ");document.querySelectorAll('[name="weekday"]').forEach(i=>i.checked=(d.weekdays||[]).includes(Number(i.value)));$("hoursVersion").textContent="Calendar v"+Number(d.version||1);}
function drawLevels(levels){$("levels").innerHTML=levels.map((level,i)=>'<div class="level-row" data-level="'+i+'"><label>After (minutes)<input type="number" min="1" max="43200" data-after required value="'+Number(level.afterMinutes)+'"></label><div class="roles"><label><input type="checkbox" value="agent" '+(level.roles.includes("agent")?"checked":"")+'> Agent</label><label><input type="checkbox" value="supervisor" '+(level.roles.includes("supervisor")?"checked":"")+'> Supervisor</label><label><input type="checkbox" value="admin" '+(level.roles.includes("admin")?"checked":"")+'> Admin</label></div><button class="remove" type="button" data-remove="'+i+'">Remove</button></div>').join("")||'<p class="hint">No follow-up levels configured.</p>';}
async function loadRetention(){const [policy,preview]=await Promise.all([api("/v1/admin/tickets/retention-policy"),api("/v1/admin/tickets/retention-preview?limit=10")]);$("retentionDays").value=String(policy.retentionDays);$("retentionVersion").textContent="Policy v"+Number(policy.version||1);renderRetentionPreview(preview);}
function renderRetentionPreview(data){const items=data.items||data.eligibleTickets||[];const count=Number(data.eligibleCount??data.count??items.length);$("retentionPreview").innerHTML='<strong>'+count+' candidate records</strong><p>'+items.length+' sample records returned. This is a preview only; no ticket or attachment is deleted.</p>'+(items.length?'<ul>'+items.slice(0,10).map(item=>'<li><b>'+esc(item.ticketNumber||item.ticketId||"Ticket")+'</b> · '+esc(item.subject||"")+'</li>').join("")+'</ul>':'<p>No eligible tickets in the current preview.</p>');}
async function loadEscalation(){const d=await api("/v1/admin/tickets/sla-escalation-policy");$("escalationEnabled").checked=!!d.enabled;$("warningMinutes").value=String(d.warningMinutes);$("notifyBreach").checked=!!d.notifyOnBreach;drawLevels(d.levels||[]);$("escalationVersion").textContent="Policy v"+Number(d.version||1);}
async function loadKnowledgeDisplaySettings(){
 const d=await api("/v1/admin/knowledge/display-settings");
 $("kbDisplayFaqPosition").value=d.faqPosition||"bottom";
 $("kbDisplayCategoryArticlesPerPage").value=String(d.categoryArticlesPerPage||12);
 $("kbDisplayShowBreadcrumbs").checked=d.showBreadcrumbs!==false;
 $("kbDisplayShowFaqs").checked=d.showFaqs!==false;
 $("kbDisplayShowRelated").checked=d.showRelated!==false;
 $("kbDisplayShowToc").checked=d.showToc!==false;
 $("kbDisplayShowHelpful").checked=d.showHelpful!==false;
 $("kbDisplayShowReadingTime").checked=d.showReadingTime!==false;
 $("kbDisplayShowViewCount").checked=d.showViewCount!==false;
 $("kbDisplayShowShare").checked=d.showShare!==false;
 $("kbDisplayShowPrint").checked=d.showPrint!==false;
 $("kbDisplayExpectedVersion").value=String(d.version||0);
 $("kbDisplayVersion").textContent="Settings v"+Number(d.version||0);
}
$("generalForm").addEventListener("submit",async e=>{e.preventDefault();const button=e.submitter;button.disabled=true;$("generalStatus").textContent="Saving…";try{const data=await api("/v1/admin/workspace-profile",{method:"PUT",body:JSON.stringify({organizationName:$("organizationName").value,supportEmail:$("supportEmail").value,supportWebsite:$("supportWebsite").value,supportPhone:$("supportPhone").value,liveChatUrl:$("liveChatUrl").value,ticketsEnabled:$("ticketsEnabled").checked,showContactFaqs:$("showContactFaqs").checked,timezone:$("workspaceTimezone").value,expectedVersion:Number($("generalExpectedVersion").value)})});$("generalExpectedVersion").value=String(data.version);$("generalVersion").textContent="Profile v"+Number(data.version);$("generalStatus").textContent="Organization profile saved.";}catch(x){$("generalStatus").textContent=x.message;if(x.message.toLowerCase().includes("changed in another session")){try{await loadGeneral();}catch(_){}}}finally{button.disabled=!admin;}});
$("kbDisplayForm").addEventListener("submit",async e=>{
 e.preventDefault();const button=e.submitter;button.disabled=true;$("kbDisplayStatus").textContent="Saving…";
 try{
  const data=await api("/v1/admin/knowledge/display-settings",{method:"PUT",body:JSON.stringify({
   faqPosition:$("kbDisplayFaqPosition").value,
   categoryArticlesPerPage:Number($("kbDisplayCategoryArticlesPerPage").value),
   showBreadcrumbs:$("kbDisplayShowBreadcrumbs").checked,
   showFaqs:$("kbDisplayShowFaqs").checked,
   showRelated:$("kbDisplayShowRelated").checked,
   showToc:$("kbDisplayShowToc").checked,
   showHelpful:$("kbDisplayShowHelpful").checked,
   showReadingTime:$("kbDisplayShowReadingTime").checked,
   showViewCount:$("kbDisplayShowViewCount").checked,
   showShare:$("kbDisplayShowShare").checked,
   showPrint:$("kbDisplayShowPrint").checked,
   expectedVersion:Number($("kbDisplayExpectedVersion").value)
  })});
  $("kbDisplayExpectedVersion").value=String(data.version);
  $("kbDisplayVersion").textContent="Settings v"+Number(data.version);
  $("kbDisplayStatus").textContent="Knowledge Base display settings saved.";
 }catch(error){
  $("kbDisplayStatus").textContent=error.message||"Knowledge Base display settings could not be saved.";
  if(error.message.toLowerCase().includes("changed in another session")){try{await loadKnowledgeDisplaySettings();}catch(_){}}
 }finally{button.disabled=!admin;}
});
$("slaForm").addEventListener("submit",async e=>{e.preventDefault();const button=e.submitter;button.disabled=true;$("slaStatus").textContent="Saving…";try{const targets=Array.from($("slaRows").querySelectorAll("tr[data-priority]")).map(row=>({priority:row.dataset.priority,firstResponseMinutes:Number(row.querySelector("[data-response]").value),resolutionMinutes:Number(row.querySelector("[data-resolution]").value)}));await api("/v1/admin/tickets/sla-policy",{method:"PUT",body:JSON.stringify({targets})});await loadSla();$("slaStatus").textContent="Saved successfully.";}catch(x){$("slaStatus").textContent=x.message;}finally{button.disabled=!admin;}});
$("hoursForm").addEventListener("submit",async e=>{e.preventDefault();const button=e.submitter;button.disabled=true;$("hoursStatus").textContent="Saving…";try{const weekdays=Array.from(document.querySelectorAll('[name="weekday"]:checked')).map(i=>Number(i.value));const holidays=$("holidays").value.split(",").map(x=>x.trim()).filter(Boolean);await api("/v1/admin/tickets/sla-business-hours",{method:"PUT",body:JSON.stringify({enabled:$("hoursEnabled").checked,timezone:$("timezone").value.trim(),startTime:$("startTime").value,endTime:$("endTime").value,weekdays,holidays})});await loadHours();$("hoursStatus").textContent="Saved successfully.";}catch(x){$("hoursStatus").textContent=x.message;}finally{button.disabled=!admin;}});
$("addLevel").addEventListener("click",()=>{const rows=Array.from($("levels").querySelectorAll(".level-row"));if(rows.length>=5)return;const levels=rows.map(row=>({afterMinutes:Number(row.querySelector("[data-after]").value)||1,roles:Array.from(row.querySelectorAll(".roles input:checked")).map(i=>i.value)}));const last=levels.at(-1)?.afterMinutes||0;levels.push({afterMinutes:Math.min(43200,last+60),roles:["supervisor"]});drawLevels(levels);});
$("levels").addEventListener("click",e=>{const button=e.target.closest("[data-remove]");if(!button)return;const rows=Array.from($("levels").querySelectorAll(".level-row"));rows.splice(Number(button.dataset.remove),1);drawLevels(rows.map(row=>({afterMinutes:Number(row.querySelector("[data-after]").value),roles:Array.from(row.querySelectorAll(".roles input:checked")).map(i=>i.value)})));});
$("retentionForm").addEventListener("submit",async e=>{e.preventDefault();const button=e.submitter;button.disabled=true;$("retentionStatus").textContent="Saving…";try{await api("/v1/admin/tickets/retention-policy",{method:"PUT",body:JSON.stringify({retentionDays:Number($("retentionDays").value)})});await loadRetention();$("retentionStatus").textContent="Saved successfully.";}catch(x){$("retentionStatus").textContent=x.message;}finally{button.disabled=!admin;}});
$("refreshRetentionPreview").addEventListener("click",async()=>{const button=$("refreshRetentionPreview");button.disabled=true;try{renderRetentionPreview(await api("/v1/admin/tickets/retention-preview?limit=10"));}catch(x){$("retentionPreview").textContent=x.message;}finally{button.disabled=false;}});
$("escalationForm").addEventListener("submit",async e=>{e.preventDefault();const button=e.submitter;button.disabled=true;$("escalationStatus").textContent="Saving…";try{const levels=Array.from($("levels").querySelectorAll(".level-row")).map(row=>({afterMinutes:Number(row.querySelector("[data-after]").value),roles:Array.from(row.querySelectorAll(".roles input:checked")).map(i=>i.value)}));await api("/v1/admin/tickets/sla-escalation-policy",{method:"PUT",body:JSON.stringify({enabled:$("escalationEnabled").checked,warningMinutes:Number($("warningMinutes").value),notifyOnBreach:$("notifyBreach").checked,levels})});await loadEscalation();$("escalationStatus").textContent="Saved successfully.";}catch(x){$("escalationStatus").textContent=x.message;}finally{button.disabled=!admin;}});
document.querySelector("[data-sign-out]")?.addEventListener("click",async()=>{try{await fetch("/v1/session/logout",{method:"POST",credentials:"same-origin",headers:{"Content-Type":"application/json"},body:"{}"});}finally{location.assign("/");}});

function organizeSettingsOverview(){
 const grid=$("settingsOverviewGrid");
 if(!grid||grid.dataset.organized==="true")return;
 const groups=[
  {key:"workspace",title:"Workspace identity",description:"Organization details and support contact information.",match:["section=general"]},
  {key:"service",title:"Support policies",description:"Service targets, working calendars and escalation rules.",match:["section=sla","section=hours","section=escalation","section=retention","module=sla","module=tickets"]},
  {key:"people",title:"People & workflows",description:"Manage staff access, agent availability and day-to-day support workflows.",match:["module=staff","module=presence","module=saved-replies","module=quality"]},
  {key:"customer",title:"Customer experience",description:"Configure customer-facing content, communication and feedback.",match:["module=knowledge","section=knowledge","module=notifications","module=satisfaction"]},
  {key:"platform",title:"Platform security & reliability",description:"Monitor delivery, attachments, retention and system health.",match:["module=realtime","module=delivery","module=attachments","module=retention-history","module=reliability"]}
 ];
 const cards=Array.from(grid.querySelectorAll(":scope > .settings-overview-card"));
 groups.forEach(group=>{
  const section=document.createElement("section");section.className="settings-category";section.dataset.settingsCategory=group.key;
  const heading=document.createElement("div");heading.className="settings-category-heading";
  const title=document.createElement("h3");title.textContent=group.title;
  const description=document.createElement("p");description.textContent=group.description;
  heading.append(title,description);
  const items=document.createElement("div");items.className="settings-category-grid";
  cards.filter(card=>group.match.some(match=>card.getAttribute("href")?.includes(match))).forEach(card=>items.appendChild(card));
  if(items.children.length){section.append(heading,items);grid.appendChild(section);}
 });
 cards.filter(card=>!card.parentElement||card.parentElement===grid).forEach(card=>grid.appendChild(card));
 grid.dataset.organized="true";
}
async function start(){
 if(!boot.principalId)return;
 $("auth").hidden=true;$("settings").hidden=false;
 $("roleBadge").textContent=admin?"Administrator":"Supervisor · read only";$("roleBadge").hidden=false;
 controls();
 const allowed=["overview","general","sla","hours","escalation","retention","knowledge"];
 const requested=new URLSearchParams(location.search).get("section")||"overview";
 const section=allowed.includes(requested)?requested:"overview";
 document.body.classList.add("settings-module-page");
 document.body.dataset.settingsSection=section;
 const overview=$("settingsOverview"),nav=$("settingsSectionNav"),grid=$("settingsGrid"),back=$("settingsBack");
 organizeSettingsOverview();
 const title=$("settingsPageTitle"),description=$("settingsPageDescription");
 const names={overview:["Settings","Configure support policies or open a dedicated workspace control module."],general:["Organization profile","Set the identity and support contact details for your HelpCenter workspace."],sla:["SLA targets","Set first-response and resolution targets by ticket priority."],hours:["Business hours","Configure the working calendar used for SLA calculations."],escalation:["SLA escalation","Set warning windows and staff escalation levels."],retention:["Ticket retention","Configure archive retention and review eligibility."],knowledge:["Knowledge Base display","Configure article elements, FAQ placement and category article pagination."]};
 const isOverview=section==="overview";
 if(overview)overview.hidden=!isOverview;
 if(nav)nav.hidden=isOverview;
 if(grid)grid.hidden=isOverview;
 if(back)back.hidden=isOverview;
 if(title)title.textContent=names[section][0];
 if(description)description.textContent=names[section][1];
 if(!isOverview){
  document.querySelectorAll("[data-settings-section]").forEach(card=>card.hidden=card.dataset.settingsSection!==section);
  document.querySelectorAll("[data-settings-nav]").forEach(link=>{
   const active=link.dataset.settingsNav===section;
   link.classList.toggle("active",active);
   if(active)link.setAttribute("aria-current","page");else link.removeAttribute("aria-current");
  });
  document.title=names[section][0]+" · Workspace settings · HelpCenter";
 }else{
  document.title="Workspace settings · HelpCenter";
 }
 const loaders={general:loadGeneral,sla:loadSla,hours:loadHours,escalation:loadEscalation,retention:loadRetention,knowledge:loadKnowledgeDisplaySettings};
 if(!isOverview){
  try{await loaders[section]();}catch(error){err(error);}
 }
 controls();
}
start().catch(err);
})();