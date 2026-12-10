(() => {
"use strict";
const boot=window.__HC_ADMIN_BOOTSTRAP__||window.__HC_BOOTSTRAP__||{};
const hasSession=Boolean(boot.principalId);
const $=id=>document.getElementById(id);
const adminModules=[
 {key:"realtime",id:"admin-nav-realtime",label:"System overview"},
 {key:"knowledge",id:"admin-nav-knowledge",label:"Knowledge base"},
 {key:"delivery",id:"admin-nav-delivery",label:"Message delivery"},
 {key:"notifications",id:"admin-nav-notifications",label:"Notifications"},
 {key:"attachments",id:"admin-nav-attachments",label:"Attachment security"},
 {key:"staff",id:"admin-nav-staff",label:"Team management"},
 {key:"tickets",id:"admin-nav-tickets",label:"Ticket management"},
 {key:"presence",id:"admin-nav-presence",label:"Agent presence"},
 {key:"retention",id:"admin-nav-retention",label:"Retention & compliance"},
 {key:"sla",id:"admin-nav-sla",label:"SLA & performance"},
 {key:"saved-replies",id:"admin-nav-saved-replies",label:"Agent saved replies"},
 {key:"quality",id:"admin-nav-quality",label:"Ticket quality review"},
 {key:"satisfaction",id:"admin-nav-satisfaction",label:"Customer satisfaction"},
 {key:"retention-history",id:"admin-nav-retention-history",label:"Retention hold history"},
 {key:"reliability",id:"admin-nav-reliability",label:"Reliability"},
 {key:"contact-inquiries",id:"admin-nav-contact-inquiries",label:"Contact inbox"}
];
let activeAdminModule=null;
let contactInquiryCache=[];
async function refreshContactInquiries(){
 const rows=$("contactInquiryRows");
 if(!rows)return;
 try{
  const query=new URLSearchParams({
   status:$("contactInquiryStatus").value,
   q:$("contactInquirySearch").value.trim(),
   limit:"100"
  });
  const data=await api("/v1/admin/contact-inquiries?"+query.toString());
  const items=Array.isArray(data.items)?data.items:[];
  contactInquiryCache=items;
  $("contactInquiryCount").textContent=Number(data.total||0)+" inquiries";
  rows.innerHTML=items.length?items.map(item=>{
   const statusClass=item.status==="new"?"effective-off":item.status==="in_progress"?"manual-off":item.status==="resolved"?"effective-on":"manual-off";
   const message=String(item.message||"");
   const excerpt=message.length>140?message.slice(0,140)+"…":message;
   const attachments=Array.isArray(item.attachments)?item.attachments:[];
   const attachmentLinks=attachments.map(file=>'<a class="contact-inquiry-attachment" href="/v1/admin/contact-inquiries/'+encodeURIComponent(item.inquiryId)+'/attachments/'+encodeURIComponent(file.attachmentId)+'" target="_blank" rel="noopener noreferrer"><i class="fa-solid fa-paperclip" aria-hidden="true"></i> '+esc(file.fileName)+' · '+Math.ceil(Number(file.byteSize||0)/1024)+' KB</a>').join("");
   const statusOptions=["new","in_progress","resolved","spam"].map(value=>'<option value="'+value+'"'+(item.status===value?" selected":"")+'>'+({new:"New",in_progress:"In progress",resolved:"Resolved",spam:"Spam"}[value])+'</option>').join("");
   return '<tr data-contact-inquiry-row="'+esc(item.inquiryId)+'">'+
    '<td><strong>'+esc(item.referenceCode)+'</strong><small class="contact-inquiry-date">'+esc(date(item.createdAt))+'</small></td>'+
    '<td><strong>'+esc(item.name)+'</strong><small class="contact-inquiry-email"><a href="mailto:'+encodeURIComponent(item.email)+'">'+esc(item.email)+'</a></small></td>'+
    '<td><strong>'+esc(item.subject)+'</strong><details class="contact-inquiry-message"><summary>'+esc(excerpt)+'</summary><p>'+esc(message)+'</p></details>'+(attachmentLinks?'<div class="contact-inquiry-attachments">'+attachmentLinks+'</div>':'')+'</td>'+
    '<td><span class="presence-pill '+statusClass+'">'+esc(item.status.replace("_"," "))+'</span></td>'+
    '<td>'+esc(date(item.updatedAt))+'</td>'+
    '<td><select data-contact-inquiry-status aria-label="Set status for '+esc(item.referenceCode)+'">'+statusOptions+'</select><button type="button" class="replay" data-contact-inquiry-save="'+esc(item.inquiryId)+'" data-version="'+Number(item.version||1)+'">Save</button></td>'+
   '</tr>';
  }).join(""):'<tr><td colspan="6" class="empty">No contact inquiries match this filter.</td></tr>';
 }catch(error){
  $("contactInquiryCount").textContent="Unavailable";
  rows.innerHTML='<tr><td colspan="6" class="empty">'+esc(error.message||"Contact inquiries could not be loaded.")+'</td></tr>';
 }
}
function buildAdminModuleViews(){
 const dashboard=$("dashboard");
 if(!dashboard||dashboard.dataset.moduleViewsBuilt==="true")return;
 const original=Array.from(dashboard.children);
 const starts=adminModules.map(module=>original.findIndex(node=>node.id===module.id||node.querySelector('[id="'+module.id+'"]')));
 if(starts.some(index=>index<0))return;
 for(let i=0;i<adminModules.length;i++){
  const module=adminModules[i],start=starts[i],end=i+1<starts.length?starts[i+1]:original.length;
  if(end<=start)continue;
  const view=document.createElement("section");
  view.className="admin-module-view";
  view.dataset.adminView=module.key;
  view.setAttribute("aria-label",module.label);
  view.hidden=true;
  dashboard.insertBefore(view,original[start]);
  for(let n=start;n<end;n++)view.appendChild(original[n]);
 }
 dashboard.dataset.moduleViewsBuilt="true";
 dashboard.addEventListener("click",event=>{
  const link=event.target.closest('a[href^="#admin-nav-"]');
  if(!link||!dashboard.contains(link))return;
  const target=link.getAttribute("href").slice(1);
  const module=adminModules.find(item=>item.id===target);
  if(!module)return;
  event.preventDefault();
  activateAdminModule(module.key,true);
 });
 $("adminBackToOverview")?.addEventListener("click",()=>{
  adminModules.forEach(module=>{const view=dashboard.querySelector('[data-admin-view="'+module.key+'"]');if(view)view.hidden=true;});
  activeAdminModule=null;
  $("adminModuleStatus").textContent="Choose a module to open its controls. Your operational overview remains available above.";
  $("adminBackToOverview").hidden=true;
  dashboard.querySelectorAll(".admin-section-nav a").forEach(link=>link.removeAttribute("aria-current"));
  history.replaceState(null,"",location.pathname+location.search);
  $("adminWorkspaceTitle")?.scrollIntoView({behavior:"smooth",block:"start"});
 });
 const requestedModule=new URLSearchParams(location.search).get("module");
 const standaloneModule=adminModules.find(module=>module.key===requestedModule);
 if(standaloneModule)activateAdminModulePage(standaloneModule.key);
 else{
  const initial=location.hash.slice(1);
  const initialModule=adminModules.find(module=>module.id===initial);
  if(initialModule)activateAdminModule(initialModule.key,false);
 }
}
function activateAdminModulePage(key){
 const dashboard=$("dashboard"),module=adminModules.find(item=>item.key===key);
 if(!dashboard||!module)return;
 document.body.classList.add("admin-module-page");
 dashboard.querySelector(".admin-workspace")?.setAttribute("hidden","");
 dashboard.querySelector(".admin-section-nav")?.setAttribute("hidden","");
 dashboard.querySelector(".admin-module-toolbar")?.setAttribute("hidden","");
 adminModules.forEach(item=>{
  const view=dashboard.querySelector('[data-admin-view="'+item.key+'"]');
  if(view)view.hidden=item.key!==key;
 });
 const view=dashboard.querySelector('[data-admin-view="'+key+'"]');
 if(!view)return;
 const back=document.createElement("a");
 back.className="admin-module-back";
 back.href="/admin.html";
 back.innerHTML='<i class="fa-solid fa-arrow-left" aria-hidden="true"></i> Back to administration';
 view.insertBefore(back,view.firstChild);
 const hero=document.querySelector("main>.hero");
 if(hero){
  const title=hero.querySelector("h1"),eyebrow=hero.querySelector("p"),description=hero.querySelector("span");
  if(title)title.textContent=module.label;
  if(eyebrow)eyebrow.textContent="ADMINISTRATION / WORKSPACE";
  if(description)description.textContent="Focused controls and information for this module.";
 }
 document.title=module.label+" · Administration · HelpCenter";
 activeAdminModule=key;
 loadAdminModule(key);
}
function activateAdminModule(key,scroll){
 const dashboard=$("dashboard"),module=adminModules.find(item=>item.key===key);
 if(!dashboard||!module)return;
 adminModules.forEach(item=>{
  const view=dashboard.querySelector('[data-admin-view="'+item.key+'"]');
  if(view)view.hidden=item.key!==key;
 });
 activeAdminModule=key;
 $("adminModuleStatus").textContent=module.label+" · module controls";
 $("adminBackToOverview").hidden=false;
 dashboard.querySelectorAll(".admin-section-nav a").forEach(link=>{
  if(link.getAttribute("href")==="#"+module.id)link.setAttribute("aria-current","page");
  else link.removeAttribute("aria-current");
 });
 if(history.replaceState)history.replaceState(null,"",location.pathname+location.search+"#"+module.id);
 if(scroll)dashboard.querySelector('[data-admin-view="'+key+'"]')?.scrollIntoView({behavior:"smooth",block:"start"});
 loadAdminModule(key);
}
const esc=v=>String(v==null?"":v).replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
let refreshTimer=null,toastTimer=null,loading=false;
let retentionCursor=null,retentionLoading=false,retentionHistoryCursor=null,retentionHistoryLoading=false;
function toast(message){$("toast").textContent=message;$("toast").classList.add("show");clearTimeout(toastTimer);toastTimer=setTimeout(()=>$("toast").classList.remove("show"),2800);}
function date(value){if(!value)return "—";const d=new Date(value);return Number.isNaN(d.getTime())?"—":d.toLocaleString(undefined,{dateStyle:"medium",timeStyle:"short"});}
function age(value){if(!value)return "—";const ms=Date.now()-new Date(value).getTime();if(!Number.isFinite(ms)||ms<0)return date(value);const mins=Math.floor(ms/60000);if(mins<60)return mins+" min";const hours=Math.floor(mins/60);if(hours<48)return hours+" hr "+(mins%60)+" min";return Math.floor(hours/24)+" days";}
async function api(path,options){const response=await fetch(path,Object.assign({},options||{},{credentials:"same-origin",headers:Object.assign({"Content-Type":"application/json"},(options&&options.headers)||{})}));const body=await response.json().catch(()=>({}));if(!response.ok)throw new Error(body.message||body.error||"Request failed ("+response.status+")");return body.data;}
async function signOut(button) {
  if (button) button.disabled = true;
  try {
    const response = await fetch("/v1/session/logout", {
      method: "POST",
      credentials: "same-origin",
      cache: "no-store",
      headers: { "Content-Type": "application/json" },
      body: "{}"
    });
    const body = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(body.message || "Sign out failed.");
    location.assign("/");
  } catch (error) {
    if (button) button.disabled = false;
    toast(error instanceof Error ? error.message : "Sign out failed.");
  }
}
function inlineKnowledgeMarkdown(text){
 let out=esc(text);
 out=out.replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g,(_,label,url)=>'<a href="'+url.replace(/&amp;/g,"&")+'" target="_blank" rel="noopener noreferrer">'+label+'</a>');
 out=out.replace(/\x60([^\x60]+)\x60/g,"<code>$1</code>");
 out=out.replace(/\*\*([^*]+)\*\*/g,"<strong>$1</strong>");
 out=out.replace(/\*([^*]+)\*/g,"<em>$1</em>");
 out=out.replace(/~~([^~]+)~~/g,"<del>$1</del>");
 return out;
}
function renderKnowledgeMarkdown(markdown){
 const lines=String(markdown||"").replace(/\r/g,"").split("\n");
 let html="",paragraph=[],list=null,code=false,codeLines=[];
 const flushParagraph=()=>{if(paragraph.length){html+="<p>"+paragraph.map(inlineKnowledgeMarkdown).join("<br>")+"</p>";paragraph=[];}};
 const flushList=()=>{if(list){html+="</"+list+">";list=null;}};
 for(const line of lines){
  if(line.trim().startsWith("\x60\x60\x60")){
   flushParagraph();flushList();
   if(code){html+="<pre><code>"+esc(codeLines.join("\n"))+"</code></pre>";codeLines=[];code=false;}else code=true;
   continue;
  }
  if(code){codeLines.push(line);continue;}
  if(!line.trim()){flushParagraph();flushList();continue;}
  const heading=/^(#{1,3})\s+(.+)$/.exec(line);
  if(heading){flushParagraph();flushList();const level=heading[1].length;html+="<h"+level+">"+inlineKnowledgeMarkdown(heading[2])+"</h"+level+">";continue;}
  const quote=/^>\s?(.*)$/.exec(line);
  if(quote){flushParagraph();flushList();html+="<blockquote>"+inlineKnowledgeMarkdown(quote[1])+"</blockquote>";continue;}
  const unordered=/^\s*[-*+]\s+(.+)$/.exec(line),ordered=/^\s*\d+[.)]\s+(.+)$/.exec(line);
  if(unordered||ordered){flushParagraph();const kind=unordered?"ul":"ol";if(list!==kind){flushList();list=kind;html+="<"+kind+">";}html+="<li>"+inlineKnowledgeMarkdown((unordered||ordered)[1])+"</li>";continue;}
  flushList();paragraph.push(line);
 }
 flushParagraph();flushList();
 if(code)html+="<pre><code>"+esc(codeLines.join("\n"))+"</code></pre>";
 return html||"<p>Nothing to preview yet.</p>";
}
function refreshKnowledgeMarkdownPreview(textareaId,previewId){
 const textarea=$(textareaId),preview=$(previewId);
 if(textarea&&preview)preview.innerHTML=renderKnowledgeMarkdown(textarea.value);
}
function refreshKnowledgeMarkdownPreviews(){
 refreshKnowledgeMarkdownPreview("knowledgeBody","knowledgeBodyPreview");
 refreshKnowledgeMarkdownPreview("knowledgeFaqAnswer","knowledgeFaqAnswerPreview");
}
function applyKnowledgeMarkdownAction(textarea,action){
 const value=textarea.value,start=textarea.selectionStart,end=textarea.selectionEnd;
 const selected=value.slice(start,end),fallback=selected||"text";
 let insertion="",selectionOffset=0,selectionLength=0;
 if(action==="bold"||action==="italic"||action==="code"){
  const left=action==="bold"?"**":action==="italic"?"*":"\x60",right=left;
  insertion=left+fallback+right;selectionOffset=left.length;selectionLength=fallback.length;
 }else if(action==="link"){
  const label=selected||"link text",url="https://example.com";
  insertion="["+label+"]("+url+")";selectionOffset=label.length+3;selectionLength=url.length;
 }else if(action==="heading"){
  insertion="## "+(selected||"Heading");selectionOffset=3;selectionLength=(selected||"Heading").length;
 }else if(action==="bullet"||action==="numbered"||action==="quote"){
  const lines=(selected||"List item").split("\n");
  const prefix=action==="bullet"?"- ":action==="numbered"?"1. ":"> ";
  insertion=lines.map(line=>prefix+line).join("\n");selectionOffset=0;selectionLength=insertion.length;
 }else return;
 textarea.setRangeText(insertion,start,end,"end");
 textarea.focus();
 const caret=start+selectionOffset;
 textarea.setSelectionRange(caret,caret+selectionLength);
 textarea.dispatchEvent(new Event("input",{bubbles:true}));
}
function metric(id,value){$(id).textContent=Number(value||0).toLocaleString();}
function setOverviewMetric(key,value,hint,attention=false){
 const valueNode=$("adminOverview"+key),hintNode=$("adminOverview"+key+"Hint");
 if(!valueNode||!hintNode)return;
 valueNode.textContent=typeof value==="number"?value.toLocaleString():String(value??"—");
 hintNode.textContent=hint||"";
 const card=valueNode.closest(".admin-overview-card");
 if(card)card.classList.toggle("needs-attention",!!attention);
}
function render(data){
 const events=data.events||{},recipients=data.recipients||{},dead=Array.isArray(data.deadLetters)?data.deadLetters:[];
 metric("pending",events.pending);metric("processing",events.processing);metric("delivered",events.delivered);metric("dead",events.dead);
 metric("rPending",recipients.pending);metric("rDelivered",recipients.delivered);metric("rDead",recipients.dead);metric("rAttempts",recipients.attempts);
 $("oldest").textContent=data.oldestPendingAt?age(data.oldestPendingAt)+" · "+date(data.oldestPendingAt):"No pending events";
 $("deadCount").textContent=dead.length+" events";
 $("deadRows").innerHTML=dead.length?dead.map(item=>'<tr><td class="event">'+esc(item.eventId)+'</td><td>'+esc(item.eventType)+'</td><td>'+esc(item.aggregateType)+'<br><small>'+esc(item.aggregateId)+'</small></td><td>'+esc(item.attempts)+'</td><td>'+esc(item.deadRecipients||0)+'</td><td>'+esc(date(item.createdAt))+'</td><td class="error-cell">'+esc(item.lastError||"No error detail")+'</td><td><button class="replay" type="button" data-replay="'+esc(item.eventId)+'">Replay</button></td></tr>').join(""):'<tr><td colspan="8" class="empty">No dead-letter events. The queue is clear.</td></tr>';
 const push=data.webPush||{},pd=push.deliveries||{},ps=push.subscriptions||{};
 metric("pushPending",pd.pending);metric("pushReady",pd.ready);metric("pushLeased",pd.leased);metric("pushDelivered",pd.delivered);metric("pushDead",pd.dead);metric("pushActive",ps.active);
 $("pushOldest").textContent=push.oldestPendingAt?"Oldest queued "+age(push.oldestPendingAt):"No pending deliveries";
 $("pushReadyAge").textContent=push.oldestReadyAt?"Overdue since "+age(push.oldestReadyAt):"No overdue deliveries";
 $("pushSubscriptionIssues").textContent=Number(ps.revoked||0)+" revoked · "+Number(ps.expired||0)+" expired · "+Number(ps.repeatedFailures||0)+" repeated failures";
 const pushProblems=Number(pd.dead||0)+Number(pd.ready||0)+Number(ps.repeatedFailures||0)+Number(ps.expired||0);
 $("pushHealth").textContent=pushProblems?"Attention required":"No queue issues detected";
 $("pushHealth").className=pushProblems?"push-health warning-text":"push-health healthy-text";
 const recentPushFailures=Array.isArray(push.recentFailures)?push.recentFailures:[];
 $("pushFailureCount").textContent=recentPushFailures.length+" deliveries";
 $("pushFailureRows").innerHTML=recentPushFailures.length?recentPushFailures.map(item=>{
  const dead=item.deliveryStatus==="dead";
  const audience=item.principalType==="customer"?"Customer":item.principalType==="agent"?"Agent":String(item.principalType||"Staff");
  const target=item.ticketNumber?"#"+item.ticketNumber:item.liveChatId?"Live chat "+item.liveChatId:String(item.aggregateId||"—");
  const stateClass=dead?"manual-off":"effective-off";
  const stateLabel=dead?"Dead letter":"Retry scheduled";
  const action=dead?'<button type="button" class="replay" data-push-retry-event="'+esc(item.eventId)+'" data-push-retry-subscription="'+esc(item.subscriptionId)+'">Retry</button>':"Worker scheduled";
  return '<tr><td class="event">'+esc(item.eventType)+'<br><small>'+esc(item.eventId)+'</small></td><td>'+esc(audience)+'</td><td>'+esc(target)+'</td><td><span class="presence-pill '+stateClass+'">'+stateLabel+'</span></td><td>'+esc(item.attempts)+'</td><td class="error-cell">'+esc(item.lastError||"No error detail recorded")+'</td><td>'+esc(date(item.availableAt))+'</td><td>'+action+'</td></tr>';
 }).join(""):'<tr><td colspan="8" class="empty">No dead or retrying browser push deliveries. The queue is clear.</td></tr>';
 setOverviewMetric("Outbox",Number(events.pending||0),Number(events.processing||0)+" currently processing · "+(data.oldestPendingAt?"Oldest "+age(data.oldestPendingAt):"No pending age"),Number(events.pending||0)>0);
 setOverviewMetric("Dead",Number(events.dead||0),Number(recipients.dead||0)+" dead recipients require review",Number(events.dead||0)>0);
 setOverviewMetric("Push",Number(pd.pending||0),Number(pd.ready||0)+" ready to retry · "+Number(pd.dead||0)+" dead",Number(pd.ready||0)+Number(pd.dead||0)>0);
 $("updated").textContent="Updated "+new Date().toLocaleTimeString();
}

async function refreshAttachmentScans(){
  const rows=$("attachmentScanRows");
  try{
    const data=await api("/v1/admin/attachment-scans?limit=25");
    const counts=data.counts||{};
    metric("scanPending",counts.pending);metric("scanPendingDue",counts.pendingDue);
    metric("scanBackoff",counts.pendingBackoff);metric("scanClean",counts.clean);
    metric("scanRejected",counts.rejected);metric("scanError",counts.error);
    $("scanOldest").textContent=data.oldestPendingAt?age(data.oldestPendingAt)+" · "+date(data.oldestPendingAt):"No pending attachments";
    const failures=Array.isArray(data.recentFailures)?data.recentFailures:[];
    const needsAttention=Number(counts.pendingDue||0)+Number(counts.rejected||0)+Number(counts.error||0);
    setOverviewMetric("Scans",needsAttention,Number(counts.pendingDue||0)+" due · "+Number(counts.rejected||0)+" rejected · "+Number(counts.error||0)+" errors",needsAttention>0||data.scannerConfigured!==true);
    if(data.scannerConfigured!==true){
      $("attachmentScanHealth").textContent="Scanner service binding missing · quarantine enforced";
      $("attachmentScanHealth").className="warning-text";
    }else{
      $("attachmentScanHealth").textContent=needsAttention?needsAttention+" items need attention":"Service binding configured · no immediate scan failures";
      $("attachmentScanHealth").className=needsAttention?"warning-text":"healthy-text";
    }
    const historyRows=$("attachmentScanHistoryRows");
    const history=Array.isArray(data.recentEvents)?data.recentEvents:[];
    historyRows.innerHTML=history.length?history.map(item=>{
      const outcome=String(item.outcome||"unknown");
      const pillClass=outcome==="clean"?"effective-on":outcome==="failed"||outcome==="rejected"?"manual-off":"manual-on";
      return '<tr><td class="event">'+esc(item.fileName||"Attachment")+'<br><small>'+esc(item.attachmentId)+'</small></td>'+
        '<td><span class="presence-pill '+pillClass+'">'+esc(outcome)+'</span></td>'+
        '<td>'+esc(item.attemptNumber==null?"—":item.attemptNumber)+'</td>'+
        '<td class="error-cell">'+esc(item.errorCode||"—")+'</td><td>'+esc(date(item.createdAt))+'</td>'+
        '<td>'+esc(item.actorPrincipalId||"Scanner worker")+'</td></tr>';
    }).join(""):'<tr><td colspan="6" class="empty">No scan history has been recorded yet.</td></tr>';
    rows.innerHTML=failures.length?failures.map(item=>{
      const canRescan=item.scanStatus==="rejected"||(item.scanStatus==="pending"&&Number(item.scanAttempts)>0);
      return '<tr><td class="event">'+esc(item.fileName||"Attachment")+'<br><small>'+esc(item.attachmentId)+'</small></td>'+
        '<td><span class="presence-pill '+(item.scanStatus==="rejected"?"manual-off":"effective-off")+'">'+esc(item.scanStatus)+'</span></td>'+
        '<td>'+Number(item.scanAttempts||0)+'</td><td class="error-cell">'+esc(item.lastError||"No error recorded")+'</td>'+
        '<td>'+esc(item.nextAttemptAt?date(item.nextAttemptAt):"Ready for retry")+'</td><td>'+esc(date(item.createdAt))+'</td>'+
        '<td>'+(canRescan?'<button type="button" class="replay" data-attachment-rescan="'+esc(item.attachmentId)+'">Rescan</button>':"—")+'</td></tr>';
    }).join(""):'<tr><td colspan="7" class="empty">No failed or rejected attachments. The quarantine queue is clear.</td></tr>';
  }catch(error){
    $("attachmentScanHealth").textContent="Diagnostics unavailable";
    $("attachmentScanHealth").className="warning-text";
    rows.innerHTML='<tr><td colspan="7" class="empty">'+esc(error.message)+'</td></tr>';
    $("attachmentScanHistoryRows").innerHTML='<tr><td colspan="6" class="empty">Scan history unavailable</td></tr>';
  }
}

async function refreshAgents(){
 const data=await api("/v1/admin/agents/presence");
 const agents=Array.isArray(data.items)?data.items:[];
 const available=agents.filter(agent=>agent.effectiveAvailable===true).length;
 setOverviewMetric("Agents",available,agents.length+" active team members · "+(agents.length-available)+" not currently routable",available===0&&agents.length>0);
 $("agentCount").textContent=agents.length+" agents";
 $("agentRows").innerHTML=agents.length?agents.map(agent=>{
  const schedule=agent.dailyAvailableFrom&&agent.dailyAvailableUntil?agent.dailyAvailableFrom+"–"+agent.dailyAvailableUntil+" ("+agent.timezone+")":"No daily restriction";
  const ticketLoad=Number(agent.openTickets||0)+" / "+Number(agent.maxActiveTickets||1);
  return '<tr><td class="event">'+esc(agent.displayName)+'<br><small>'+esc(agent.principalId)+'</small></td><td>'+esc((agent.roles||[]).join(", "))+'</td><td><span class="presence-pill '+(agent.isAvailable?"manual-on":"manual-off")+'">'+(agent.isAvailable?"On":"Off")+'</span></td><td><span class="presence-pill '+(agent.effectiveAvailable?"effective-on":"effective-off")+'">'+(agent.effectiveAvailable?"Available":"Not routable")+'</span></td><td>'+esc(schedule)+'</td><td>'+esc(agent.activeLiveChats)+'</td><td>'+esc(ticketLoad)+'</td><td>'+esc(date(agent.updatedAt||agent.lastSeenAt))+'</td></tr>';
 }).join(""):'<tr><td colspan="8" class="empty">No active support agents found.</td></tr>';
}
async function refreshAccounts(){
 const data=await api("/v1/admin/agents");const agents=Array.isArray(data.items)?data.items:[];
 $("accountCount").textContent=agents.length+" accounts";
 $("accountRows").innerHTML=agents.length?agents.map(a=>'<tr><td class="event">'+esc(a.displayName)+'<br><small>'+esc(a.principalId)+'</small></td><td>'+esc(a.email||"—")+'</td><td><select data-role="'+esc(a.principalId)+'"><option value="agent" '+(a.role==="agent"?"selected":"")+'>Agent</option><option value="supervisor" '+(a.role==="supervisor"?"selected":"")+'>Supervisor</option><option value="admin" '+(a.role==="admin"?"selected":"")+'>Admin</option></select></td><td>'+esc(a.status)+'</td><td><input type="number" min="1" max="100" step="1" required value="'+esc(a.maxActiveTickets||1)+'" data-capacity="'+esc(a.principalId)+'" aria-label="Maximum active tickets for '+esc(a.displayName)+'"></td><td>'+esc(date(a.createdAt))+'</td><td><button type="button" class="replay" data-save-agent="'+esc(a.principalId)+'">Save</button> <button type="button" class="replay" data-status-agent="'+esc(a.principalId)+'" data-status="'+(a.status==="active"?"suspended":"active")+'">'+(a.status==="active"?"Suspend":"Reactivate")+'</button></td></tr>').join(""):'<tr><td colspan="7" class="empty">No agent accounts found.</td></tr>';
}

async function refreshInvitations(){
 const data=await api("/v1/admin/invitations");const items=Array.isArray(data.items)?data.items:[];
 $("invitationCount").textContent=items.length+" invitations";
 $("invitationRows").innerHTML=items.length?items.map(item=>'<tr><td class="event">'+esc(item.email)+'</td><td>'+esc(item.displayName)+'</td><td>'+esc(item.role)+'</td><td><span class="presence-pill '+(item.status==="pending"?"effective-on":"manual-off")+'">'+esc(item.status)+'</span></td><td>'+esc(new Date(Number(item.expiresAt)*1000).toLocaleString())+'</td><td>'+(item.status==="pending"?'<button type="button" class="replay" data-revoke-invite="'+esc(item.invitationId)+'">Revoke</button>':'—')+'</td></tr>').join(""):'<tr><td colspan="6" class="empty">No staff invitations yet.</td></tr>';
}

async function refreshRetentionHolds(append){
 if(retentionLoading)return;retentionLoading=true;
 const params=new URLSearchParams({status:$("retentionStatus").value,search:$("retentionSearch").value.trim(),limit:"25"});
 if(append&&retentionCursor){params.set("before",retentionCursor.before);params.set("beforeId",retentionCursor.beforeId);}
 try{
  const data=await api("/v1/admin/tickets/retention-holds?"+params.toString());
  const items=Array.isArray(data.items)?data.items:[];
  const current=append?Number($("retentionCount").dataset.total||0):0;
  const total=current+items.length;$("retentionCount").dataset.total=String(total);$("retentionCount").textContent=total+" held tickets";
  const rowHtml=items.map(item=>'<tr><td class="event">'+esc(item.ticketNumber)+'<br><small>'+esc(item.ticketId)+'</small></td><td>'+esc(item.subject)+'</td><td>'+esc(item.status)+'</td><td>'+esc(date(item.holdAt))+'</td><td>'+esc(item.placedBy||"Unknown")+'</td><td class="retention-reason">'+esc(item.reason||"No reason recorded")+'</td></tr>').join("");
  if(!append)$("retentionRows").innerHTML=rowHtml||'<tr><td colspan="6" class="empty">No active retention holds match these filters.</td></tr>';
  else if(rowHtml)$("retentionRows").insertAdjacentHTML("beforeend",rowHtml);
  retentionCursor=data.nextCursor||null;$("retentionMore").hidden=!retentionCursor;
  $("retentionPage").textContent=total+" shown"+(retentionCursor?" · more available":" · all results loaded");
 }catch(error){if(!append)$("retentionRows").innerHTML='<tr><td colspan="6" class="empty">'+esc(error.message)+'</td></tr>';$("retentionMore").hidden=true;$("retentionPage").textContent="Unable to load holds";}
 finally{retentionLoading=false;}
}
async function refreshRetentionPolicy(){
 try{const data=await api("/v1/admin/tickets/retention-policy");$("retentionDays").value=String(data.retentionDays);$("retentionPolicyMeta").textContent="Last updated "+date(data.updatedAt)+(data.updatedBy?" · by "+data.updatedBy:"");}
 catch(error){$("retentionPolicyMeta").textContent=error.message;}
}
async function refreshRetentionPreview(){
 $("retentionPreviewRows").innerHTML='<tr><td colspan="3" class="empty">Loading preview…</td></tr>';
 try{const data=await api("/v1/admin/tickets/retention-preview?limit=50");
  $("retentionPreviewSummary").textContent=data.totalEligible+" archived tickets meet the "+data.retentionDays+"-day threshold (cutoff "+date(data.cutoff)+"). "+(data.automaticDeletionEnabled?"":"No automatic deletion is enabled.");
  $("retentionPreviewRows").innerHTML=data.items.length?data.items.map(item=>'<tr><td class="event">'+esc(item.ticketNumber)+'<br><small>'+esc(item.ticketId)+'</small></td><td>'+esc(item.subject)+'</td><td>'+esc(date(item.lastUpdated))+'</td></tr>').join(""):'<tr><td colspan="3" class="empty">No archived tickets currently meet this policy.</td></tr>';
 }catch(error){$("retentionPreviewSummary").textContent="Preview unavailable";$("retentionPreviewRows").innerHTML='<tr><td colspan="3" class="empty">'+esc(error.message)+'</td></tr>';}
}
async function refreshSlaPolicy(){
 try{const data=await api("/v1/admin/tickets/sla-policy");const targets=Array.isArray(data.targets)?data.targets:[];
 $("slaPolicyRows").innerHTML=targets.map(item=>'<tr data-sla-priority="'+esc(item.priority)+'"><td><strong>'+esc(item.priority.toUpperCase())+'</strong></td><td><input type="number" min="1" max="10080" step="1" required data-sla-response value="'+Number(item.firstResponseMinutes)+'"></td><td><input type="number" min="1" max="43200" step="1" required data-sla-resolution value="'+Number(item.resolutionMinutes)+'"></td><td>v'+Number(item.version)+'</td></tr>').join("");
 $("slaPolicyMeta").textContent="Targets are elapsed minutes. Changes are versioned and apply only to newly created tickets.";
 }catch(error){$("slaPolicyMeta").textContent=error.message;$("slaPolicyRows").innerHTML='<tr><td colspan="4" class="empty">'+esc(error.message)+'</td></tr>';}
}
async function refreshSlaPolicyHistory(){
 try{const data=await api("/v1/admin/tickets/sla-policy-history?limit=50");const history=Array.isArray(data.history)?data.history:[];const impact=data.impact||{};const rows=Array.isArray(impact.byPriority)?impact.byPriority:[];
 $("slaPolicyImpactCount").textContent=Number(impact.totalAffectedTickets||0)+" open tickets on older SLA versions";
 $("slaPolicyHistoryRows").innerHTML=history.length?history.map(item=>{const targets=Array.isArray(item.targets)?item.targets:[];const summary=targets.map(t=>esc(t.priority)+": "+Number(t.firstResponseMinutes)+"m / "+Number(t.resolutionMinutes)+"m").join(" · ");return '<tr><td>'+esc(date(item.createdAt))+'</td><td>'+esc(item.actorName||item.actorPrincipalId||"System")+'</td><td>'+summary+'</td></tr>';}).join(""):'<tr><td colspan="3" class="empty">No SLA target changes recorded yet.</td></tr>';
 $("slaPolicyImpactRows").innerHTML=rows.length?rows.map(item=>'<tr><td>'+esc(item.priority)+'</td><td>'+Number(item.affectedTickets||0)+'</td><td>v'+Number(item.oldestAppliedVersion||0)+'</td><td>v'+Number(item.currentVersion||0)+'</td></tr>').join(""):'<tr><td colspan="4" class="empty">No open tickets are using an older priority-policy version.</td></tr>';
 $("slaPolicyHistoryMeta").textContent=history.length+" policy changes shown · Existing ticket deadlines remain immutable.";
 }catch(error){$("slaPolicyHistoryMeta").textContent=error.message;$("slaPolicyHistoryRows").innerHTML='<tr><td colspan="3" class="empty">'+esc(error.message)+'</td></tr>';$("slaPolicyImpactCount").textContent="Impact unavailable";}
}
async function refreshSlaBusinessHours(){
 try{const data=await api("/v1/admin/tickets/sla-business-hours");
 $("slaBusinessHoursEnabled").checked=!!data.enabled;$("slaBusinessHoursTimezone").value=data.timezone||"UTC";
 $("slaBusinessHoursStart").value=data.startTime||"09:00";$("slaBusinessHoursEnd").value=data.endTime||"17:00";
 $("slaBusinessHoursHolidays").value=(data.holidays||[]).join(", ");
 document.querySelectorAll('input[name="slaWeekday"]').forEach(input=>input.checked=(data.weekdays||[]).includes(Number(input.value)));
 $("slaBusinessHoursMeta").textContent="Calendar v"+Number(data.version||1)+". Time zone: "+data.timezone+". Existing ticket deadlines are not recalculated.";
 }catch(error){$("slaBusinessHoursMeta").textContent=error.message;}
}
async function runSlaDeadlinePreview(event){
 event.preventDefault();const button=$("runSlaPreview");const output=$("slaPreviewResult");button.disabled=true;output.textContent="Calculating…";
 try{const raw=$("slaPreviewCreatedAt").value;if(!raw)throw new Error("Choose a ticket creation time.");const createdAt=new Date(raw).toISOString();const params=new URLSearchParams({priority:$("slaPreviewPriority").value,createdAt});const data=await api("/v1/admin/tickets/sla-preview?"+params.toString());
 output.innerHTML='<div class="retention-summary"><strong>First response due:</strong> '+esc(date(data.firstResponseDueAt))+'<br><strong>Resolution due:</strong> '+esc(date(data.resolutionDueAt))+'<br><strong>Calendar:</strong> '+(data.businessHoursEnabled?'Business hours ('+esc(data.timezone)+')':'Elapsed time')+'<br><strong>Policy version:</strong> '+esc(data.slaPolicyVersion)+'</div>';
 }catch(error){output.textContent=error.message;}finally{button.disabled=false;}
}
async function refreshSlaAnalytics(){
 const days=Number($("slaAnalyticsDays").value||30);
 try{const data=await api("/v1/admin/tickets/sla-analytics?days="+days);const totals=data.totals||{},escs=data.escalations||{},delivery=data.notificationDelivery||{};
 $("slaAnalyticsWindow").textContent="Last "+days+" days";
 $("slaAnalyticsSummary").textContent=Number(totals.totalBreaches||0)+" breaches across "+Number(totals.affectedTickets||0)+" tickets · "+Number(totals.firstResponseBreaches||0)+" first-response · "+Number(totals.resolutionBreaches||0)+" resolution · "+Number(escs.total||0)+" escalation alerts ("+Number(escs.dueSoon||0)+" due soon, "+Number(escs.breached||0)+" breached)";
 const priorities=Array.isArray(data.byPriority)?data.byPriority:[];
 $("slaAnalyticsPriorityRows").innerHTML=priorities.length?priorities.map(item=>'<tr><td>'+esc(item.priority||"Unknown")+'</td><td>'+Number(item.affectedTickets||0)+'</td><td>'+Number(item.firstResponse||0)+'</td><td>'+Number(item.resolution||0)+'</td><td>'+Number(item.total||0)+'</td></tr>').join(""):'<tr><td colspan="5" class="empty">No priority breach data in this period.</td></tr>';
 const daily=Array.isArray(data.daily)?data.daily:[];
 $("slaAnalyticsDailyRows").innerHTML=daily.length?daily.map(item=>'<tr><td>'+esc(item.day)+'</td><td>'+Number(item.firstResponse||0)+'</td><td>'+Number(item.resolution||0)+'</td><td>'+Number(item.total||0)+'</td></tr>').join(""):'<tr><td colspan="4" class="empty">No daily breach data in this period.</td></tr>';
 $("slaAnalyticsDelivery").textContent="SLA notification recipients: "+Number(delivery.recipients||0)+" · "+Number(delivery.delivered||0)+" delivered · "+Number(delivery.pending||0)+" pending · "+Number(delivery.retrying||0)+" retrying · "+Number(delivery.failed||0)+" failed.";
 }catch(error){$("slaAnalyticsSummary").textContent="Unable to load SLA analytics: "+error.message;$("slaAnalyticsPriorityRows").innerHTML='<tr><td colspan="5" class="empty">Analytics unavailable.</td></tr>';$("slaAnalyticsDailyRows").innerHTML='<tr><td colspan="4" class="empty">Analytics unavailable.</td></tr>';}
}
async function refreshSlaBreaches(){
 const params=new URLSearchParams({metric:$("slaBreachMetric").value,search:$("slaBreachSearch").value.trim(),limit:"100"});
 try{const data=await api("/v1/admin/tickets/sla-breaches?"+params.toString());const items=Array.isArray(data.items)?data.items:[];
 $("slaBreachCount").textContent=items.length+" shown";
 const totals={first_response:0,resolution:0};(data.summary||[]).forEach(item=>totals[item.metric]=Number(item.total||0));
 $("slaBreachSummary").textContent="First-response breaches: "+totals.first_response+" · Resolution breaches: "+totals.resolution;
 $("slaBreachRows").innerHTML=items.length?items.map(item=>'<tr><td class="event">'+esc(item.ticketNumber)+'<br><small>'+esc(item.subject)+'</small></td><td>'+(item.metric==="first_response"?"First response":"Resolution")+'</td><td>'+esc(date(item.dueAt))+'</td><td>'+esc(date(item.breachedAt))+'</td><td>'+esc(item.assignedAgentName||"Unassigned")+'</td><td>'+esc(item.ticketStatus)+'</td></tr>').join(""):'<tr><td colspan="6" class="empty">No recorded SLA breaches match these filters.</td></tr>';
 }catch(error){$("slaBreachSummary").textContent="Unable to load SLA summary";$("slaBreachRows").innerHTML='<tr><td colspan="6" class="empty">'+esc(error.message)+'</td></tr>';}
}
async function refreshSlaEscalationPolicy(){
 try{const data=await api("/v1/admin/tickets/sla-escalation-policy");$("slaEscalationEnabled").checked=!!data.enabled;$("slaEscalationWarning").value=Number(data.warningMinutes||30);$("slaEscalationOnBreach").checked=!!data.notifyOnBreach;$("slaEscalationLevels").value=(data.levels||[]).map(level=>level.afterMinutes+":"+level.roles.join(",")).join("\n");$("slaEscalationMeta").textContent="Policy v"+Number(data.version||1)+" · Updated "+date(data.updatedAt)+". Changes apply to future scheduled scans.";
 }catch(error){$("slaEscalationMeta").textContent=error.message;}
}
function deliverySummary(item){
 const count=Number(item.recipientCount||0),delivered=Number(item.deliveredCount||0),pending=Number(item.pendingCount||0),retrying=Number(item.retryingCount||0),failed=Number(item.failedCount||0);
 if(!count)return item.outboxStatus==="dead"?"Event failed":item.outboxStatus==="delivered"?"Delivered (no active recipients)":"Queued · recipient resolution pending";
 const parts=[];if(delivered)parts.push(delivered+" delivered");if(pending)parts.push(pending+" pending");if(retrying)parts.push(retrying+" retrying");if(failed)parts.push(failed+" failed");
 return esc(parts.join(" · ")||item.outboxStatus||"Pending")+(item.lastError?"<br><small title=\""+esc(item.lastError)+"\">Latest error: "+esc(item.lastError.slice(0,90))+"</small>":"");
}
async function refreshSlaEscalations(){
 const params=new URLSearchParams({search:$("slaEscalationSearch").value.trim(),limit:"100"});
 try{const data=await api("/v1/admin/tickets/sla-escalations?"+params.toString());const items=Array.isArray(data.items)?data.items:[];
 $("slaEscalationCount").textContent=items.length+" shown";
 $("slaEscalationRows").innerHTML=items.length?items.map(item=>'<tr><td class="event">'+esc(item.ticketNumber)+'<br><small>'+esc(item.subject)+'</small></td><td>'+(item.metric==="first_response"?"First response":"Resolution")+'</td><td>'+esc(item.stage==="due_soon"?"Due soon":"Breached")+'</td><td>'+esc(date(item.dueAt))+'</td><td>'+esc(date(item.triggeredAt))+'</td><td>'+esc(item.assignedAgentName||"Unassigned")+'</td><td>'+deliverySummary(item)+'</td><td>'+((item.followUpLevels||[]).map(level=>"L"+level.level+" · "+deliverySummary(level)).join("<br>")||"No follow-ups yet")+'</td></tr>').join(""):'<tr><td colspan="8" class="empty">No SLA escalations recorded.</td></tr>';
 }catch(error){$("slaEscalationRows").innerHTML='<tr><td colspan="7" class="empty">'+esc(error.message)+'</td></tr>';}
}
async function refreshTicketSatisfaction(){
 const params=new URLSearchParams({rating:$("ticketSatisfactionRating").value,search:$("ticketSatisfactionSearch").value.trim(),limit:"100"});
 try{
  const data=await api("/v1/admin/ticket-satisfaction?"+params.toString());
  const summary=data.summary||{},distribution=Array.isArray(summary.distribution)?summary.distribution:[];
  $("ticketSatisfactionCount").textContent=Number(summary.total||0)+" responses";
  $("ticketSatisfactionTotal").textContent=Number(summary.total||0);
  $("ticketSatisfactionAverage").textContent=Number(summary.averageRating||0).toFixed(2)+" / 5";
  $("ticketSatisfactionFiveStar").textContent=Number(distribution.find(item=>Number(item.rating)===5)?.count||0);
  $("ticketSatisfactionOneStar").textContent=Number(distribution.find(item=>Number(item.rating)===1)?.count||0);
  $("ticketSatisfactionDistribution").innerHTML=distribution.map(item=>'<div class="satisfaction-bar-row"><span>'+Number(item.rating)+' star</span><div class="satisfaction-bar-track"><i style="width:'+((Number(item.count||0)/Math.max(1,Number(summary.total||0)))*100)+'%"></i></div><strong>'+Number(item.count||0)+'</strong></div>').join("");
  const items=Array.isArray(data.items)?data.items:[];
  $("ticketSatisfactionRows").innerHTML=items.length?items.map(item=>'<tr><td class="event">'+esc(item.ticketNumber)+'<br><small>'+esc(item.subject)+'</small></td><td><strong>'+Number(item.rating)+'/5</strong></td><td class="satisfaction-comment">'+esc(item.comment||"No comment provided")+'</td><td>'+esc(date(item.updatedAt))+'</td></tr>').join(""):'<tr><td colspan="4" class="empty">No ticket satisfaction responses match these filters.</td></tr>';
 }catch(error){
  $("ticketSatisfactionCount").textContent="Unavailable";
  $("ticketSatisfactionRows").innerHTML='<tr><td colspan="4" class="empty">'+esc(error.message)+'</td></tr>';
 }
}
async function refreshCannedResponses(){
 try{const data=await api("/v1/admin/canned-responses"),items=Array.isArray(data.items)?data.items:[];
 $("cannedResponseCount").textContent=items.filter(x=>x.status==="active").length+" active · "+items.length+" total";window.__HC_CANNED_RESPONSES__=items;
 $("cannedResponseRows").innerHTML=items.length?items.map(item=>'<tr data-canned-id="'+esc(item.responseId)+'"><td class="event">'+esc(item.title)+'</td><td>'+esc(item.category)+'</td><td class="canned-response-body">'+esc(item.body.slice(0,180))+'</td><td>'+esc(item.status)+'</td><td>'+esc(date(item.updatedAt))+'</td><td>'+(item.status==="active"?'<button type="button" class="replay" data-canned-edit>Edit</button> <button type="button" class="replay" data-canned-archive>Archive</button>':'Archived')+'</td></tr>').join(""):'<tr><td colspan="6" class="empty">No saved replies have been created.</td></tr>';
 }catch(error){$("cannedResponseCount").textContent="Unavailable";$("cannedResponseRows").innerHTML='<tr><td colspan="6" class="empty">'+esc(error.message)+'</td></tr>';}
}
function resetCannedResponseForm(){$("cannedResponseId").value="";$("cannedResponseVersion").value="";$("cannedResponseTitle").value="";$("cannedResponseCategory").value="General";$("cannedResponseBody").value="";$("cannedResponseSave").textContent="Create saved reply";}
async function refreshQualityReviews(){
 const params=new URLSearchParams({status:$("qualityReviewStatus").value,search:$("qualityReviewSearch").value.trim(),limit:"100"});
 try{const data=await api("/v1/admin/ticket-quality-reviews?"+params.toString());const items=Array.isArray(data.items)?data.items:[];
 $("qualityReviewCount").textContent=items.length+" reviews";
 $("qualityReviewRows").innerHTML=items.length?items.map(item=>'<tr data-quality-review="'+esc(item.reviewId)+'"><td class="event">'+esc(item.ticketNumber)+'<br><small>'+esc(item.subject)+'</small></td><td>'+esc(item.reviewerName||"Unassigned")+'</td><td><select data-quality-status><option value="pending" '+(item.status==="pending"?"selected":"")+'>Pending</option><option value="in_review" '+(item.status==="in_review"?"selected":"")+'>In review</option><option value="completed" '+(item.status==="completed"?"selected":"")+'>Completed</option></select></td><td>'+esc(item.score??"—")+'</td><td>'+esc(item.outcome??"—")+'</td><td>'+esc(date(item.updatedAt))+'</td><td><button class="replay" type="button" data-quality-edit>Review</button></td></tr>').join(""):'<tr><td colspan="7" class="empty">No quality reviews found.</td></tr>';
 }catch(error){$("qualityReviewRows").innerHTML='<tr><td colspan="7" class="empty">'+esc(error.message)+'</td></tr>';}
}
async function refreshRetentionHistory(append){
 if(retentionHistoryLoading)return;retentionHistoryLoading=true;
 const params=new URLSearchParams({search:$("retentionHistorySearch").value.trim(),limit:"25"});
 if(append&&retentionHistoryCursor){params.set("before",retentionHistoryCursor.before);params.set("beforeId",retentionHistoryCursor.beforeId);}
 try{
  const data=await api("/v1/admin/tickets/retention-hold-history?"+params.toString());
  const items=Array.isArray(data.items)?data.items:[];
  const current=append?Number($("retentionHistoryCount").dataset.total||0):0,total=current+items.length;
  $("retentionHistoryCount").dataset.total=String(total);$("retentionHistoryCount").textContent=total+" audit events";
  const rows=items.map(item=>'<tr><td class="event">'+esc(item.ticketNumber||item.ticketId)+'<br><small>'+esc(item.subject||"Ticket record unavailable")+'</small></td><td><span class="retention-action '+(item.action==="ticket.retention_hold.placed"?"placed":"released")+'">'+(item.action==="ticket.retention_hold.placed"?"Hold placed":"Hold released")+'</span></td><td>'+esc(date(item.occurredAt))+'</td><td>'+esc(item.actorName||"Unknown actor")+'</td><td class="retention-reason">'+esc(item.reason||"No reason recorded")+'</td></tr>').join("");
  if(!append)$("retentionHistoryRows").innerHTML=rows||'<tr><td colspan="5" class="empty">No retention hold history matches these filters.</td></tr>';
  else if(rows)$("retentionHistoryRows").insertAdjacentHTML("beforeend",rows);
  retentionHistoryCursor=data.nextCursor||null;$("retentionHistoryMore").hidden=!retentionHistoryCursor;
  $("retentionHistoryPage").textContent=total+" shown"+(retentionHistoryCursor?" · more available":" · all results loaded");
 }catch(error){if(!append)$("retentionHistoryRows").innerHTML='<tr><td colspan="5" class="empty">'+esc(error.message)+'</td></tr>';$("retentionHistoryMore").hidden=true;$("retentionHistoryPage").textContent="Unable to load history";}
 finally{retentionHistoryLoading=false;}
}
async function refresh(silent){
 if(!hasSession)return;
 if(loading)return;
 loading=true;
 $("dashboard").hidden=false;
 $("auth").hidden=true;
 $("refresh").disabled=true;
 $("error").hidden=true;
 const overviewTasks=[
  api("/v1/admin/outbox").then(render),
  refreshAttachmentScans(),
  refreshAgents()
 ];
 const results=await Promise.allSettled(overviewTasks);
 const failed=results.find(result=>result.status==="rejected");
 if(failed){
  $("error").textContent=failed.reason instanceof Error?failed.reason.message:"Some overview information could not be loaded.";
  $("error").hidden=false;
 }
 loading=false;
 $("refresh").disabled=false;
}
let knowledgeAdminInitialized=false;
const knowledgeAdminLoaded=new Set();
let knowledgePopularItems=[];
let knowledgePopularSearchTimer=0;
let knowledgePopularSearchGeneration=0;
let knowledgePopularDraggingId="";

function renderKnowledgePopularSelected(){
 const list=$("knowledgePopularSelected");
 if(!list)return;
 $("knowledgePopularCount").textContent=knowledgePopularItems.length+" of 100 curated";
 if(!knowledgePopularItems.length){
  list.innerHTML='<li class="knowledge-popular-empty">No curated articles yet. Add published articles from the search above; the remaining Popular slots will be filled by article views.</li>';
  return;
 }
 list.innerHTML=knowledgePopularItems.map((item,index)=>{
  const views=Number(item.viewCount??item.views??0);
  return '<li class="knowledge-popular-item" draggable="true" data-popular-id="'+esc(item.articleId)+'" data-popular-index="'+index+'">'+
   '<span class="knowledge-popular-drag" aria-hidden="true"><i class="fa-solid fa-grip-vertical"></i></span>'+
   '<span class="knowledge-popular-rank">'+(index+1)+'</span>'+
   '<span class="knowledge-popular-copy"><strong>'+esc(item.title)+'</strong><small>'+esc(item.summary||item.slug||"Published help article")+' · '+views.toLocaleString()+' views</small></span>'+
   '<span class="knowledge-popular-row-actions">'+
    '<button type="button" class="replay" data-popular-move="up" data-popular-id="'+esc(item.articleId)+'" aria-label="Move '+esc(item.title)+' up"'+(index===0?" disabled":"")+'><i class="fa-solid fa-arrow-up" aria-hidden="true"></i></button>'+
    '<button type="button" class="replay" data-popular-move="down" data-popular-id="'+esc(item.articleId)+'" aria-label="Move '+esc(item.title)+' down"'+(index===knowledgePopularItems.length-1?" disabled":"")+'><i class="fa-solid fa-arrow-down" aria-hidden="true"></i></button>'+
    '<button type="button" class="replay" data-popular-remove="'+esc(item.articleId)+'" aria-label="Remove '+esc(item.title)+' from curated Popular"><i class="fa-solid fa-xmark" aria-hidden="true"></i> Remove</button>'+
   '</span></li>';
 }).join("");
}

function renderKnowledgePopularSearch(items){
 const root=$("knowledgePopularSearchResults");
 if(!root)return;
 const selected=new Set(knowledgePopularItems.map(item=>item.articleId));
 const available=(Array.isArray(items)?items:[]).filter(item=>!selected.has(item.articleId));
 if(!available.length){
  root.innerHTML='<p class="knowledge-popular-hint">No additional published articles matched that search.</p>';
  return;
 }
 root.innerHTML=available.map(item=>'<div class="knowledge-popular-result">'+
  '<span><strong>'+esc(item.title)+'</strong><small>'+esc(item.summary||item.slug||"Published article")+'</small></span>'+
  '<button type="button" class="replay" data-popular-add="'+esc(item.articleId)+'"'+(knowledgePopularItems.length>=100?" disabled":"")+'><i class="fa-solid fa-plus" aria-hidden="true"></i> Add</button>'+
  '</div>').join("");
}

async function refreshKnowledgePopular(){
 const list=$("knowledgePopularSelected");
 if(!list)return;
 list.innerHTML='<li class="knowledge-popular-empty">Loading curated articles…</li>';
 try{
  const data=await api("/v1/admin/knowledge/popular");
  knowledgePopularItems=Array.isArray(data.items)?data.items:[];
  renderKnowledgePopularSelected();
  window.__HC_POPULAR_SEARCH_RESULTS__=[];
  $("knowledgePopularSearchResults").innerHTML='<p class="knowledge-popular-hint">Enter at least 2 characters to find published articles.</p>';
  $("knowledgePopularStatus").textContent="Saved order loaded.";
 }catch(error){
  $("knowledgePopularCount").textContent="Unavailable";
  list.innerHTML='<li class="knowledge-popular-empty">'+esc(error.message||"Curated Popular articles could not be loaded.")+'</li>';
  $("knowledgePopularStatus").textContent="Could not load the saved order.";
 }
}

async function searchKnowledgePopular(){
 const query=$("knowledgePopularSearch").value.trim();
 const generation=++knowledgePopularSearchGeneration;
 const root=$("knowledgePopularSearchResults");
 if(query.length<2){
  root.innerHTML='<p class="knowledge-popular-hint">Enter at least 2 characters to find published articles.</p>';
  return;
 }
 root.innerHTML='<p class="knowledge-popular-hint"><i class="fa-solid fa-spinner fa-spin" aria-hidden="true"></i> Searching published articles…</p>';
 try{
  const data=await api("/v1/admin/knowledge/popular/search?q="+encodeURIComponent(query));
  if(generation!==knowledgePopularSearchGeneration)return;
  window.__HC_POPULAR_SEARCH_RESULTS__=Array.isArray(data.items)?data.items:[];
  renderKnowledgePopularSearch(window.__HC_POPULAR_SEARCH_RESULTS__);
 }catch(error){
  if(generation!==knowledgePopularSearchGeneration)return;
  root.innerHTML='<p class="knowledge-popular-hint">'+esc(error.message||"Published articles could not be searched.")+'</p>';
 }
}

async function saveKnowledgePopularOrder(){
 const button=$("knowledgePopularSave");
 button.disabled=true;
 $("knowledgePopularStatus").textContent="Saving display order…";
 try{
  const data=await api("/v1/admin/knowledge/popular",{
   method:"PUT",
   body:JSON.stringify({ids:knowledgePopularItems.map(item=>item.articleId)})
  });
  knowledgePopularItems=Array.isArray(data.items)?data.items:knowledgePopularItems;
  renderKnowledgePopularSelected();
  renderKnowledgePopularSearch([]);
  $("knowledgePopularStatus").textContent="Display order saved. The homepage will show curated articles first.";
  toast("Popular article display order saved.");
 }catch(error){
  $("knowledgePopularStatus").textContent=error.message||"Popular article order could not be saved.";
  toast(error.message||"Popular article order could not be saved.");
 }finally{
  button.disabled=false;
 }
}

function moveKnowledgePopularItem(articleId,direction){
 const index=knowledgePopularItems.findIndex(item=>item.articleId===articleId);
 const next=index+direction;
 if(index<0||next<0||next>=knowledgePopularItems.length)return;
 const [item]=knowledgePopularItems.splice(index,1);
 knowledgePopularItems.splice(next,0,item);
 renderKnowledgePopularSelected();
}

function initializeKnowledgePopularControls(){
 if($("knowledgePopularSelected")?.dataset.initialized==="true")return;
 const selected=$("knowledgePopularSelected");
 if(!selected)return;
 selected.dataset.initialized="true";
 $("knowledgePopularRefresh")?.addEventListener("click",()=>refreshKnowledgePopular());
 $("knowledgePopularSave")?.addEventListener("click",()=>saveKnowledgePopularOrder());
 $("knowledgePopularSearch")?.addEventListener("input",()=>{
  clearTimeout(knowledgePopularSearchTimer);
  knowledgePopularSearchTimer=setTimeout(()=>searchKnowledgePopular(),250);
 });
 $("knowledgePopularSearch")?.addEventListener("keydown",event=>{
  if(event.key==="Enter"){event.preventDefault();clearTimeout(knowledgePopularSearchTimer);searchKnowledgePopular();}
 });
 $("knowledgePopularSearchResults")?.addEventListener("click",event=>{
  const button=event.target.closest("[data-popular-add]");
  if(!button)return;
  const articleId=button.dataset.popularAdd;
  if(knowledgePopularItems.length>=100||knowledgePopularItems.some(item=>item.articleId===articleId))return;
  const searchItems=window.__HC_POPULAR_SEARCH_RESULTS__||[];
  const found=searchItems.find(item=>item.articleId===articleId);
  if(found)knowledgePopularItems.push(found);
  else{
   const title=button.closest(".knowledge-popular-result")?.querySelector("strong")?.textContent||"Published article";
   knowledgePopularItems.push({articleId,title,summary:"",viewCount:0});
  }
  renderKnowledgePopularSelected();
  renderKnowledgePopularSearch(searchItems);
 });
 $("knowledgePopularSelected")?.addEventListener("click",event=>{
  const remove=event.target.closest("[data-popular-remove]");
  const move=event.target.closest("[data-popular-move]");
  if(remove){
   knowledgePopularItems=knowledgePopularItems.filter(item=>item.articleId!==remove.dataset.popularRemove);
   renderKnowledgePopularSelected();
   renderKnowledgePopularSearch(window.__HC_POPULAR_SEARCH_RESULTS__||[]);
  }else if(move){
   moveKnowledgePopularItem(move.dataset.popularId,move.dataset.popularMove==="up"?-1:1);
  }
 });
 selected.addEventListener("dragstart",event=>{
  const row=event.target.closest("[data-popular-id]");
  if(!row)return;
  knowledgePopularDraggingId=row.dataset.popularId;
  row.classList.add("is-dragging");
  if(event.dataTransfer){event.dataTransfer.effectAllowed="move";event.dataTransfer.setData("text/plain",knowledgePopularDraggingId);}
 });
 selected.addEventListener("dragover",event=>{
  const target=event.target.closest("[data-popular-id]");
  if(!knowledgePopularDraggingId||!target||target.dataset.popularId===knowledgePopularDraggingId)return;
  event.preventDefault();
  target.classList.add("drag-target");
 });
 selected.addEventListener("dragleave",event=>{
  const row=event.target.closest("[data-popular-id]");
  if(row)row.classList.remove("drag-target");
 });
 selected.addEventListener("drop",event=>{
  const target=event.target.closest("[data-popular-id]");
  if(!knowledgePopularDraggingId||!target||target.dataset.popularId===knowledgePopularDraggingId)return;
  event.preventDefault();
  const from=knowledgePopularItems.findIndex(item=>item.articleId===knowledgePopularDraggingId);
  const to=knowledgePopularItems.findIndex(item=>item.articleId===target.dataset.popularId);
  if(from>=0&&to>=0){
   const [item]=knowledgePopularItems.splice(from,1);
   knowledgePopularItems.splice(to,0,item);
   renderKnowledgePopularSelected();
  }
  knowledgePopularDraggingId="";
 });
 selected.addEventListener("dragend",()=>{
  knowledgePopularDraggingId="";
  selected.querySelectorAll(".is-dragging,.drag-target").forEach(row=>row.classList.remove("is-dragging","drag-target"));
 });
}

function initializeKnowledgeAdminNavigation(){
 if(knowledgeAdminInitialized)return;
 const root=$("dashboard")?.querySelector('[data-admin-view="knowledge"]');
 const shell=root?.querySelector(".knowledge-panel");
 if(!root||!shell)return;
 const articleForm=$("knowledgeForm");
 const articleFilters=$("knowledgeSearch")?.closest(".knowledge-filters");
 const articleTable=$("knowledgeRows")?.closest(".table-wrap");
 const articleNote=Array.from(root.querySelectorAll(".scan-footnote")).find(node=>node.textContent.includes("Drafts and archived articles"));
 const categorySection=$("knowledgeCategoryRows")?.closest(".knowledge-taxonomy");
 const faqSection=$("knowledgeFaqRows")?.closest(".knowledge-faq-manager");
 const sections=[
  {key:"articles",label:"Articles",description:"Create, edit, publish and review article history",icon:"fa-file-lines",nodes:[articleForm,articleFilters,articleTable,articleNote]},
  {key:"categories",label:"Categories",description:"Organise parent categories and subcategories",icon:"fa-folder-tree",nodes:[categorySection]},
  {key:"popular",label:"Popular articles",description:"Curate homepage order and view-based fallback",icon:"fa-fire",nodes:[$("knowledgePopularPanel")]},
  {key:"faqs",label:"Frequently asked questions",description:"Manage approved question-and-answer content",icon:"fa-circle-question",nodes:[faqSection]},
  {key:"feedback",label:"Customer feedback",description:"Review article helpfulness and comments",icon:"fa-message",nodes:[$("knowledgeFeedbackPanel")]},
  {key:"analytics",label:"Usage analytics",description:"Review article views and search activity",icon:"fa-chart-line",nodes:[$("knowledgeAnalyticsPanel")]},
  {key:"synonyms",label:"Search synonyms",description:"Manage alternative terms used by customer search",icon:"fa-spell-check",nodes:[$("knowledgeSynonymsPanel")]}
 ];
 if(sections.some(section=>section.nodes.some(node=>!node)))return;
 const toolbar=document.createElement("nav");
 toolbar.className="knowledge-admin-toolbar";
 toolbar.setAttribute("aria-label","Knowledge base sections");
 toolbar.innerHTML='<button type="button" class="knowledge-admin-back" data-kb-admin-back hidden><i class="fa-solid fa-arrow-left" aria-hidden="true"></i> Knowledge overview</button>'+
  sections.map(section=>'<button type="button" data-kb-admin-nav="'+section.key+'" aria-current="false"><i class="fa-solid '+section.icon+'" aria-hidden="true"></i><span>'+section.label+'</span></button>').join("");
 const home=document.createElement("section");
 home.className="knowledge-admin-home";
 home.dataset.kbAdminHome="true";
 home.innerHTML='<div class="knowledge-admin-home-heading"><div><p class="admin-eyebrow">HELP CENTER CONTENT</p><h2>Knowledge base</h2><p>Choose one content area to manage. Article editing, categories and reporting are kept in separate workspaces.</p></div><span class="knowledge-admin-section-count">7 work areas</span></div><div class="knowledge-admin-card-grid">'+
  sections.map(section=>'<button type="button" class="knowledge-admin-card" data-kb-admin-open="'+section.key+'"><span class="knowledge-admin-card-icon"><i class="fa-solid '+section.icon+'" aria-hidden="true"></i></span><span><strong>'+section.label+'</strong><small>'+section.description+'</small></span><i class="fa-solid fa-arrow-right knowledge-admin-card-arrow" aria-hidden="true"></i></button>').join("")+
  '</div>';
 const content=document.createElement("div");
 content.className="knowledge-admin-content";
 content.hidden=true;
 for(const section of sections){
  const panel=document.createElement("section");
  panel.className="knowledge-admin-panel";
  panel.dataset.kbAdminPanel=section.key;
  panel.hidden=true;
  section.nodes.forEach(node=>panel.appendChild(node));
  content.appendChild(panel);
 }
 shell.prepend(content);
 shell.prepend(home);
 shell.prepend(toolbar);
 root.addEventListener("click",event=>{
  const open=event.target.closest("[data-kb-admin-open]");
  const nav=event.target.closest("[data-kb-admin-nav]");
  const back=event.target.closest("[data-kb-admin-back]");
  if(open){event.preventDefault();openKnowledgeAdminSection(open.dataset.kbAdminOpen).catch(err);}
  else if(nav){event.preventDefault();openKnowledgeAdminSection(nav.dataset.kbAdminNav).catch(err);}
  else if(back){event.preventDefault();openKnowledgeAdminSection("home").catch(err);}
 });
 knowledgeAdminInitialized=true;
}
async function openKnowledgeAdminSection(key){
 const root=$("dashboard")?.querySelector('[data-admin-view="knowledge"]');
 if(!root)return;
 const allowed=["home","articles","categories","popular","faqs","feedback","analytics","synonyms"];
 const section=allowed.includes(key)?key:"home";
 const home=root.querySelector("[data-kb-admin-home]");
 const toolbar=root.querySelector(".knowledge-admin-toolbar");
 const content=root.querySelector(".knowledge-admin-content");
 const back=toolbar?.querySelector("[data-kb-admin-back]");
 if(home)home.hidden=section!=="home";
 if(content)content.hidden=section==="home";
 if(back)back.hidden=section==="home";
 toolbar?.querySelectorAll("[data-kb-admin-nav]").forEach(button=>{
  const active=button.dataset.kbAdminNav===section;
  button.classList.toggle("active",active);
  if(active)button.setAttribute("aria-current","page");else button.setAttribute("aria-current","false");
 });
 content?.querySelectorAll("[data-kb-admin-panel]").forEach(panel=>panel.hidden=panel.dataset.kbAdminPanel!==section);
 if(section==="home"||knowledgeAdminLoaded.has(section))return;
 const loaders={
  articles:async()=>{await refreshKnowledgeCategories();await refreshKnowledge();},
  categories:()=>refreshKnowledgeCategories(),
  popular:async()=>{initializeKnowledgePopularControls();await refreshKnowledgePopular();},
  faqs:async()=>{await refreshKnowledgeCategories();await refreshKnowledgeFaqs();},
  feedback:()=>refreshKnowledgeFeedback(),
  analytics:()=>refreshKnowledgeAnalytics(),
  synonyms:()=>refreshKnowledgeSynonyms()
 };
 try{await loaders[section]();knowledgeAdminLoaded.add(section);}
 catch(error){$("error").hidden=false;$("error").textContent=error instanceof Error?error.message:"The selected Knowledge Base area could not be loaded.";}
}
async function loadAdminModule(key){
 if(!hasSession||!key)return;
 const run=async tasks=>{const results=await Promise.allSettled(tasks);const failed=results.find(result=>result.status==="rejected");if(failed)throw failed.reason;};
 try{
  switch(key){
   case "realtime":case "delivery":case "notifications":case "reliability":
    await api("/v1/admin/outbox").then(render);break;
   case "knowledge":
    initializeKnowledgeAdminNavigation();
    await openKnowledgeAdminSection("home");break;
   case "attachments":await refreshAttachmentScans();break;
   case "staff":
    await run([refreshAgents(),refreshAccounts(),refreshInvitations()]);break;
   case "tickets":await refreshAdminTicketManagerAndTags();break;
   case "presence":await refreshAgents();break;
   case "retention":
    await run([refreshRetentionHolds(false),refreshRetentionPolicy(),refreshRetentionPreview()]);break;
   case "retention-history":await refreshRetentionHistory(false);break;
   case "sla":
    await run([refreshSlaPolicy(),refreshSlaPolicyHistory(),refreshSlaBusinessHours(),refreshSlaBreaches(),refreshSlaAnalytics(),refreshSlaEscalationPolicy(),refreshSlaEscalations()]);break;
   case "saved-replies":await refreshCannedResponses();break;
   case "quality":await refreshQualityReviews();break;
   case "satisfaction":await refreshTicketSatisfaction();break;
   case "contact-inquiries":await refreshContactInquiries();
loadKnowledgeServerRecovery(null).catch(()=>{});break;
  }
 }catch(error){
  $("error").textContent=error instanceof Error?error.message:"This module could not be loaded.";
  $("error").hidden=false;
 }
}
$("refreshAttachmentScans").addEventListener("click",refreshAttachmentScans);
$("attachmentScanRows").addEventListener("click",async event=>{
  const button=event.target.closest("[data-attachment-rescan]");
  if(!button||button.disabled)return;
  const id=button.dataset.attachmentRescan;
  if(!window.confirm("Queue this attachment for another security scan? It will remain quarantined until a fresh clean verdict."))return;
  button.disabled=true;
  try{
    await api("/v1/admin/attachments/"+encodeURIComponent(id)+"/rescan",{method:"POST",body:"{}"});
    toast("Attachment queued for a new security scan.");
    await refreshAttachmentScans();
  }catch(error){toast(error.message);button.disabled=false;}
});
$("refresh").addEventListener("click",()=>{refresh(false);if(activeAdminModule)loadAdminModule(activeAdminModule);});
$("retentionFilter").addEventListener("click",()=>{retentionCursor=null;$("retentionCount").dataset.total="0";refreshRetentionHolds(false);});
$("retentionSearch").addEventListener("keydown",event=>{if(event.key==="Enter"){$("retentionFilter").click();}});
$("retentionMore").addEventListener("click",()=>refreshRetentionHolds(true));
$("retentionHistoryFilter").addEventListener("click",()=>{retentionHistoryCursor=null;$("retentionHistoryCount").dataset.total="0";refreshRetentionHistory(false);});
$("retentionHistorySearch").addEventListener("keydown",event=>{if(event.key==="Enter")$("retentionHistoryFilter").click();});
$("retentionHistoryMore").addEventListener("click",()=>refreshRetentionHistory(true));
$("retentionPolicyForm").addEventListener("submit",async event=>{event.preventDefault();const button=$("saveRetentionPolicy");button.disabled=true;try{const days=Number($("retentionDays").value);await api("/v1/admin/tickets/retention-policy",{method:"PUT",body:JSON.stringify({retentionDays:days})});toast("Retention policy saved.");await refreshRetentionPolicy();await refreshRetentionPreview();}catch(error){toast(error.message);}finally{button.disabled=false;}});
$("refreshRetentionPreview").addEventListener("click",refreshRetentionPreview);
$("cannedResponseReset").addEventListener("click",resetCannedResponseForm);
$("cannedResponseForm").addEventListener("submit",async event=>{event.preventDefault();const button=$("cannedResponseSave");button.disabled=true;const id=$("cannedResponseId").value;const body={title:$("cannedResponseTitle").value,category:$("cannedResponseCategory").value,body:$("cannedResponseBody").value};if(id)body.expectedVersion=Number($("cannedResponseVersion").value);try{await api(id?"/v1/admin/canned-responses/"+encodeURIComponent(id):"/v1/admin/canned-responses",{method:id?"PUT":"POST",body:JSON.stringify(body)});toast(id?"Saved reply updated.":"Saved reply created.");resetCannedResponseForm();await refreshCannedResponses();}catch(error){toast(error.message);}finally{button.disabled=false;}});
$("cannedResponseRows").addEventListener("click",async event=>{const edit=event.target.closest("[data-canned-edit]"),archive=event.target.closest("[data-canned-archive]"),row=event.target.closest("tr");if(!row)return;const item=(window.__HC_CANNED_RESPONSES__||[]).find(x=>x.responseId===row.dataset.cannedId);if(!item)return;if(edit){$("cannedResponseId").value=item.responseId;$("cannedResponseVersion").value=String(item.version);$("cannedResponseTitle").value=item.title;$("cannedResponseCategory").value=item.category;$("cannedResponseBody").value=item.body;$("cannedResponseSave").textContent="Update saved reply";$("cannedResponseTitle").focus();return;}if(archive){if(!window.confirm("Archive this saved reply? Agents will no longer see it in their quick-reply list."))return;archive.disabled=true;try{await api("/v1/admin/canned-responses/"+encodeURIComponent(item.responseId),{method:"DELETE"});toast("Saved reply archived.");await refreshCannedResponses();}catch(error){toast(error.message);archive.disabled=false;}}});
$("qualityReviewFilter").addEventListener("click",refreshQualityReviews);
 $("ticketSatisfactionRefresh").addEventListener("click",refreshTicketSatisfaction);
 $("ticketSatisfactionRating").addEventListener("change",refreshTicketSatisfaction);
 $("ticketSatisfactionSearch").addEventListener("keydown",event=>{if(event.key==="Enter")refreshTicketSatisfaction();});
$("slaBreachFilter").addEventListener("click",refreshSlaBreaches);
$("slaPolicyForm").addEventListener("submit",async event=>{event.preventDefault();const button=$("saveSlaPolicy");button.disabled=true;try{const targets=Array.from($("slaPolicyRows").querySelectorAll("tr[data-sla-priority]")).map(row=>({priority:row.dataset.slaPriority,firstResponseMinutes:Number(row.querySelector("[data-sla-response]").value),resolutionMinutes:Number(row.querySelector("[data-sla-resolution]").value)}));await api("/v1/admin/tickets/sla-policy",{method:"PUT",body:JSON.stringify({targets})});toast("SLA policy saved. New tickets will use the updated targets.");await refreshSlaPolicy();}catch(error){toast(error.message);}finally{button.disabled=false;}});
$("slaPolicyHistoryRefresh").addEventListener("click",refreshSlaPolicyHistory);
$("slaBusinessHoursForm").addEventListener("submit",async event=>{event.preventDefault();const button=$("saveSlaBusinessHours");button.disabled=true;try{const holidays=$("slaBusinessHoursHolidays").value.split(",").map(value=>value.trim()).filter(Boolean);const weekdays=Array.from(document.querySelectorAll('input[name="slaWeekday"]:checked')).map(input=>Number(input.value));await api("/v1/admin/tickets/sla-business-hours",{method:"PUT",body:JSON.stringify({enabled:$("slaBusinessHoursEnabled").checked,timezone:$("slaBusinessHoursTimezone").value.trim(),startTime:$("slaBusinessHoursStart").value,endTime:$("slaBusinessHoursEnd").value,weekdays,holidays})});toast("Business-hours calendar saved. New tickets will use the updated schedule.");await refreshSlaBusinessHours();}catch(error){toast(error.message);}finally{button.disabled=false;}});
$("slaPreviewForm").addEventListener("submit",runSlaDeadlinePreview);
$("slaBreachRefresh").addEventListener("click",refreshSlaBreaches);
$("slaAnalyticsRefresh").addEventListener("click",refreshSlaAnalytics);
$("slaAnalyticsDays").addEventListener("change",refreshSlaAnalytics);
$("slaEscalationForm").addEventListener("submit",async event=>{event.preventDefault();const button=$("saveSlaEscalation");button.disabled=true;try{await api("/v1/admin/tickets/sla-escalation-policy",{method:"PUT",body:JSON.stringify({enabled:$("slaEscalationEnabled").checked,warningMinutes:Number($("slaEscalationWarning").value),notifyOnBreach:$("slaEscalationOnBreach").checked,levels:$("slaEscalationLevels").value.split(/\r?\n/).map(line=>line.trim()).filter(Boolean).map(line=>{const parts=line.split(":");return {afterMinutes:Number(parts[0]),roles:(parts[1]||"").split(",").map(role=>role.trim()).filter(Boolean)};})})});toast("SLA escalation rules saved.");await refreshSlaEscalationPolicy();}catch(error){toast(error.message);}finally{button.disabled=false;}});
$("slaEscalationFilter").addEventListener("click",refreshSlaEscalations);
$("slaEscalationRefresh").addEventListener("click",refreshSlaEscalations);
$("slaEscalationSearch").addEventListener("keydown",event=>{if(event.key==="Enter")refreshSlaEscalations();});

$("slaBreachSearch").addEventListener("keydown",event=>{if(event.key==="Enter")refreshSlaBreaches();});
$("qualityReviewSearch").addEventListener("keydown",event=>{if(event.key==="Enter")refreshQualityReviews();});
$("qualityReviewCreateForm").addEventListener("submit",async event=>{event.preventDefault();const button=$("qualityReviewCreate");button.disabled=true;try{await api("/v1/admin/ticket-quality-reviews",{method:"POST",body:JSON.stringify({ticketId:$("qualityReviewTicketId").value.trim(),reviewerPrincipalId:$("qualityReviewReviewerId").value.trim()||null})});$("qualityReviewTicketId").value="";toast("Quality review created.");await refreshQualityReviews();}catch(error){toast(error.message);}finally{button.disabled=false;}});
$("qualityReviewRows").addEventListener("click",async event=>{const button=event.target.closest("[data-quality-edit]");if(!button)return;const row=button.closest("tr"),id=row.dataset.qualityReview;const status=row.querySelector("[data-quality-status]").value;let payload={status};if(status==="completed"){const score=window.prompt("Quality score (1–5):","5");if(score===null)return;const outcome=window.prompt("Outcome: pass, coaching, or escalate","pass");if(outcome===null)return;const notes=window.prompt("Review notes (minimum 10 characters):","");if(notes===null)return;payload={status,score:Number(score),outcome,notes};}try{await api("/v1/admin/ticket-quality-reviews/"+encodeURIComponent(id),{method:"PUT",body:JSON.stringify(payload)});toast("Quality review updated.");await refreshQualityReviews();}catch(error){toast(error.message);}});


$("inviteForm").addEventListener("submit",async event=>{event.preventDefault();const button=$("createInvite");button.disabled=true;$("inviteResult").hidden=true;try{const result=await api("/v1/admin/invitations",{method:"POST",body:JSON.stringify({email:$("inviteEmail").value,displayName:$("inviteName").value,role:$("inviteRole").value})});const link=new URL(result.activationPath,window.location.origin).toString();$("inviteLink").textContent=link;$("inviteResult").hidden=false;$("inviteEmail").value="";$("inviteName").value="";toast("Invitation created. Copy the link now.");await refreshInvitations();}catch(error){toast(error.message);}finally{button.disabled=false;}});
$("copyInvite").addEventListener("click",async()=>{const value=$("inviteLink").textContent;try{await navigator.clipboard.writeText(value);toast("Activation link copied.");}catch{toast("Copy is unavailable. Select and copy the link manually.");}});
$("invitationRows").addEventListener("click",async event=>{const button=event.target.closest("[data-revoke-invite]");if(!button)return;if(!window.confirm("Revoke this unused staff invitation?"))return;button.disabled=true;try{await api("/v1/admin/invitations/"+encodeURIComponent(button.dataset.revokeInvite),{method:"DELETE"});toast("Invitation revoked.");await refreshInvitations();}catch(error){toast(error.message);button.disabled=false;}});

$("dashboard").addEventListener("click",async event=>{const save=event.target.closest("[data-save-agent]");const status=event.target.closest("[data-status-agent]");if(save||status){const id=save?save.dataset.saveAgent:status.dataset.statusAgent;const row=(save||status).closest("tr");const role=row.querySelector("[data-role]").value;const nextStatus=status?status.dataset.status:"active";const capacityInput=row.querySelector("[data-capacity]");const maxActiveTickets=Number(capacityInput&&capacityInput.value);if(!Number.isInteger(maxActiveTickets)||maxActiveTickets<1||maxActiveTickets>100){toast("Maximum active tickets must be a whole number between 1 and 100.");if(capacityInput)capacityInput.focus();return;}if(!window.confirm("Apply this agent account and ticket-capacity change?"))return;try{await api("/v1/admin/agents/"+encodeURIComponent(id),{method:"PUT",body:JSON.stringify({role,status:nextStatus,maxActiveTickets})});toast("Agent account updated.");await refresh(true);}catch(error){toast(error.message);}return;}});
$("deadRows").addEventListener("click",async event=>{const button=event.target.closest("[data-replay]");if(!button||button.disabled)return;const id=button.dataset.replay;if(!window.confirm("Replay this dead-letter event? Previously delivered recipients will remain marked delivered."))return;button.disabled=true;try{await api("/v1/admin/outbox/"+encodeURIComponent(id)+"/replay",{method:"POST",body:"{}"});toast("Replay queued. The event will be picked up by the outbox worker.");await refresh(true);}catch(error){toast(error.message);button.disabled=false;}});
$("pushFailureRows").addEventListener("click",async event=>{
 const button=event.target.closest("[data-push-retry-event]");
 if(!button||button.disabled)return;
 const eventId=button.dataset.pushRetryEvent,subscriptionId=button.dataset.pushRetrySubscription;
 if(!window.confirm("Retry this browser push delivery? The subscription must still be active. The retry will be recorded in the audit trail."))return;
 button.disabled=true;
 try{
  await api("/v1/admin/web-push-deliveries/"+encodeURIComponent(eventId)+"/"+encodeURIComponent(subscriptionId)+"/retry",{method:"POST",body:"{}"});
  toast("Browser push delivery queued for retry.");
  await refresh(true);
 }catch(error){
  toast(error.message);
  button.disabled=false;
 }
});
let knowledgeCategoriesCache=[];
let knowledgeCategoryView="all";
let knowledgeCategorySearch="";
function renderKnowledgeCategoryList(){
 const active=knowledgeCategoriesCache.filter(category=>category.status!=="archived");
 const counts={
  all:active.length,
  published:active.filter(category=>category.status==="published").length,
  draft:active.filter(category=>category.status==="draft").length,
  archived:knowledgeCategoriesCache.filter(category=>category.status==="archived").length
 };
 $("knowledgeCategoryCount").textContent=counts.all+" categories";
 $("knowledgeCategoryCountAll").textContent=String(counts.all);
 $("knowledgeCategoryCountPublished").textContent=String(counts.published);
 $("knowledgeCategoryCountHidden").textContent=String(counts.draft);
 $("knowledgeCategoryCountTrash").textContent=String(counts.archived);
 document.querySelectorAll("[data-knowledge-category-view]").forEach(button=>{
  const selected=button.dataset.knowledgeCategoryView===knowledgeCategoryView;
  button.classList.toggle("active",selected);
  button.setAttribute("aria-pressed",selected?"true":"false");
 });
 const search=knowledgeCategorySearch.trim().toLowerCase();
 const items=knowledgeCategoriesCache.filter(category=>{
  const statusMatches=knowledgeCategoryView==="all"
   ?category.status!=="archived"
   :category.status===knowledgeCategoryView;
  const text=[category.name,category.slug,category.description].join(" ").toLowerCase();
  return statusMatches&&(!search||text.includes(search));
 });
 const rootOf=category=>{
  let current=category;
  const visited=new Set();
  while(current?.parentCategoryId&&!visited.has(current.categoryId)){
   visited.add(current.categoryId);
   const parent=knowledgeCategoriesCache.find(item=>item.categoryId===current.parentCategoryId);
   if(!parent)break;
   current=parent;
  }
  return current;
 };
 const reorderEnabled=knowledgeCategoryView==="all"&&!search;
 const rootIds=items.filter(category=>!category.parentCategoryId&&category.status!=="archived").map(category=>category.categoryId);
 const rootPositions=new Map(rootIds.map((id,index)=>[id,index]));
 const rows=$("knowledgeCategoryRows");
 rows.innerHTML=items.length?items.map(category=>{
  const root=rootOf(category);
  const rootId=root?.categoryId||category.categoryId;
  const isRoot=!category.parentCategoryId;
  const canReorder=reorderEnabled&&isRoot&&category.status!=="archived";
  const position=rootPositions.get(category.categoryId);
  const indent="  ".repeat(Math.min(20,Number(category.depth||0)));
  const iconValue=String(category.iconClass||"fa-folder").trim();
  const iconClass=/^fa-[a-z0-9-]+$/i.test(iconValue)?"fa-solid "+iconValue:/^fas\\s+/i.test(iconValue)?iconValue.replace(/^fas\\s+/i,"fa-solid "):iconValue;
  const displayStatus=category.status==="draft"?"hidden":category.status==="archived"?"trash":"published";
  const statusClass=displayStatus==="published"?"effective-on":displayStatus==="hidden"?"effective-off":"manual-off";
  const action=category.status==="archived"
   ?'<button type="button" class="replay" data-knowledge-category-restore="'+esc(category.categoryId)+'">Restore as Hidden</button> <button type="button" class="replay danger" data-knowledge-category-permanent="'+esc(category.categoryId)+'">Delete permanently</button>'
   :'<button type="button" class="replay" data-knowledge-category-edit="'+esc(category.categoryId)+'">Edit</button> <button type="button" class="replay" data-knowledge-category-archive="'+esc(category.categoryId)+'">Move to trash</button>';
  const canSelect=category.status==="archived"?knowledgeCategoryView==="archived":knowledgeCategoryView==="all";
  const selectCell=canSelect?'<td class="knowledge-category-select-cell"><input type="checkbox" data-category-select="'+esc(category.categoryId)+'" aria-label="Select '+esc(category.name)+'"></td>':'<td class="knowledge-category-select-cell"></td>';
  const moveCell=canReorder
   ?'<td class="knowledge-category-move-cell"><button type="button" class="knowledge-category-drag" draggable="true" data-category-drag-handle data-category-id="'+esc(category.categoryId)+'" aria-label="Drag '+esc(category.name)+' to reorder" title="Drag to reorder"><i class="fa-solid fa-grip-vertical" aria-hidden="true"></i></button><span class="knowledge-category-move-buttons"><button type="button" class="knowledge-category-move" data-category-move="up" data-category-id="'+esc(category.categoryId)+'" aria-label="Move '+esc(category.name)+' up"'+(position===0?' disabled':'')+'><i class="fa-solid fa-chevron-up" aria-hidden="true"></i></button><button type="button" class="knowledge-category-move" data-category-move="down" data-category-id="'+esc(category.categoryId)+'" aria-label="Move '+esc(category.name)+' down"'+(position===rootIds.length-1?' disabled':'')+'><i class="fa-solid fa-chevron-down" aria-hidden="true"></i></button></span></td>'
   :'<td class="knowledge-category-move-cell"></td>';
  return '<tr data-category-row data-category-id="'+esc(category.categoryId)+'" data-category-root="'+(isRoot?"true":"false")+'" data-category-root-id="'+esc(rootId)+'" data-category-reorderable="'+(canReorder?"true":"false")+'">'+selectCell+moveCell+'<td class="event"><i class="'+esc(iconClass)+'" aria-hidden="true" style="margin-right:9px;color:#4F46E5"></i>'+esc(indent+(category.depth?"↳ ":"")+category.name)+'</td><td>'+esc(category.slug)+'</td><td><span class="presence-pill '+statusClass+'">'+displayStatus+'</span></td><td>'+esc(category.articleCount)+'</td><td>'+esc(category.sortOrder)+'</td><td>'+action+'</td></tr>';
 }).join(""):'<tr><td colspan="8" class="empty">'+(search?"No categories match this search.":knowledgeCategoryView==="archived"?"Trash is empty.":"No categories are available in this view.")+'</td></tr>';
 const note=$("knowledgeCategorySortNote");
 if(note){
  note.hidden=!(reorderEnabled&&rootIds.length>1);
  if(reorderEnabled&&rootIds.length>1)note.textContent="Drag a top-level category to change its Help Center order. Its subcategories move with it. Use the arrow controls for keyboard or touch reordering.";
 }
 const archive=$("knowledgeCategoryBulkArchive"),restore=$("knowledgeCategoryBulkRestore");
 const publish=$("knowledgeCategoryBulkPublish"),hide=$("knowledgeCategoryBulkHide"),remove=$("knowledgeCategoryBulkDelete"),empty=$("knowledgeCategoryEmptyTrash");
 if(archive){archive.hidden=knowledgeCategoryView!=="all";archive.disabled=true;}
 if(publish){publish.hidden=knowledgeCategoryView!=="all";publish.disabled=true;}
 if(hide){hide.hidden=knowledgeCategoryView!=="all";hide.disabled=true;}
 if(restore){restore.hidden=knowledgeCategoryView!=="archived";restore.disabled=true;}
 if(remove){remove.hidden=knowledgeCategoryView!=="archived";remove.disabled=true;}
 if(empty)empty.hidden=knowledgeCategoryView!=="archived";
 const selectAll=$("knowledgeCategorySelectAll");
 if(selectAll){selectAll.checked=false;selectAll.indeterminate=false;selectAll.disabled=!items.length||!["all","archived"].includes(knowledgeCategoryView);}
 updateKnowledgeCategorySelection();
}


function selectedKnowledgeCategoryIds(){
 return Array.from(document.querySelectorAll("#knowledgeCategoryRows [data-category-select]:checked")).map(input=>input.dataset.categorySelect).filter(Boolean);
}
function updateKnowledgeCategorySelection(){
 const ids=selectedKnowledgeCategoryIds(),count=$("knowledgeCategorySelectedCount");
 if(count)count.textContent=ids.length+" selected";
 const selected=ids.map(id=>knowledgeCategoriesCache.find(item=>item.categoryId===id)).filter(Boolean);
 const allDraft=selected.length>0&&selected.every(item=>item.status==="draft");
 const allPublished=selected.length>0&&selected.every(item=>item.status==="published");
 const archive=$("knowledgeCategoryBulkArchive"),restore=$("knowledgeCategoryBulkRestore");
 const publish=$("knowledgeCategoryBulkPublish"),hide=$("knowledgeCategoryBulkHide"),remove=$("knowledgeCategoryBulkDelete");
 if(archive)archive.disabled=!ids.length||knowledgeCategoryView!=="all";
 if(restore)restore.disabled=!ids.length||knowledgeCategoryView!=="archived";
 if(publish)publish.disabled=!allDraft||knowledgeCategoryView!=="all";
 if(hide)hide.disabled=!allPublished||knowledgeCategoryView!=="all";
 if(remove)remove.disabled=!ids.length||knowledgeCategoryView!=="archived";
 const boxes=Array.from(document.querySelectorAll("#knowledgeCategoryRows [data-category-select]"));
 const selectAll=$("knowledgeCategorySelectAll");
 if(selectAll){const checked=boxes.filter(box=>box.checked).length;selectAll.checked=boxes.length>0&&checked===boxes.length;selectAll.indeterminate=checked>0&&checked<boxes.length;}
}
$("knowledgeCategorySelectAll").addEventListener("change",event=>{
 document.querySelectorAll("#knowledgeCategoryRows [data-category-select]").forEach(input=>{input.checked=event.target.checked;});
 updateKnowledgeCategorySelection();
});
$("knowledgeCategoryRows").addEventListener("change",event=>{
 if(event.target.matches("[data-category-select]"))updateKnowledgeCategorySelection();
});
async function runKnowledgeCategoryBulkAction(action){
 const ids=selectedKnowledgeCategoryIds();
 if(action!=="empty_trash"&&!ids.length)return;
 if(action==="permanent_delete"){
  if(window.prompt("Permanently delete "+ids.length+" selected categories? This cannot be undone. Type DELETE to confirm.")!=="DELETE")return;
 }else if(action==="empty_trash"){
  if(window.prompt("Permanently delete every category in Trash? Items with subcategories or article assignments will block the operation. Type EMPTY TRASH to confirm.")!=="EMPTY TRASH")return;
 }else{
  const messages={
   archive:"Move "+ids.length+" selected categories to Trash? Select active subcategories with their parent. Article links will be retained.",
   restore:"Restore "+ids.length+" selected categories as Hidden? Select archived parents with their children.",
   publish:"Publish "+ids.length+" selected hidden categories?",
   hide:"Hide "+ids.length+" selected published categories?"
  };
  if(!window.confirm(messages[action]))return;
 }
 const button=action==="archive"?$("knowledgeCategoryBulkArchive"):action==="restore"?$("knowledgeCategoryBulkRestore"):action==="publish"?$("knowledgeCategoryBulkPublish"):action==="hide"?$("knowledgeCategoryBulkHide"):action==="permanent_delete"?$("knowledgeCategoryBulkDelete"):$("knowledgeCategoryEmptyTrash");
 button.disabled=true;
 try{
  const result=await api("/v1/admin/knowledge/categories/bulk-actions",{method:"POST",body:JSON.stringify({action,categoryIds:ids})});
  const label={archive:"moved to Trash",restore:"restored as Hidden",publish:"published",hide:"hidden",permanent_delete:"permanently deleted",empty_trash:"removed from Trash"}[action];
  toast((result.total||0)+" categories "+label+".");
  resetKnowledgeCategoryForm();await refreshKnowledgeCategories();await refreshKnowledge();
 }catch(error){toast(error.message||"The bulk category action failed.");button.disabled=false;}
}
$("knowledgeCategoryBulkArchive").addEventListener("click",()=>runKnowledgeCategoryBulkAction("archive"));
$("knowledgeCategoryBulkRestore").addEventListener("click",()=>runKnowledgeCategoryBulkAction("restore"));
$("knowledgeCategoryBulkPublish").addEventListener("click",()=>runKnowledgeCategoryBulkAction("publish"));
$("knowledgeCategoryBulkHide").addEventListener("click",()=>runKnowledgeCategoryBulkAction("hide"));
$("knowledgeCategoryBulkDelete").addEventListener("click",()=>runKnowledgeCategoryBulkAction("permanent_delete"));
$("knowledgeCategoryEmptyTrash").addEventListener("click",()=>runKnowledgeCategoryBulkAction("empty_trash"));
function knowledgeCategoryRootRows(){
 const body=$("knowledgeCategoryRows");
 return body?Array.from(body.querySelectorAll(':scope > tr[data-category-root="true"][data-category-reorderable="true"]')):[];
}
function knowledgeCategoryRootBlock(root){
 const body=$("knowledgeCategoryRows");
 if(!body||!root)return [];
 const nodes=[root];
 let next=root.nextElementSibling;
 while(next&&next.dataset.categoryRoot!=="true"){
  nodes.push(next);
  next=next.nextElementSibling;
 }
 return nodes;
}
function moveKnowledgeCategoryBlock(source,target,after){
 if(!source||!target||source===target)return false;
 const roots=knowledgeCategoryRootRows();
 const sourceIndex=roots.indexOf(source),targetIndex=roots.indexOf(target);
 if(sourceIndex<0||targetIndex<0)return false;
 if((after&&sourceIndex===targetIndex+1)||(!after&&sourceIndex===targetIndex-1))return false;
 const body=$("knowledgeCategoryRows"),sourceNodes=knowledgeCategoryRootBlock(source),targetNodes=knowledgeCategoryRootBlock(target);
 const anchor=after?targetNodes.at(-1)?.nextElementSibling:target;
 if(anchor&&sourceNodes.includes(anchor))return false;
 sourceNodes.forEach(node=>body.insertBefore(node,anchor||null));
 return true;
}
async function saveKnowledgeCategoryOrder(){
 const note=$("knowledgeCategorySortNote");
 const categoryIds=knowledgeCategoryRootRows().map(row=>row.dataset.categoryId).filter(Boolean);
 if(!categoryIds.length)return;
 if(note){note.hidden=false;note.textContent="Saving category order…";}
 document.querySelectorAll("[data-category-drag-handle],[data-category-move]").forEach(button=>button.disabled=true);
 try{
  await api("/v1/admin/knowledge/categories/order",{method:"PUT",body:JSON.stringify({categoryIds})});
  await refreshKnowledgeCategories();
  if(note){note.hidden=false;note.textContent="Category order saved. The Help Center navigation will use this order.";}
  toast("Category order saved.");
 }catch(error){
  try{await refreshKnowledgeCategories();}catch(_){}
  if(note){note.hidden=false;note.textContent=error.message||"Category order could not be saved. Refresh and try again.";}
  toast(note?.textContent||"Category order could not be saved.");
 }
}
const knowledgeCategoryRows=$("knowledgeCategoryRows");
let draggedKnowledgeCategoryRoot=null;
let knowledgeCategoryDragChanged=false;
knowledgeCategoryRows.addEventListener("dragstart",event=>{
 const handle=event.target.closest("[data-category-drag-handle]");
 const root=handle?.closest('tr[data-category-root="true"][data-category-reorderable="true"]');
 if(!root){event.preventDefault();return;}
 draggedKnowledgeCategoryRoot=root;
 knowledgeCategoryDragChanged=false;
 root.classList.add("is-dragging");
 if(event.dataTransfer){
  event.dataTransfer.effectAllowed="move";
  event.dataTransfer.setData("text/plain",root.dataset.categoryId||"");
 }
});
knowledgeCategoryRows.addEventListener("dragover",event=>{
 if(!draggedKnowledgeCategoryRoot)return;
 const target=event.target.closest('tr[data-category-root="true"][data-category-reorderable="true"]');
 if(!target||target===draggedKnowledgeCategoryRoot)return;
 event.preventDefault();
 if(event.dataTransfer)event.dataTransfer.dropEffect="move";
 const rect=target.getBoundingClientRect();
 const after=event.clientY>=rect.top+rect.height/2;
 document.querySelectorAll("#knowledgeCategoryRows .is-drop-target").forEach(row=>row.classList.remove("is-drop-target"));
 target.classList.add("is-drop-target");
 if(moveKnowledgeCategoryBlock(draggedKnowledgeCategoryRoot,target,after))knowledgeCategoryDragChanged=true;
});
knowledgeCategoryRows.addEventListener("drop",event=>{
 if(!draggedKnowledgeCategoryRoot)return;
 event.preventDefault();
 document.querySelectorAll("#knowledgeCategoryRows .is-drop-target").forEach(row=>row.classList.remove("is-drop-target"));
});
knowledgeCategoryRows.addEventListener("dragend",()=>{
 if(!draggedKnowledgeCategoryRoot)return;
 draggedKnowledgeCategoryRoot.classList.remove("is-dragging");
 document.querySelectorAll("#knowledgeCategoryRows .is-drop-target").forEach(row=>row.classList.remove("is-drop-target"));
 draggedKnowledgeCategoryRoot=null;
 if(knowledgeCategoryDragChanged)void saveKnowledgeCategoryOrder();
 knowledgeCategoryDragChanged=false;
});
knowledgeCategoryRows.addEventListener("click",async event=>{
 const button=event.target.closest("[data-category-move]");
 if(!button)return;
 const root=button.closest('tr[data-category-root="true"][data-category-reorderable="true"]');
 const roots=knowledgeCategoryRootRows(),index=roots.indexOf(root),delta=button.dataset.categoryMove==="up"?-1:1;
 const target=roots[index+delta];
 if(!root||!target)return;
 button.disabled=true;
 if(moveKnowledgeCategoryBlock(root,target,delta>0))await saveKnowledgeCategoryOrder();
 else button.disabled=false;
});

let knowledgeArticleStatus="all";
let knowledgeArticlePage=1;
async function refreshKnowledge(){
 const rows=$("knowledgeRows");
 try{
  const pageSize=Number($("knowledgePageSize").value||10);
  const query=new URLSearchParams({
   status:knowledgeArticleStatus,
   q:$("knowledgeSearch").value.trim(),
   limit:String(pageSize),
   page:String(knowledgeArticlePage),
   categoryId:$("knowledgeFilterCategory").value,
   sortBy:$("knowledgeSortBy").value||"last_action",
   sortDirection:$("knowledgeSortDirection").value||"desc"
  });
  const data=await api("/v1/admin/knowledge/articles?"+query.toString());
  const items=Array.isArray(data.items)?data.items:[];
  const counts=data.counts||{};
  const labels={all:"All",published:"Published",draft:"Draft",hidden:"Hidden",archived:"Trash"};
  Object.entries(labels).forEach(([key,label])=>{
   const target=$("knowledgeArticleCount"+label);
   if(target)target.textContent=Number(counts[key]||0).toLocaleString();
  });
  document.querySelectorAll("[data-knowledge-article-status]").forEach(button=>{
   const active=button.dataset.knowledgeArticleStatus===knowledgeArticleStatus;
   button.classList.toggle("active",active);
   button.setAttribute("aria-pressed",active?"true":"false");
  });
  knowledgeArticlePage=Number(data.page||knowledgeArticlePage);
  const totalPages=Number(data.totalPages||1);
  const total=Number(data.total||0);
  $("knowledgeCount").textContent=total.toLocaleString()+" articles";
  $("knowledgePageInfo").textContent="Page "+knowledgeArticlePage+" of "+totalPages+" · "+total.toLocaleString()+" articles";
  $("knowledgePreviousPage").disabled=knowledgeArticlePage<=1;
  $("knowledgeNextPage").disabled=knowledgeArticlePage>=totalPages;
  rows.innerHTML=items.length?items.map(item=>{
   const names=(item.categoryIds||[]).map(id=>knowledgeCategoriesCache.find(category=>category.categoryId===id)?.name).filter(Boolean);
   const categoryLabel=names.length?names.join(", "):item.category;
   const statusLabel=item.status==="archived"?"trash":item.isHidden?"hidden":item.status;
   const statusClass=item.status==="archived"?"manual-off":item.isHidden||item.status==="draft"?"effective-off":"effective-on";
   const actions=item.status==="archived"
    ?'<button type="button" class="replay" data-knowledge-restore="'+esc(item.articleId)+'">Restore</button> '
    :'<button type="button" class="replay" data-knowledge-edit="'+esc(item.articleId)+'">Edit</button> <button type="button" class="replay" data-knowledge-archive="'+esc(item.articleId)+'">Move to trash</button> ';
   return '<tr data-knowledge-id="'+esc(item.articleId)+'"><td class="event">'+esc(item.title)+'<br><small>'+esc(item.slug)+'</small></td><td>'+esc(categoryLabel)+'</td><td><span class="presence-pill '+statusClass+'">'+esc(statusLabel)+'</span></td><td class="knowledge-views">'+Number(item.viewCount||0).toLocaleString()+'</td><td>'+esc(date(item.updatedAt))+'</td><td>'+actions+'<button type="button" class="replay" data-knowledge-history="'+esc(item.articleId)+'">History</button></td></tr>';
  }).join(""):'<tr><td colspan="6" class="empty">'+(knowledgeArticleStatus==="archived"?"Trash is empty.":"No knowledge articles match this filter.")+'</td></tr>';
  window.__HC_KNOWLEDGE_CACHE__=items;
 }catch(error){
  $("knowledgeCount").textContent="Unavailable";
  $("knowledgePageInfo").textContent="Article list unavailable";
  rows.innerHTML='<tr><td colspan="6" class="empty">'+esc(error.message)+'</td></tr>';
 }
}



let knowledgeServerAutosaveTimer = null;
let knowledgeServerAutosaveInFlight = false;
let knowledgeServerAutosaveQueued = false;
let knowledgeServerAutosavePending = Promise.resolve();
let knowledgeServerRecoveryPending = null;
function knowledgeServerAutosaveUrl(articleId) {
 return "/v1/admin/knowledge/articles/"+encodeURIComponent(articleId||"new")+"/autosave";
}
function scheduleKnowledgeServerAutosave() {
 if(knowledgeServerAutosaveTimer)clearTimeout(knowledgeServerAutosaveTimer);
 knowledgeServerAutosaveTimer=setTimeout(async()=>{
  knowledgeServerAutosaveTimer=null;
  if(knowledgeServerAutosaveInFlight){knowledgeServerAutosaveQueued=true;return;}
  knowledgeServerAutosaveInFlight=true;
  const articleId=knowledgeRecoveryArticleId()||"new";
  const payload={baseVersion:Number($("knowledgeVersion").value||0),fields:{
   title:$("knowledgeTitle").value,slug:$("knowledgeSlug").value,
   summary:$("knowledgeSummary").value,bodyMarkdown:$("knowledgeBody").value
  }};
  knowledgeServerAutosavePending=(async()=>{
   try{
    const saved=await api(knowledgeServerAutosaveUrl(articleId),{method:"POST",body:JSON.stringify(payload)});
    const sameEditor=articleId===(knowledgeRecoveryArticleId()||"new");
    const status=$("knowledgeAutosaveStatus");
    if(saved.draftUpdated){
     if(sameEditor&&saved.baseVersion) $("knowledgeVersion").value=String(saved.baseVersion);
     knowledgeServerRecoveryPending=null;
     if(status)status.textContent="Draft autosaved at "+new Date(saved.savedAt).toLocaleTimeString()+". Changes are saved to this draft.";
    }else{
     knowledgeServerRecoveryPending=saved;
     if(status)status.textContent="Server recovery saved at "+new Date(saved.savedAt).toLocaleTimeString()+". Save the article to apply changes.";
    }
   }catch(error){
    const status=$("knowledgeAutosaveStatus");
    if(status)status.textContent=(error.message||"Server recovery failed.")+" Browser recovery remains available.";
   }
  })();
  try{await knowledgeServerAutosavePending;}
  finally{
   knowledgeServerAutosaveInFlight=false;
   if(knowledgeServerAutosaveQueued){
    knowledgeServerAutosaveQueued=false;
    scheduleKnowledgeServerAutosave();
   }
  }
 },900);
}
async function loadKnowledgeServerRecovery(article) {
 const articleId=article?.articleId||"new";
 const saved=await api(knowledgeServerAutosaveUrl(articleId));
 if(!saved||!saved.fields)return;
 if(article&&Number(saved.baseVersion)!==Number(article.version))return;
 const local=knowledgeRecoveryPending;
 if(local?.savedAt&&Date.parse(local.savedAt)>=Date.parse(saved.savedAt||""))return;
 knowledgeServerRecoveryPending=saved;
 knowledgeRecoveryPending=saved;
 const panel=$("knowledgeRecoveryPanel"),textNode=$("knowledgeRecoveryText");
 if(panel&&textNode){
  textNode.textContent="A server recovery copy from "+new Date(saved.savedAt).toLocaleString()+" is available. Restore it to continue editing.";
  panel.hidden=false;
 }
}

let knowledgeRecoveryTimer = null;
let knowledgeRecoveryPending = null;
let knowledgeEditorIsDirty = false;
function knowledgeRecoveryKey(articleId) {
  return "hck:knowledge-editor-recovery:v1:" + (articleId || "new");
}
function knowledgeRecoveryArticleId() {
  return $("knowledgeArticleId")?.value || "";
}
function captureKnowledgeRecoveryFields() {
  const form = $("knowledgeForm");
  const fields = {};
  form.querySelectorAll("input, textarea, select").forEach(control => {
    const key = control.name || control.id;
    if (!key || control.disabled || ["button", "submit", "reset", "file", "password"].includes(control.type)) return;
    if (control.type === "radio") { if (control.checked) fields[key] = control.value; return; }
    if (control.type === "checkbox") { fields[key] = Boolean(control.checked); return; }
    if (control.multiple) { fields[key] = Array.from(control.selectedOptions).map(option => option.value); return; }
    fields[key] = control.value;
  });
  return fields;
}
function writeKnowledgeRecoveryCopy() {
  const status = $("knowledgeAutosaveStatus");
  const savedAt = new Date().toISOString();
  const backup = { version: 1, articleId: knowledgeRecoveryArticleId(), savedAt, fields: captureKnowledgeRecoveryFields() };
  try {
    localStorage.setItem(knowledgeRecoveryKey(backup.articleId), JSON.stringify(backup));
    if (status) status.textContent = "Recovery copy saved in this browser at " + new Date(savedAt).toLocaleTimeString() + ". Save the article to apply changes.";
  } catch (error) {
    if (status) status.textContent = "Browser recovery is unavailable. Save the article manually before leaving.";
  }
}
function scheduleKnowledgeRecoveryCopy() {
  knowledgeEditorIsDirty = true;
  const status = $("knowledgeAutosaveStatus");
  if (status) status.textContent = "Unsaved changes · saving a browser recovery copy…";
  if (knowledgeRecoveryTimer) window.clearTimeout(knowledgeRecoveryTimer);
  knowledgeRecoveryTimer = window.setTimeout(() => {
    knowledgeRecoveryTimer = null;
    writeKnowledgeRecoveryCopy();
  }, 900);
}
function clearKnowledgeRecoveryCopy(articleId) {
  try { localStorage.removeItem(knowledgeRecoveryKey(articleId || "")); } catch (error) {}
}
function showKnowledgeRecoveryCopy(article) {
  const panel = $("knowledgeRecoveryPanel");
  const text = $("knowledgeRecoveryText");
  const articleId = article?.articleId || "";
  let backup = null;
  try { backup = JSON.parse(localStorage.getItem(knowledgeRecoveryKey(articleId)) || "null"); } catch (error) {}
  if (!backup || backup.version !== 1 || !backup.fields || typeof backup.fields !== "object") {
    panel.hidden = true;
    knowledgeRecoveryPending = null;
    return;
  }
  if (article?.updatedAt && Date.parse(article.updatedAt) >= Date.parse(backup.savedAt || "")) {
    clearKnowledgeRecoveryCopy(articleId);
    panel.hidden = true;
    knowledgeRecoveryPending = null;
    return;
  }
  knowledgeRecoveryPending = backup;
  const savedAt = backup.savedAt ? new Date(backup.savedAt).toLocaleString() : "an earlier session";
  text.textContent = "An unsaved browser recovery copy from " + savedAt + " is available. Restore it to continue editing.";
  panel.hidden = false;
}
function restoreKnowledgeRecoveryCopy() {
  const backup = knowledgeRecoveryPending;
  if (!backup) return;
  const form = $("knowledgeForm");
  form.querySelectorAll("input, textarea, select").forEach(control => {
    const key = control.name || control.id;
    if (!key || !Object.prototype.hasOwnProperty.call(backup.fields, key)) return;
    const value = backup.fields[key];
    if (control.type === "checkbox") { control.checked = Boolean(value); return; }
    if (control.type === "radio") { control.checked = String(value) === control.value; return; }
    if (control.multiple) {
      const selected = new Set(Array.isArray(value) ? value.map(String) : []);
      Array.from(control.options).forEach(option => { option.selected = selected.has(option.value); });
      return;
    }
    control.value = value == null ? "" : String(value);
  });
  renderKnowledgeArticleCategoryPicker();
  $("knowledgeRecoveryPanel").hidden = true;
  knowledgeRecoveryPending = null;
  scheduleKnowledgeRecoveryCopy();
  scheduleKnowledgeServerAutosave();
  const status = $("knowledgeAutosaveStatus");
  if (status) status.textContent = "Recovery copy restored. Save the article to apply these changes.";
}
const knowledgeOriginalFillFormForRecovery = fillKnowledgeForm;
fillKnowledgeForm = function(item) {
  knowledgeOriginalFillFormForRecovery(item);
  knowledgeEditorIsDirty = false;
  showKnowledgeRecoveryCopy(item || null);
  const status = $("knowledgeAutosaveStatus");
  if (status) status.textContent = "Editor ready · unsaved changes are backed up in this browser.";
};
function resetKnowledgeForm(){
 $("knowledgeArticleId").value="";
 knowledgeEditorIsDirty=false;
 showKnowledgeRecoveryCopy(null);

 $("knowledgeArticleId").value="";$("knowledgeVersion").value="";
 $("knowledgeTitle").value="";$("knowledgeSlug").value="";$("knowledgeSummary").value="";
 $("knowledgeCategory").value="General";$("knowledgeTags").value="";$("knowledgeSortOrder").value="0";Array.from($("knowledgeCategoryIds").options).forEach(option=>option.selected=false);renderKnowledgeArticleCategoryPicker();
 $("knowledgeBody").value="";$("knowledgeStatus").value="draft";
 $("knowledgeMetaTitle").value="";$("knowledgeMetaDescription").value="";$("knowledgeMetaKeywords").value="";
 $("knowledgeSchemaType").value="inherit";$("knowledgeRobotsMeta").value="inherit";
 $("knowledgeSave").textContent="Save article";$("knowledgeHistory").hidden=true;$("knowledgeHistoryPanel").hidden=true;
 refreshKnowledgeMarkdownPreview("knowledgeBody","knowledgeBodyPreview");
}
function fillKnowledgeForm(item){
 $("knowledgeArticleId").value=item.articleId;$("knowledgeVersion").value=String(item.version||1);
 $("knowledgeTitle").value=item.title;$("knowledgeSlug").value=item.slug;
 $("knowledgeSummary").value=item.summary;$("knowledgeCategory").value=item.category;$("knowledgeTags").value=(item.tags||[]).join(", ");Array.from($("knowledgeCategoryIds").options).forEach(option=>option.selected=(item.categoryIds||[]).includes(option.value));renderKnowledgeArticleCategoryPicker();
 $("knowledgeSortOrder").value=String(item.sortOrder||0);
 $("knowledgeBody").value=item.bodyMarkdown;$("knowledgeStatus").value=item.status;
 $("knowledgeMetaTitle").value=item.metaTitle||"";
 $("knowledgeMetaDescription").value=item.metaDescription||"";
 $("knowledgeMetaKeywords").value=item.metaKeywords||"";
 $("knowledgeSchemaType").value=item.schemaType||"inherit";
 $("knowledgeRobotsMeta").value=item.robotsMeta||"inherit";
 $("knowledgeSave").textContent="Update article";$("knowledgeHistory").hidden=false;
 refreshKnowledgeMarkdownPreview("knowledgeBody","knowledgeBodyPreview");
 $("knowledgeTitle").focus();
}
async function refreshKnowledgeHistory(articleId){
 const panel=$("knowledgeHistoryPanel"),rows=$("knowledgeHistoryRows");
 panel.hidden=false;
 rows.innerHTML='<tr><td colspan="5" class="empty">Loading revision history…</td></tr>';
 try{
  const result=await api("/v1/admin/knowledge/articles/"+encodeURIComponent(articleId)+"/revisions?limit=50");
  const revisions=Array.isArray(result.items)?result.items:[];
  $("knowledgeHistoryCount").textContent=revisions.length+" revisions";
  rows.innerHTML=revisions.length?revisions.map(item=>'<tr><td class="event">v'+esc(item.version)+'</td><td>'+esc(date(item.createdAt))+'</td><td>'+esc(item.actorPrincipalId)+'</td><td>'+esc(item.snapshot?.title||"—")+'</td><td>'+esc(item.snapshot?.status||"—")+'</td></tr>').join(""):'<tr><td colspan="5" class="empty">No revision history was found.</td></tr>';
 }catch(error){
  $("knowledgeHistoryCount").textContent="Unavailable";
  rows.innerHTML='<tr><td colspan="5" class="empty">'+esc(error.message)+'</td></tr>';
 }
}
function renderKnowledgeArticleCategoryPicker(){
 const target=$("knowledgeArticleCategoryOptions"),select=$("knowledgeCategoryIds"),searchInput=$("knowledgeCategoryPickerSearch");
 if(!target||!select)return;
 const search=(searchInput?.value||"").trim().toLowerCase();
 const selected=new Set(Array.from(select.selectedOptions).map(option=>option.value));
 const active=knowledgeCategoriesCache.filter(category=>{
  if(category.status==="archived")return false;
  const haystack=[category.name,category.slug,category.description].join(" ").toLowerCase();
  return !search||haystack.includes(search);
 });
 if(!active.length){
  target.innerHTML='<p class="knowledge-article-category-empty">'+(knowledgeCategoriesCache.some(category=>category.status!=="archived")?"No categories match this search.":"No categories are available. Use Add category to create one.")+'</p>';
  return;
 }
 target.innerHTML=active.map(category=>{
  const depth=Math.max(0,Math.min(12,Number(category.depth||0)));
  const icon=String(category.iconClass||"fa-folder").trim().split(/\s+/).filter(Boolean);
  if(icon.length===1&&icon[0].startsWith("fa-"))icon.unshift("fa-solid");
  const iconMarkup=icon.length?'<i class="'+esc(icon.join(" "))+'" aria-hidden="true"></i>':'<i class="fa-solid fa-folder" aria-hidden="true"></i>';
  return '<label class="knowledge-article-category-option" style="--knowledge-category-depth:'+depth+'"><input type="checkbox" data-knowledge-article-category="'+esc(category.categoryId)+'"'+(selected.has(category.categoryId)?" checked":"")+'>'+iconMarkup+'<span class="knowledge-article-category-name">'+esc(category.name)+'</span>'+(category.status==="draft"?'<span class="knowledge-article-category-hidden">Hidden</span>':"")+'</label>';
 }).join("");
}
async function refreshKnowledgeCategories(additionalSelectedIds=[]){
 const result=await api("/v1/admin/knowledge/categories?status=all");
 knowledgeCategoriesCache=Array.isArray(result.items)?result.items:[];
 const active=knowledgeCategoriesCache.filter(category=>category.status!=="archived");
 const prefix=category=>"  ".repeat(Math.min(20,Number(category.depth||0)))+(Number(category.depth||0)>0?"↳ ":"");
 const articleSelect=$("knowledgeCategoryIds");
 const selected=new Set(Array.from(articleSelect.selectedOptions).map(option=>option.value));
 additionalSelectedIds.forEach(id=>selected.add(id));
 articleSelect.innerHTML=active.map(category=>'<option value="'+esc(category.categoryId)+'"'+(selected.has(category.categoryId)?" selected":"")+'>'+esc(prefix(category)+category.name+(category.status==="draft"?" (hidden)":""))+'</option>').join("");
 renderKnowledgeArticleCategoryPicker();
 const faqCategorySelect=$("knowledgeFaqCategoryId");
 if(faqCategorySelect){
  const faqSelected=faqCategorySelect.value;
  faqCategorySelect.innerHTML='<option value="">Choose a category</option>'+active.map(category=>'<option value="'+esc(category.categoryId)+'">'+esc(prefix(category)+category.name+(category.status==="draft"?" (hidden)":""))+'</option>').join("");
  if(active.some(category=>category.categoryId===faqSelected))faqCategorySelect.value=faqSelected;
 }
 const editingId=$("knowledgeCategoryId").value;
 $("knowledgeCategoryParent").innerHTML='<option value="">Top-level category</option>'+active.filter(category=>category.categoryId!==editingId).map(category=>'<option value="'+esc(category.categoryId)+'">'+esc(prefix(category)+category.name)+'</option>').join("");
 const previousFilter=$("knowledgeFilterCategory").value;
 $("knowledgeFilterCategory").innerHTML='<option value="">All categories</option>'+active.map(category=>'<option value="'+esc(category.categoryId)+'">'+esc(prefix(category)+category.name)+'</option>').join("");
 if(active.some(category=>category.categoryId===previousFilter))$("knowledgeFilterCategory").value=previousFilter;
 renderKnowledgeCategoryList();
}
$("knowledgeCategorySearch").addEventListener("input",event=>{
 knowledgeCategorySearch=event.target.value||"";
 renderKnowledgeCategoryList();
});
document.querySelector(".knowledge-category-tabs")?.addEventListener("click",event=>{
 const button=event.target.closest("[data-knowledge-category-view]");
 if(!button)return;
 const view=button.dataset.knowledgeCategoryView;
 if(!["all","published","draft","archived"].includes(view))return;
 knowledgeCategoryView=view;
 renderKnowledgeCategoryList();
});
$("knowledgeCategoryPickerSearch").addEventListener("input",renderKnowledgeArticleCategoryPicker);
$("knowledgeArticleCategoryOptions").addEventListener("change",event=>{
 const checkbox=event.target.closest("[data-knowledge-article-category]");
 if(!checkbox)return;
 const option=Array.from($("knowledgeCategoryIds").options).find(item=>item.value===checkbox.dataset.knowledgeArticleCategory);
 if(option)option.selected=checkbox.checked;
});
$("knowledgeQuickAddCategory").addEventListener("click",async()=>{
 const input=$("knowledgeQuickCategoryName"),button=$("knowledgeQuickAddCategory"),message=$("knowledgeQuickCategoryMessage");
 const name=input.value.trim();
 if(!name){input.focus();message.textContent="Enter a category name first.";return;}
 button.disabled=true;message.textContent="Creating category…";
 try{
  const created=await api("/v1/admin/knowledge/categories",{method:"POST",body:JSON.stringify({
   name,slug:"",description:"",iconClass:"fa-folder",parentCategoryId:null,status:"published",sortOrder:0
  })});
  if(!created||!created.categoryId)throw new Error("The category was created but its identifier was not returned.");
  input.value="";
  await refreshKnowledgeCategories([created.categoryId]);
  message.textContent="Category created and selected. Save the article to keep the assignment.";
  toast("Category created and selected.");
 }catch(error){
  message.textContent=error.message||"The category could not be created.";
  toast(message.textContent);
 }finally{button.disabled=false;}
});
$("knowledgeForm").addEventListener("input", scheduleKnowledgeRecoveryCopy);
$("knowledgeForm").addEventListener("input", scheduleKnowledgeServerAutosave);
$("knowledgeForm").addEventListener("change", scheduleKnowledgeRecoveryCopy);
$("knowledgeForm").addEventListener("change", scheduleKnowledgeServerAutosave);
$("knowledgeRestoreRecovery").addEventListener("click", restoreKnowledgeRecoveryCopy);
$("knowledgeDismissRecovery").addEventListener("click", () => {
  clearKnowledgeRecoveryCopy(knowledgeRecoveryArticleId());
  api(knowledgeServerAutosaveUrl(knowledgeRecoveryArticleId()||"new"),{method:"DELETE",body:"{}"}).catch(()=>{});
  knowledgeServerRecoveryPending=null;
  $("knowledgeRecoveryPanel").hidden = true;
  knowledgeRecoveryPending = null;
  const status = $("knowledgeAutosaveStatus");
  if (status) status.textContent = "Recovery copy dismissed. Save the article to apply changes.";
});
window.addEventListener("beforeunload", event => {
  if (!knowledgeEditorIsDirty) return;
  event.preventDefault();
  event.returnValue = "";
});
function syncKnowledgeCategoryIcon(){
 const input=$("knowledgeCategoryIconClass"),preview=$("knowledgeCategoryIconPreview");
 if(!input||!preview)return;
 const value=input.value.trim()||"fa-folder";
 const classes=value.split(/\s+/).filter(Boolean);
 if(classes.length===1&&classes[0].startsWith("fa-"))classes.unshift("fa-solid");
 preview.className=classes.join(" ");
 document.querySelectorAll("[data-category-icon]").forEach(button=>{
  button.setAttribute("aria-pressed",button.dataset.categoryIcon===value?"true":"false");
 });
}
function resetKnowledgeCategoryForm(){
 $("knowledgeCategoryId").value="";$("knowledgeCategoryName").value="";$("knowledgeCategorySlug").value="";
 $("knowledgeCategoryDescription").value="";$("knowledgeCategoryParent").value="";
 $("knowledgeCategoryIconClass").value="fa-folder";syncKnowledgeCategoryIcon();
 $("knowledgeCategoryStatus").value="published";$("knowledgeCategorySortOrder").value="0";
 $("knowledgeCategorySave").textContent="Save category";
}
function fillKnowledgeCategoryForm(category){
 $("knowledgeCategoryId").value=category.categoryId;$("knowledgeCategoryName").value=category.name;
 $("knowledgeCategorySlug").value=category.slug;$("knowledgeCategoryIconClass").value=category.iconClass||"fa-folder";syncKnowledgeCategoryIcon();$("knowledgeCategoryDescription").value=category.description||"";
 $("knowledgeCategoryParent").value=category.parentCategoryId||"";
 $("knowledgeCategoryStatus").value=category.status==="draft"?"draft":"published";
 $("knowledgeCategorySortOrder").value=String(category.sortOrder||0);
 $("knowledgeCategorySave").textContent=category.status==="archived"?"Restore category":"Update category";
 $("knowledgeCategoryName").focus();
}
$("knowledgeCategoryForm").addEventListener("submit",async event=>{
 event.preventDefault();const button=$("knowledgeCategorySave");button.disabled=true;
 const id=$("knowledgeCategoryId").value;
 const payload={name:$("knowledgeCategoryName").value,slug:$("knowledgeCategorySlug").value,
  description:$("knowledgeCategoryDescription").value,iconClass:$("knowledgeCategoryIconClass").value.trim()||"fa-folder",parentCategoryId:$("knowledgeCategoryParent").value||null,
  status:$("knowledgeCategoryStatus").value,sortOrder:Number($("knowledgeCategorySortOrder").value||0)};
 try{
  await api(id?"/v1/admin/knowledge/categories/"+encodeURIComponent(id):"/v1/admin/knowledge/categories",
   {method:id?"PUT":"POST",body:JSON.stringify(payload)});
  toast(id?"Knowledge category updated.":"Knowledge category created.");
  resetKnowledgeCategoryForm();await refreshKnowledgeCategories();await refreshKnowledge();
 }catch(error){toast(error.message);}
 finally{button.disabled=false;}
});
$("knowledgeCategoryReset").addEventListener("click",resetKnowledgeCategoryForm);
$("knowledgeCategoryIconClass").addEventListener("input",syncKnowledgeCategoryIcon);
$("knowledgeCategoryIconChoices").addEventListener("click",event=>{
 const button=event.target.closest("[data-category-icon]");
 if(!button)return;
 $("knowledgeCategoryIconClass").value=button.dataset.categoryIcon;
 syncKnowledgeCategoryIcon();
});
$("knowledgeCategoryRows").addEventListener("click",async event=>{
 const edit=event.target.closest("[data-knowledge-category-edit]");
 const archive=event.target.closest("[data-knowledge-category-archive]");
 const restore=event.target.closest("[data-knowledge-category-restore]");
 const permanent=event.target.closest("[data-knowledge-category-permanent]");
 if(edit){
  const category=knowledgeCategoriesCache.find(item=>item.categoryId===edit.dataset.knowledgeCategoryEdit);
  if(category){fillKnowledgeCategoryForm(category);await refreshKnowledgeCategories();$("knowledgeCategoryParent").value=category.parentCategoryId||"";}
  return;
 }
 if(restore){
  const category=knowledgeCategoriesCache.find(item=>item.categoryId===restore.dataset.knowledgeCategoryRestore);
  restore.disabled=true;
  try{
   await api("/v1/admin/knowledge/categories/"+encodeURIComponent(restore.dataset.knowledgeCategoryRestore)+"/restore",{method:"POST",body:"{}"});
   toast("Category restored as Hidden. Publish it when it is ready for public browsing.");
   resetKnowledgeCategoryForm();await refreshKnowledgeCategories();await refreshKnowledge();
  }catch(error){toast(error.message||"Category could not be restored.");restore.disabled=false;}
  return;
 }
 if(permanent){
  const category=knowledgeCategoriesCache.find(item=>item.categoryId===permanent.dataset.knowledgeCategoryPermanent);
  if(!category)return;
  const typed=window.prompt("Permanently delete '"+category.name+"'? This cannot be undone. Type the category name to confirm.");
  if(typed!==category.name)return;
  permanent.disabled=true;
  try{
   await api("/v1/admin/knowledge/categories/"+encodeURIComponent(category.categoryId)+"/permanent",{method:"DELETE",body:"{}"});
   toast("Category permanently deleted.");
   resetKnowledgeCategoryForm();await refreshKnowledgeCategories();await refreshKnowledge();
  }catch(error){toast(error.message||"Category cannot be permanently deleted while it has article assignments or subcategories.");permanent.disabled=false;}
  return;
 }
 if(archive){
  if(!window.confirm("Move this category to Trash? Its article links and content will be retained."))return;
  archive.disabled=true;
  try{
   await api("/v1/admin/knowledge/categories/"+encodeURIComponent(archive.dataset.knowledgeCategoryArchive),{method:"DELETE",body:"{}"});
   toast("Category moved to Trash.");resetKnowledgeCategoryForm();await refreshKnowledgeCategories();await refreshKnowledge();
  }catch(error){toast(error.message);archive.disabled=false;}
 }
});

async function refreshKnowledgeFaqArticleOptions(){
 const select=$("knowledgeFaqArticleId");
 if(!select)return;
 const previous=select.value;
 const data=await api("/v1/admin/knowledge/articles?status=all&limit=100");
 const items=(Array.isArray(data.items)?data.items:[]).filter(item=>item.status!=="archived");
 select.innerHTML='<option value="">Choose an article</option>'+items.map(item=>'<option value="'+esc(item.articleId)+'">'+esc(item.title+(item.status==="draft"?" (draft)":""))+'</option>').join("");
 if(items.some(item=>item.articleId===previous))select.value=previous;
}
function syncKnowledgeFaqContextFields(){
 const context=$("knowledgeFaqContext")?.value||"home";
 const categoryField=$("knowledgeFaqCategoryField"),articleField=$("knowledgeFaqArticleField");
 if(categoryField)categoryField.hidden=context!=="category";
 if(articleField)articleField.hidden=context!=="article";
 $("knowledgeFaqCategoryId").required=context==="category";
 $("knowledgeFaqArticleId").required=context==="article";
 if(context!=="category")$("knowledgeFaqCategoryId").value="";
 if(context!=="article")$("knowledgeFaqArticleId").value="";
}
async function refreshKnowledgeFaqs(){
 const rows=$("knowledgeFaqRows");
 try{
  await refreshKnowledgeFaqArticleOptions();
  const query=new URLSearchParams({status:$("knowledgeFaqFilterStatus").value,q:$("knowledgeFaqSearch").value.trim(),limit:"100"});
  const data=await api("/v1/admin/knowledge/faqs?"+query.toString());
  const items=Array.isArray(data.items)?data.items:[];
  $("knowledgeFaqCount").textContent=Number(data.total||0)+" FAQs";
  rows.innerHTML=items.length?items.map(item=>{
   const statusClass=item.status==="published"?"effective-on":item.status==="draft"?"effective-off":"manual-off";
   return '<tr><td class="event">'+esc(item.question)+'</td><td>'+esc(item.placement==="contact"?"Contact page":item.articleTitle||item.categoryName||"Help Center home")+'</td><td><span class="presence-pill '+statusClass+'">'+esc(item.status)+'</span></td><td>'+esc(item.sortOrder)+'</td><td>'+esc(date(item.updatedAt))+'</td><td>'+(item.status!=="archived"?'<button type="button" class="replay" data-knowledge-faq-edit="'+esc(item.faqId)+'">Edit</button> <button type="button" class="replay" data-knowledge-faq-archive="'+esc(item.faqId)+'">Archive</button> ':'')+'<button type="button" class="replay" data-knowledge-faq-history="'+esc(item.faqId)+'">History</button></td></tr>';
  }).join(""):'<tr><td colspan="6" class="empty">No FAQs match this filter.</td></tr>';
  window.__HC_KNOWLEDGE_FAQ_CACHE__=items;
 }catch(error){
  $("knowledgeFaqCount").textContent="Unavailable";
  rows.innerHTML='<tr><td colspan="6" class="empty">'+esc(error.message)+'</td></tr>';
 }
}
let knowledgeFaqAutosaveTimer = null;
let knowledgeFaqAutosaveInFlight = false;
let knowledgeFaqAutosaveQueued = false;
let knowledgeFaqAutosavePending = Promise.resolve();
let knowledgeFaqRecoveryPending = null;
function knowledgeFaqAutosaveUrl(faqId) {
 return "/v1/admin/knowledge/faqs/"+encodeURIComponent(faqId||"new")+"/autosave";
}
function knowledgeFaqRecoveryKey(faqId) {
 return "hck:knowledge-faq-recovery:v1:"+(faqId||"new");
}
function readKnowledgeFaqBrowserRecovery(faqId) {
 try{
  const raw=window.localStorage.getItem(knowledgeFaqRecoveryKey(faqId));
  if(!raw)return null;
  const saved=JSON.parse(raw);
  if(!saved||!saved.fields||typeof saved.fields.question!=="string"||typeof saved.fields.answerMarkdown!=="string")return null;
  return {faqId:faqId||"new",baseVersion:Number(saved.baseVersion||0),fields:saved.fields,savedAt:saved.savedAt||"",source:"browser"};
 }catch{return null;}
}
function writeKnowledgeFaqBrowserRecovery(faqId) {
 try{
  window.localStorage.setItem(knowledgeFaqRecoveryKey(faqId),JSON.stringify({
   fields:{question:$("knowledgeFaqQuestion").value,answerMarkdown:$("knowledgeFaqAnswer").value},
   savedAt:new Date().toISOString(),baseVersion:Number($("knowledgeFaqVersion").value||0)
  }));
 }catch{}
}
function clearKnowledgeFaqBrowserRecovery(faqId) {
 try{window.localStorage.removeItem(knowledgeFaqRecoveryKey(faqId));}catch{}
}
function showKnowledgeFaqRecovery(saved) {
 if(!saved||!saved.fields)return;
 knowledgeFaqRecoveryPending=saved;
 const panel=$("knowledgeFaqRecoveryPanel"),message=$("knowledgeFaqRecoveryText");
 if(panel&&message){
  const source=saved.source==="browser"?"This browser":"Server";
  message.textContent=source+" recovery copy from "+(saved.savedAt?new Date(saved.savedAt).toLocaleString():"an earlier editing session")+" is available. Restore it to continue editing.";
  panel.hidden=false;
 }
}
async function loadKnowledgeFaqServerRecovery(item) {
 const faqId=item?.faqId||"new";
 let serverCopy=null;
 try{serverCopy=await api(knowledgeFaqAutosaveUrl(faqId));}catch{}
 if(serverCopy?.fields)serverCopy={...serverCopy,source:"server"};
 const browserCopy=readKnowledgeFaqBrowserRecovery(faqId);
 if(item&&serverCopy&&Number(serverCopy.baseVersion)!==Number(item.version))serverCopy=null;
 if(item&&browserCopy&&browserCopy.baseVersion>0&&browserCopy.baseVersion<Number(item.version)){
  clearKnowledgeFaqBrowserRecovery(faqId);
  if(serverCopy)showKnowledgeFaqRecovery(serverCopy);
  return serverCopy;
 }
 const chosen=serverCopy&&browserCopy
  ?(Date.parse(serverCopy.savedAt||"")>=Date.parse(browserCopy.savedAt||"")?serverCopy:browserCopy)
  :(serverCopy||browserCopy);
 if(chosen)showKnowledgeFaqRecovery(chosen);
 return chosen;
}
function scheduleKnowledgeFaqBrowserRecovery() {
 writeKnowledgeFaqBrowserRecovery($("knowledgeFaqId").value||"new");
}
function scheduleKnowledgeFaqServerAutosave() {
 if(knowledgeFaqAutosaveTimer)clearTimeout(knowledgeFaqAutosaveTimer);
 knowledgeFaqAutosaveTimer=setTimeout(async()=>{
  knowledgeFaqAutosaveTimer=null;
  if(knowledgeFaqAutosaveInFlight){knowledgeFaqAutosaveQueued=true;return;}
  knowledgeFaqAutosaveInFlight=true;
  const faqId=$("knowledgeFaqId").value||"new";
  const payload={
   baseVersion:Number($("knowledgeFaqVersion").value||0),
   fields:{question:$("knowledgeFaqQuestion").value,answerMarkdown:$("knowledgeFaqAnswer").value}
  };
  knowledgeFaqAutosavePending=(async()=>{
   try{
    const saved=await api(knowledgeFaqAutosaveUrl(faqId),{method:"POST",body:JSON.stringify(payload)});
    const sameEditor=faqId===($("knowledgeFaqId").value||"new");
    const status=$("knowledgeFaqAutosaveStatus");
    if(saved.created&&sameEditor){
     $("knowledgeFaqId").value=saved.faqId;
     $("knowledgeFaqVersion").value=String(saved.baseVersion||1);
     $("knowledgeFaqSave").textContent="Update FAQ";
     clearKnowledgeFaqBrowserRecovery("new");
     if(status)status.textContent="FAQ draft created and autosaved at "+new Date(saved.savedAt).toLocaleTimeString()+".";
     refreshKnowledgeFaqs().catch(()=>{});
    }else if(saved.draftUpdated){
     if(sameEditor&&saved.baseVersion)$("knowledgeFaqVersion").value=String(saved.baseVersion);
     clearKnowledgeFaqBrowserRecovery(faqId);
     if(status)status.textContent="Draft FAQ autosaved at "+new Date(saved.savedAt).toLocaleTimeString()+". Changes are saved to this draft.";
    }else{
     knowledgeFaqRecoveryPending=saved;
     if(status)status.textContent="Server recovery saved at "+new Date(saved.savedAt).toLocaleTimeString()+". Save the FAQ to apply changes.";
    }
   }catch(error){
    const status=$("knowledgeFaqAutosaveStatus");
    if(status)status.textContent=(error.message||"FAQ server recovery failed.")+" Browser recovery remains available.";
   }
  })();
  try{await knowledgeFaqAutosavePending;}
  finally{
   knowledgeFaqAutosaveInFlight=false;
   if(knowledgeFaqAutosaveQueued){
    knowledgeFaqAutosaveQueued=false;
    scheduleKnowledgeFaqServerAutosave();
   }
  }
 },900);
}
function restoreKnowledgeFaqRecovery() {
 const saved=knowledgeFaqRecoveryPending;
 if(!saved?.fields)return;
 $("knowledgeFaqQuestion").value=saved.fields.question;
 $("knowledgeFaqAnswer").value=saved.fields.answerMarkdown;
 refreshKnowledgeMarkdownPreview("knowledgeFaqAnswer","knowledgeFaqAnswerPreview");
 $("knowledgeFaqRecoveryPanel").hidden=true;
 knowledgeFaqRecoveryPending=null;
 scheduleKnowledgeFaqBrowserRecovery();
 scheduleKnowledgeFaqServerAutosave();
 const status=$("knowledgeFaqAutosaveStatus");
 if(status)status.textContent="Recovery copy restored. Saving your changes…";
}
$("knowledgeFaqRestoreRecovery").addEventListener("click",restoreKnowledgeFaqRecovery);
$("knowledgeFaqDismissRecovery").addEventListener("click",()=>{
 const faqId=$("knowledgeFaqId").value||"new";
 clearKnowledgeFaqBrowserRecovery(faqId);
 api(knowledgeFaqAutosaveUrl(faqId),{method:"DELETE",body:"{}"}).catch(()=>{});
 knowledgeFaqRecoveryPending=null;
 $("knowledgeFaqRecoveryPanel").hidden=true;
 const status=$("knowledgeFaqAutosaveStatus");
 if(status)status.textContent="Recovery copy dismissed. Save the FAQ to apply changes.";
});
$("knowledgeFaqForm").addEventListener("input",()=>{
 scheduleKnowledgeFaqBrowserRecovery();
 scheduleKnowledgeFaqServerAutosave();
});
$("knowledgeFaqForm").addEventListener("change",()=>{
 scheduleKnowledgeFaqBrowserRecovery();
 scheduleKnowledgeFaqServerAutosave();
});
function resetKnowledgeFaqForm(){
 $("knowledgeFaqId").value="";$("knowledgeFaqVersion").value="";
 $("knowledgeFaqQuestion").value="";$("knowledgeFaqAnswer").value="";
 $("knowledgeFaqContext").value="home";
 $("knowledgeFaqCategoryId").value="";$("knowledgeFaqArticleId").value="";
 $("knowledgeFaqStatus").value="draft";$("knowledgeFaqSortOrder").value="0";
 $("knowledgeFaqSave").textContent="Save FAQ";
 syncKnowledgeFaqContextFields();
 refreshKnowledgeMarkdownPreview("knowledgeFaqAnswer","knowledgeFaqAnswerPreview");
 $("knowledgeFaqHistoryPanel").hidden=true;
 $("knowledgeFaqRecoveryPanel").hidden=true;
 if(knowledgeFaqAutosaveTimer){clearTimeout(knowledgeFaqAutosaveTimer);knowledgeFaqAutosaveTimer=null;}
 knowledgeFaqRecoveryPending=null;
 const faqStatus=$("knowledgeFaqAutosaveStatus");
 if(faqStatus)faqStatus.textContent="FAQ recovery is available while you edit. Save the FAQ to apply changes.";
}
function fillKnowledgeFaqForm(item){
 $("knowledgeFaqId").value=item.faqId;$("knowledgeFaqVersion").value=String(item.version||1);
 $("knowledgeFaqQuestion").value=item.question;$("knowledgeFaqAnswer").value=item.answerMarkdown;
 $("knowledgeFaqContext").value=item.articleId?"article":item.categoryId?"category":item.placement==="contact"?"contact":"home";
 $("knowledgeFaqCategoryId").value=item.categoryId||"";$("knowledgeFaqArticleId").value=item.articleId||"";
 $("knowledgeFaqStatus").value=item.status;$("knowledgeFaqSortOrder").value=String(item.sortOrder||0);
 syncKnowledgeFaqContextFields();
 $("knowledgeFaqSave").textContent="Update FAQ";
 $("knowledgeFaqRecoveryPanel").hidden=true;
 refreshKnowledgeMarkdownPreview("knowledgeFaqAnswer","knowledgeFaqAnswerPreview");$("knowledgeFaqQuestion").focus();
}
async function refreshKnowledgeFaqHistory(faqId){
 const panel=$("knowledgeFaqHistoryPanel"),rows=$("knowledgeFaqHistoryRows");
 panel.hidden=false;rows.innerHTML='<tr><td colspan="5" class="empty">Loading revision history…</td></tr>';
 try{
  const result=await api("/v1/admin/knowledge/faqs/"+encodeURIComponent(faqId)+"/revisions?limit=50");
  const revisions=Array.isArray(result.items)?result.items:[];
  $("knowledgeFaqHistoryCount").textContent=revisions.length+" revisions";
  rows.innerHTML=revisions.length?revisions.map(item=>'<tr><td class="event">v'+esc(item.version)+'</td><td>'+esc(date(item.createdAt))+'</td><td>'+esc(item.actorPrincipalId)+'</td><td>'+esc(item.snapshot?.question||"—")+'</td><td>'+esc(item.snapshot?.status||"—")+'</td></tr>').join(""):'<tr><td colspan="5" class="empty">No revision history was found.</td></tr>';
 }catch(error){
  $("knowledgeFaqHistoryCount").textContent="Unavailable";
  rows.innerHTML='<tr><td colspan="5" class="empty">'+esc(error.message)+'</td></tr>';
 }
}
$("knowledgeFaqForm").addEventListener("submit",async event=>{
 event.preventDefault();const button=$("knowledgeFaqSave");button.disabled=true;
 if(knowledgeFaqAutosaveTimer){clearTimeout(knowledgeFaqAutosaveTimer);knowledgeFaqAutosaveTimer=null;}
 knowledgeFaqAutosaveQueued=false;
 if(knowledgeFaqAutosaveInFlight)await knowledgeFaqAutosavePending;
 const id=$("knowledgeFaqId").value;
 const payload={
  question:$("knowledgeFaqQuestion").value,
  answerMarkdown:$("knowledgeFaqAnswer").value,
  categoryId:$("knowledgeFaqContext").value==="category"?($("knowledgeFaqCategoryId").value||null):null,
  articleId:$("knowledgeFaqContext").value==="article"?($("knowledgeFaqArticleId").value||null):null,
  placement:$("knowledgeFaqContext").value==="contact"?"contact":"home",
  status:$("knowledgeFaqStatus").value,
  sortOrder:Number($("knowledgeFaqSortOrder").value||0)
 };
 if(id)payload.expectedVersion=Number($("knowledgeFaqVersion").value||0);
 try{
  const saved=await api(id?"/v1/admin/knowledge/faqs/"+encodeURIComponent(id):"/v1/admin/knowledge/faqs",
   {method:id?"PUT":"POST",body:JSON.stringify(payload)});
  toast(id?"FAQ updated.":"FAQ created.");
  if(id){fillKnowledgeFaqForm(saved);$("knowledgeFaqVersion").value=String(saved.version||1);}
  else resetKnowledgeFaqForm();
  if(id)api(knowledgeFaqAutosaveUrl(id),{method:"DELETE",body:"{}"}).catch(()=>{});
  api(knowledgeFaqAutosaveUrl("new"),{method:"DELETE",body:"{}"}).catch(()=>{});
  clearKnowledgeFaqBrowserRecovery(id||"");
  clearKnowledgeFaqBrowserRecovery("new");
  knowledgeFaqRecoveryPending=null;
  await refreshKnowledgeFaqs();
 }catch(error){toast(error.message);}
 finally{button.disabled=false;}
});
$("knowledgeFaqReset").addEventListener("click",async()=>{
 if(knowledgeFaqAutosaveTimer){clearTimeout(knowledgeFaqAutosaveTimer);knowledgeFaqAutosaveTimer=null;}
 knowledgeFaqAutosaveQueued=false;
 if(knowledgeFaqAutosaveInFlight)await knowledgeFaqAutosavePending;
 const faqId=$("knowledgeFaqId").value||"new";
 clearKnowledgeFaqBrowserRecovery(faqId);
 api(knowledgeFaqAutosaveUrl(faqId),{method:"DELETE",body:"{}"}).catch(()=>{});
 resetKnowledgeFaqForm();
});
$("knowledgeFaqContext").addEventListener("change",syncKnowledgeFaqContextFields);
$("knowledgeFaqFilter").addEventListener("click",refreshKnowledgeFaqs);
$("knowledgeFaqSearch").addEventListener("keydown",event=>{if(event.key==="Enter")refreshKnowledgeFaqs();});
$("knowledgeFaqRows").addEventListener("click",async event=>{
 const edit=event.target.closest("[data-knowledge-faq-edit]");
 const archive=event.target.closest("[data-knowledge-faq-archive]");
 const history=event.target.closest("[data-knowledge-faq-history]");
 const items=window.__HC_KNOWLEDGE_FAQ_CACHE__||[];
 if(edit){
  const item=items.find(value=>value.faqId===edit.dataset.knowledgeFaqEdit);
  if(item){fillKnowledgeFaqForm(item);await loadKnowledgeFaqServerRecovery(item);}
  await refreshKnowledgeFaqHistory(edit.dataset.knowledgeFaqEdit);return;
 }
 if(history){
  const item=items.find(value=>value.faqId===history.dataset.knowledgeFaqHistory);
  if(item&&item.status!=="archived"){fillKnowledgeFaqForm(item);await loadKnowledgeFaqServerRecovery(item);}
  await refreshKnowledgeFaqHistory(history.dataset.knowledgeFaqHistory);return;
 }
 if(archive){
  if(!window.confirm("Archive this FAQ? It will be hidden from customers, while its content and revision history are retained."))return;
  archive.disabled=true;
  try{
   await api("/v1/admin/knowledge/faqs/"+encodeURIComponent(archive.dataset.knowledgeFaqArchive),{method:"DELETE",body:"{}"});
   toast("FAQ archived.");
   if($("knowledgeFaqId").value===archive.dataset.knowledgeFaqArchive)resetKnowledgeFaqForm();
   await refreshKnowledgeFaqs();
  }catch(error){toast(error.message);archive.disabled=false;}
 }
});
loadKnowledgeFaqServerRecovery(null).catch(()=>{});

async function refreshKnowledgeAnalytics(){
 const topRows=$("knowledgeAnalyticsTopRows"),dailyRows=$("knowledgeAnalyticsDailyRows");
 const days=Number($("knowledgeAnalyticsDays").value||30);
 try{
  const result=await api("/v1/admin/knowledge/analytics?days="+days);
  const summary=result.summary||{};
  $("knowledgeAnalyticsViews").textContent=String(summary.articleViews||0);
  $("knowledgeAnalyticsSearches").textContent=String(summary.searchSessions||0);
  $("knowledgeAnalyticsZero").textContent=String(summary.zeroResultSearches||0);
  $("knowledgeAnalyticsZeroRate").textContent=Number(summary.zeroResultRate||0)+"%";
  $("knowledgeAnalyticsPeriod").textContent="Last "+days+" days";
  const top=Array.isArray(result.topArticles)?result.topArticles:[];
  topRows.innerHTML=top.length?top.map(item=>'<tr><td><a href="/knowledge.html?article='+encodeURIComponent(item.slug)+'" target="_blank" rel="noopener">'+esc(item.title)+'</a></td><td>'+Number(item.views||0)+'</td></tr>').join(""):'<tr><td colspan="2" class="empty">No article views recorded for this period.</td></tr>';
  const daily=Array.isArray(result.daily)?result.daily:[];
  dailyRows.innerHTML=daily.length?daily.slice().reverse().map(item=>'<tr><td>'+esc(date(item.date))+'</td><td>'+Number(item.searchSessions||0)+'</td><td>'+Number(item.zeroResultSearches||0)+'</td><td>'+Number(item.articleViews||0)+'</td></tr>').join(""):'<tr><td colspan="4" class="empty">No activity recorded for this period.</td></tr>';
 }catch(error){
  $("knowledgeAnalyticsPeriod").textContent="Unavailable";
  topRows.innerHTML='<tr><td colspan="2" class="empty">'+esc(error.message)+'</td></tr>';
  dailyRows.innerHTML='<tr><td colspan="4" class="empty">'+esc(error.message)+'</td></tr>';
 }
}
$("knowledgeAnalyticsRefresh").addEventListener("click",refreshKnowledgeAnalytics);
$("knowledgeAnalyticsDays").addEventListener("change",refreshKnowledgeAnalytics);

let editingKnowledgeSynonymId="";
function resetKnowledgeSynonymForm(){
 editingKnowledgeSynonymId="";
 $("knowledgeSynonymCanonical").value="";
 $("knowledgeSynonymAliases").value="";
 $("knowledgeSynonymStatus").value="active";
 $("knowledgeSynonymSave").textContent="Add synonym rule";
}
async function refreshKnowledgeSynonyms(){
 const rows=$("knowledgeSynonymRows");
 try{
  const result=await api("/v1/admin/knowledge/search-synonyms");
  const items=Array.isArray(result.items)?result.items:[];
  $("knowledgeSynonymsCount").textContent=items.length+" rules";
  rows.innerHTML=items.length?items.map(item=>'<tr><td><strong>'+esc(item.canonicalTerm)+'</strong></td><td>'+esc((item.synonyms||[]).join(", ")||"—")+'</td><td><span class="presence-pill '+(item.status==="active"?"effective-on":"effective-off")+'">'+esc(item.status)+'</span></td><td>'+esc(date(item.updatedAt))+'</td><td><button type="button" class="replay" data-knowledge-synonym-edit="'+esc(item.synonymId)+'">Edit</button> <button type="button" class="replay" data-knowledge-synonym-delete="'+esc(item.synonymId)+'">Delete</button></td></tr>').join(""):'<tr><td colspan="5" class="empty">No synonym rules configured. Add a canonical term and its alternatives above.</td></tr>';
  window.__HC_KNOWLEDGE_SYNONYMS__=items;
 }catch(error){
  $("knowledgeSynonymsCount").textContent="Unavailable";
  rows.innerHTML='<tr><td colspan="5" class="empty">'+esc(error.message)+'</td></tr>';
 }
}
$("knowledgeSynonymForm").addEventListener("submit",async event=>{
 event.preventDefault();
 const button=$("knowledgeSynonymSave");button.disabled=true;
 const payload={
  canonicalTerm:$("knowledgeSynonymCanonical").value.trim(),
  synonyms:$("knowledgeSynonymAliases").value.split(",").map(value=>value.trim()).filter(Boolean),
  status:$("knowledgeSynonymStatus").value
 };
 try{
  const path=editingKnowledgeSynonymId?"/v1/admin/knowledge/search-synonyms/"+encodeURIComponent(editingKnowledgeSynonymId):"/v1/admin/knowledge/search-synonyms";
  await api(path,{method:editingKnowledgeSynonymId?"PUT":"POST",body:JSON.stringify(payload)});
  toast(editingKnowledgeSynonymId?"Search synonym rule updated.":"Search synonym rule added.");
  resetKnowledgeSynonymForm();await refreshKnowledgeSynonyms();
 }catch(error){toast(error.message);}
 finally{button.disabled=false;}
});
$("knowledgeSynonymReset").addEventListener("click",resetKnowledgeSynonymForm);
$("knowledgeSynonymRows").addEventListener("click",async event=>{
 const edit=event.target.closest("[data-knowledge-synonym-edit]");
 const remove=event.target.closest("[data-knowledge-synonym-delete]");
 const items=window.__HC_KNOWLEDGE_SYNONYMS__||[];
 if(edit){
  const item=items.find(value=>value.synonymId===edit.dataset.knowledgeSynonymEdit);
  if(!item)return;
  editingKnowledgeSynonymId=item.synonymId;
  $("knowledgeSynonymCanonical").value=item.canonicalTerm;
  $("knowledgeSynonymAliases").value=(item.synonyms||[]).join(", ");
  $("knowledgeSynonymStatus").value=item.status;
  $("knowledgeSynonymSave").textContent="Update synonym rule";
  $("knowledgeSynonymCanonical").focus();
  return;
 }
 if(remove){
  const item=items.find(value=>value.synonymId===remove.dataset.knowledgeSynonymDelete);
  if(!item||!window.confirm("Delete the synonym rule for "+item.canonicalTerm+"?"))return;
  try{
   await api("/v1/admin/knowledge/search-synonyms/"+encodeURIComponent(item.synonymId),{method:"DELETE",body:"{}"});
   if(editingKnowledgeSynonymId===item.synonymId)resetKnowledgeSynonymForm();
   toast("Search synonym rule deleted.");await refreshKnowledgeSynonyms();
  }catch(error){toast(error.message);}
 }
});
async function refreshKnowledgeFeedback(){
 const rows=$("knowledgeFeedbackRows");
 try{
  const result=await api("/v1/admin/knowledge/feedback?limit=200");
  const items=Array.isArray(result.items)?result.items:[];
  const total=Number(result.total||0),helpful=Number(result.helpful||0),notHelpful=Number(result.notHelpful||0);
  $("knowledgeFeedbackCount").textContent=total+" responses";
  $("knowledgeFeedbackTotal").textContent=String(total);
  $("knowledgeFeedbackHelpful").textContent=String(helpful);
  $("knowledgeFeedbackNotHelpful").textContent=String(notHelpful);
  $("knowledgeFeedbackRate").textContent=total?Math.round(helpful/total*100)+"%":"—";
  rows.innerHTML=items.length?items.map(item=>'<tr><td><a href="/knowledge.html?article='+encodeURIComponent(item.articleSlug)+'" target="_blank" rel="noopener">'+esc(item.articleTitle)+'</a></td><td><span class="presence-pill '+(item.helpful?"effective-on":"effective-off")+'">'+(item.helpful?"Helpful":"Not helpful")+'</span></td><td class="event">'+esc(item.comment||"—")+'</td><td>'+esc(date(item.updatedAt))+'</td></tr>').join(""):'<tr><td colspan="4" class="empty">No customer feedback has been submitted yet.</td></tr>';
 }catch(error){
  $("knowledgeFeedbackCount").textContent="Unavailable";
  rows.innerHTML='<tr><td colspan="4" class="empty">'+esc(error.message)+'</td></tr>';
 }
}
$("knowledgeFeedbackRefresh").addEventListener("click",refreshKnowledgeFeedback);

["knowledgeBody","knowledgeFaqAnswer"].forEach(id=>{
 const textarea=$(id);
 if(textarea)textarea.addEventListener("input",()=>refreshKnowledgeMarkdownPreview(id,id==="knowledgeBody"?"knowledgeBodyPreview":"knowledgeFaqAnswerPreview"));
});
document.querySelectorAll("[data-md-action]").forEach(button=>{
 button.addEventListener("click",()=>{
  const textarea=$(button.dataset.mdTarget);
  if(textarea)applyKnowledgeMarkdownAction(textarea,button.dataset.mdAction);
 });
});
refreshKnowledgeMarkdownPreviews();

$("knowledgeForm").addEventListener("submit",async event=>{
 event.preventDefault();const button=$("knowledgeSave");button.disabled=true;
 if(knowledgeServerAutosaveTimer){clearTimeout(knowledgeServerAutosaveTimer);knowledgeServerAutosaveTimer=null;}
 knowledgeServerAutosaveQueued=false;
 if(knowledgeServerAutosaveInFlight)await knowledgeServerAutosavePending;
 const id=$("knowledgeArticleId").value;
 const payload={
  title:$("knowledgeTitle").value,slug:$("knowledgeSlug").value,
  summary:$("knowledgeSummary").value,category:$("knowledgeCategory").value,
  categoryIds:Array.from($("knowledgeCategoryIds").selectedOptions).map(option=>option.value),
  tags:$("knowledgeTags").value.split(",").map(tag=>tag.trim()).filter(Boolean),
  bodyMarkdown:$("knowledgeBody").value,status:$("knowledgeStatus").value,
  sortOrder:Number($("knowledgeSortOrder").value||0),
  metaTitle:$("knowledgeMetaTitle").value,metaDescription:$("knowledgeMetaDescription").value,
  metaKeywords:$("knowledgeMetaKeywords").value,schemaType:$("knowledgeSchemaType").value,
  robotsMeta:$("knowledgeRobotsMeta").value
 };
 if(id)payload.expectedVersion=Number($("knowledgeVersion").value||0);
 try{
  const saved=await api(id?"/v1/admin/knowledge/articles/"+encodeURIComponent(id):"/v1/admin/knowledge/articles",{method:id?"PUT":"POST",body:JSON.stringify(payload)});
  if(id&&saved.version) $("knowledgeVersion").value=String(saved.version);
  clearKnowledgeRecoveryCopy(id || "");
  if(knowledgeServerAutosaveTimer){clearTimeout(knowledgeServerAutosaveTimer);knowledgeServerAutosaveTimer=null;}
  api(knowledgeServerAutosaveUrl(id||"new"),{method:"DELETE",body:"{}"}).catch(()=>{});
  if(id)api(knowledgeServerAutosaveUrl("new"),{method:"DELETE",body:"{}"}).catch(()=>{});
  knowledgeServerRecoveryPending=null;

  if (!id) clearKnowledgeRecoveryCopy("new");
  knowledgeEditorIsDirty=false;
  if (knowledgeRecoveryTimer) { window.clearTimeout(knowledgeRecoveryTimer); knowledgeRecoveryTimer=null; }

  toast(id?"Knowledge article updated.":"Knowledge article created.");
  if(id){fillKnowledgeForm(saved);await refreshKnowledgeHistory(id);}else resetKnowledgeForm();
  await refreshKnowledge();
 }catch(error){toast(error.message);if(error.message.includes("newer version"))await refreshKnowledge();}
 finally{button.disabled=false;}
});
$("knowledgeReset").addEventListener("click",resetKnowledgeForm);
$("knowledgeHistory").addEventListener("click",()=>{
 const id=$("knowledgeArticleId").value;if(id)refreshKnowledgeHistory(id);
});
$("knowledgeFilter").addEventListener("click",()=>{knowledgeArticlePage=1;refreshKnowledge();});
$("knowledgeRefresh").addEventListener("click",refreshKnowledge);
$("knowledgeSearch").addEventListener("keydown",event=>{if(event.key==="Enter"){knowledgeArticlePage=1;refreshKnowledge();}});
document.querySelector(".knowledge-article-tabs")?.addEventListener("click",event=>{
 const button=event.target.closest("[data-knowledge-article-status]");
 if(!button)return;
 const status=button.dataset.knowledgeArticleStatus;
 if(!["all","published","draft","hidden","archived"].includes(status))return;
 knowledgeArticleStatus=status;
 knowledgeArticlePage=1;
 refreshKnowledge();
});
$("knowledgePageSize").addEventListener("change",()=>{knowledgeArticlePage=1;refreshKnowledge();});
$("knowledgeSortBy").addEventListener("change",()=>{knowledgeArticlePage=1;refreshKnowledge();});
$("knowledgeSortDirection").addEventListener("change",()=>{knowledgeArticlePage=1;refreshKnowledge();});
$("knowledgePreviousPage").addEventListener("click",()=>{if(knowledgeArticlePage>1){knowledgeArticlePage--;refreshKnowledge();}});
$("knowledgeNextPage").addEventListener("click",()=>{knowledgeArticlePage++;refreshKnowledge();});
async function loadKnowledgeArticleIntoForm(articleId){
 const item=await api("/v1/admin/knowledge/articles/"+encodeURIComponent(articleId));
 if(!item||!item.articleId)throw new Error("The full knowledge article could not be loaded.");
 fillKnowledgeForm(item);
 await loadKnowledgeServerRecovery(item);
 return item;
}
$("knowledgeRows").addEventListener("click",async event=>{
 const edit=event.target.closest("[data-knowledge-edit]");
 const archive=event.target.closest("[data-knowledge-archive]");
 const restore=event.target.closest("[data-knowledge-restore]");
 const history=event.target.closest("[data-knowledge-history]");
 const items=window.__HC_KNOWLEDGE_CACHE__||[];
 if(edit){
  try{const item=await loadKnowledgeArticleIntoForm(edit.dataset.knowledgeEdit);await refreshKnowledgeHistory(item.articleId);}
  catch(error){toast(error.message||"The article could not be opened.");}
  return;
 }
 if(history){
  const item=items.find(value=>value.articleId===history.dataset.knowledgeHistory);
  try{
   if(item&&item.status!=="archived")await loadKnowledgeArticleIntoForm(item.articleId);
   await refreshKnowledgeHistory(history.dataset.knowledgeHistory);
  }catch(error){toast(error.message||"The article history could not be loaded.");}
  return;
 }
 if(restore){
  if(!window.confirm("Restore this article from Trash? It will return to its previous published or draft status. Older archived articles are restored as drafts."))return;
  restore.disabled=true;
  try{
   await api("/v1/admin/knowledge/articles/"+encodeURIComponent(restore.dataset.knowledgeRestore)+"/restore",{method:"POST",body:"{}"});
   toast("Article restored.");
   await refreshKnowledge();
  }catch(error){toast(error.message);restore.disabled=false;}
  return;
 }
 if(archive){
  if(!window.confirm("Archive this article? The AI assistant will stop retrieving it, but its content and revision history will be preserved."))return;
  archive.disabled=true;
  try{
   await api("/v1/admin/knowledge/articles/"+encodeURIComponent(archive.dataset.knowledgeArchive),{method:"DELETE",body:"{}"});
   toast("Article archived.");await refreshKnowledge();
   if($("knowledgeArticleId").value===archive.dataset.knowledgeArchive)resetKnowledgeForm();
  }catch(error){toast(error.message);archive.disabled=false;}
 }
});
let adminTicketItems=[];
let adminTicketCursor=null;
let adminTicketLoading=false;
let adminTicketSearchTimer=0;
let adminTicketSelectedIds=new Set();
let adminTicketAssignmentTargets=[];
let adminTicketBulkRunning=false;
function updateAdminTicketBulkControls(){
 const selectedCount=adminTicketSelectedIds.size;
 const countLabel=$("adminTicketSelectedCount"),assignButton=$("adminTicketBulkAssign");
 const targetSelect=$("adminTicketAssignee"),selectLoaded=$("adminTicketSelectLoaded");
 if(countLabel)countLabel.textContent=selectedCount+" ticket"+(selectedCount===1?"":"s")+" selected";
 if(assignButton)assignButton.disabled=adminTicketBulkRunning||selectedCount===0||!targetSelect||!targetSelect.value;
 if(targetSelect)targetSelect.disabled=adminTicketBulkRunning||adminTicketAssignmentTargets.length===0;
 if(selectLoaded){
  const selectable=adminTicketItems.filter(ticket=>!["closed","archived","converted"].includes(ticket.status));
  const selected=selectable.filter(ticket=>adminTicketSelectedIds.has(ticket.ticketId)).length;
  selectLoaded.disabled=adminTicketBulkRunning||selectable.length===0;
  selectLoaded.checked=selectable.length>0&&selected===selectable.length;
  selectLoaded.indeterminate=selected>0&&selected<selectable.length;
 }
}
async function refreshAdminTicketAssignmentTargets(){
 const select=$("adminTicketAssignee");
 if(!select)return;
 const previous=select.value;
 select.disabled=true;
 select.innerHTML='<option value="">Loading eligible staff…</option>';
 try{
  const data=await api("/v1/agent/ticket-assignment-targets");
  adminTicketAssignmentTargets=Array.isArray(data.items)?data.items:[];
  select.innerHTML='<option value="">Choose a staff member</option>'+adminTicketAssignmentTargets.map(agent=>{
   const remaining=Number(agent.capacityRemaining||0);
   const availability=agent.effectiveAvailable?"Available":"Not currently available";
   return '<option value="'+esc(agent.principalId)+'">'+esc(agent.displayName)+' · '+remaining+' ticket slot'+(remaining===1?"":"s")+' · '+availability+'</option>';
  }).join("");
  if(previous&&adminTicketAssignmentTargets.some(agent=>agent.principalId===previous))select.value=previous;
  if(!adminTicketAssignmentTargets.length)select.innerHTML='<option value="">No staff with remaining ticket capacity</option>';
 }catch(error){
  adminTicketAssignmentTargets=[];
  select.innerHTML='<option value="">Staff list unavailable</option>';
  select.title=error.message||"Eligible staff could not be loaded.";
 }
 updateAdminTicketBulkControls();
}
async function assignSelectedAdminTickets(){
 const selectedIds=Array.from(adminTicketSelectedIds);
 const targetId=$("adminTicketAssignee")?.value||"";
 const target=adminTicketAssignmentTargets.find(agent=>agent.principalId===targetId);
 if(!selectedIds.length||!target||adminTicketBulkRunning)return;
 if(!window.confirm("Assign "+selectedIds.length+" selected ticket"+(selectedIds.length===1?"":"s")+" to "+target.displayName+"?"))return;
 adminTicketBulkRunning=true;
 updateAdminTicketBulkControls();
 $("adminTicketStatusMessage").textContent="Assigning "+selectedIds.length+" tickets to "+target.displayName+"…";
 const assigned=[];
 const failed=[];
 try{
  // Process sequentially so each server-side capacity check observes the previous assignment.
  for(const ticketId of selectedIds){
   try{
    await api("/v1/tickets/"+encodeURIComponent(ticketId)+"/assignment",{
     method:"POST",
     body:JSON.stringify({agentPrincipalId:targetId,assignmentType:"manual"})
    });
    assigned.push(ticketId);
   }catch(error){
    failed.push({ticketId,message:error.message||"Assignment failed."});
   }
  }
 }finally{
  adminTicketBulkRunning=false;
  adminTicketSelectedIds.clear();
  updateAdminTicketBulkControls();
 }
 await refreshAdminTicketManager();
 await refreshAdminTicketAssignmentTargets();
 const resultMessage=assigned.length+" assigned, "+failed.length+" failed.";
 $("adminTicketStatusMessage").textContent="Bulk assignment complete: "+resultMessage+(failed.length?" First issue: "+failed[0].message:"");
 toast("Bulk assignment complete: "+resultMessage);
}
async function refreshAdminTicketManager(append=false){
 const rows=$("adminTicketRows");
 if(!rows||adminTicketLoading)return;
 adminTicketLoading=true;
 const button=$("adminTicketRefresh");
 if(button)button.disabled=true;
 if(!append){adminTicketCursor=null;adminTicketItems=[];adminTicketSelectedIds.clear();rows.innerHTML='<tr><td colspan="8" class="empty">Loading tickets…</td></tr>';}
 $("adminTicketStatusMessage").textContent="Loading tickets…";
 try{
  const query=new URLSearchParams({limit:"50",queue:$("adminTicketQueue").value||"all"});
  const search=$("adminTicketSearch").value.trim(),status=$("adminTicketStatus").value,tag=$("adminTicketTag").value,sort=$("adminTicketSort").value||"activity_desc";
  if(search)query.set("q",search);
  query.set("sort",sort);
  if(status)query.set("status",status);
  if(tag)query.set("tag",tag);
  if(append&&adminTicketCursor){query.set("before",adminTicketCursor.before);query.set("beforeId",adminTicketCursor.beforeId);}
  const data=await api("/v1/tickets?"+query.toString());
  const items=Array.isArray(data.items)?data.items:[];
  adminTicketItems=append?adminTicketItems.concat(items):items;
  adminTicketCursor=data.nextCursor||null;
  $("adminTicketCount").textContent=(data.hasMore?adminTicketItems.length+"+":adminTicketItems.length)+" tickets";
  $("adminTicketPageInfo").textContent=adminTicketItems.length+" loaded";
  $("adminTicketMore").hidden=!adminTicketCursor;
  const sortLabels={activity_desc:"recent activity, newest first",activity_asc:"recent activity, oldest first",created_desc:"creation date, newest first",created_asc:"creation date, oldest first"};
  $("adminTicketStatusMessage").textContent=adminTicketItems.length?"Showing tickets sorted by "+(sortLabels[sort]||"recent activity")+".":"No tickets match these filters.";
  rows.innerHTML=adminTicketItems.length?adminTicketItems.map(ticket=>{
   const tags=(ticket.tags||[]).map(tag=>'<span class="ticket-tag-chip" style="--tag-color:'+esc(tag.color)+'">'+esc(tag.name)+'</span>').join(" ");
   const assignable=!["closed","archived","converted"].includes(ticket.status);
   return '<tr><td class="admin-ticket-select-col" data-label="Select"><input type="checkbox" data-admin-ticket-select="'+esc(ticket.ticketId)+'" aria-label="Select ticket '+esc(ticket.ticketNumber)+'"'+(assignable?"":" disabled title=\"Closed or converted tickets cannot be reassigned.\"")+(adminTicketSelectedIds.has(ticket.ticketId)?" checked":"")+'></td><td data-label="Ticket"><strong>'+esc(ticket.ticketNumber)+'</strong><small>'+esc(ticket.subject)+'</small></td><td data-label="Last activity">'+esc(date(ticket.lastActivityAt))+'<small>'+esc(ticket.latestMessage||"No public reply yet")+'</small></td><td data-label="Status"><span class="presence-pill">'+esc(String(ticket.status||"").replace(/_/g," "))+'</span></td><td data-label="Priority">'+esc(ticket.priority)+'</td><td data-label="Assigned agent">'+esc(ticket.assignedAgentName||"Unassigned")+'</td><td data-label="Tags">'+ (tags||"—")+'</td><td data-label="Action"><a class="replay admin-ticket-open" href="/agent.html?ticket='+encodeURIComponent(ticket.ticketId)+'&amp;source=admin-tickets" target="_blank" rel="noopener">Open ticket <i class="fa-solid fa-arrow-up-right-from-square" aria-hidden="true"></i></a></td></tr>'
  }).join(""):'<tr><td colspan="8" class="empty">No tickets match these filters.</td></tr>';
  updateAdminTicketBulkControls();
 }catch(error){
  $("adminTicketCount").textContent="Unavailable";
  $("adminTicketStatusMessage").textContent=error.message||"Tickets could not be loaded.";
  if(!append)rows.innerHTML='<tr><td colspan="8" class="empty">'+esc(error.message||"Tickets could not be loaded.")+'</td></tr>';
  updateAdminTicketBulkControls();
 }finally{
  adminTicketLoading=false;
  if(button)button.disabled=false;
 }
}
async function refreshAdminTicketManagerAndTags(){
 await refreshTicketTags();
 await refreshAdminTicketAssignmentTargets();
 const tagSelect=$("adminTicketTag");
 if(tagSelect){
  const selected=tagSelect.value;
  tagSelect.innerHTML='<option value="">All tags</option>'+ticketTagCache.filter(tag=>tag.status==="active").map(tag=>'<option value="'+esc(tag.slug)+'">'+esc(tag.name)+'</option>').join("");
  if(Array.from(tagSelect.options).some(option=>option.value===selected))tagSelect.value=selected;
 }
 await refreshAdminTicketManager();
}
let editingTicketTag=null;
let ticketTagCache=[];
function resetTicketTagForm(){
 editingTicketTag=null;$("ticketTagName").value="";$("ticketTagColor").value="#64748b";$("ticketTagSave").textContent="Create tag";
}
async function refreshTicketTags(){
 const rows=$("ticketTagRows");
 try{
  const data=await api("/v1/admin/ticket-tags?includeArchived=true");
  ticketTagCache=Array.isArray(data.items)?data.items:[];
  $("ticketTagCount").textContent=ticketTagCache.length+" tags";
  rows.innerHTML=ticketTagCache.length?ticketTagCache.map(tag=>'<tr><td><span class="ticket-tag-chip" style="--tag-color:'+esc(tag.color)+'">'+esc(tag.name)+'</span></td><td>'+esc(tag.slug)+'</td><td><span class="presence-pill '+(tag.status==="active"?"effective-on":"effective-off")+'">'+esc(tag.status)+'</span></td><td>'+esc(date(tag.updatedAt))+'</td><td>'+(tag.status==="active"?'<button type="button" class="replay" data-ticket-tag-edit="'+esc(tag.tagId)+'">Edit</button> <button type="button" class="replay" data-ticket-tag-archive="'+esc(tag.tagId)+'">Archive</button>':'Archived')+'</td></tr>').join(""):'<tr><td colspan="5" class="empty">No ticket tags configured.</td></tr>';
 }catch(error){$("ticketTagCount").textContent="Unavailable";rows.innerHTML='<tr><td colspan="5" class="empty">'+esc(error.message)+'</td></tr>';}
}
$("ticketTagForm").addEventListener("submit",async event=>{
 event.preventDefault();const button=$("ticketTagSave");button.disabled=true;
 const payload={name:$("ticketTagName").value.trim(),color:$("ticketTagColor").value};
 if(editingTicketTag)payload.expectedVersion=editingTicketTag.version;
 try{
  await api(editingTicketTag?"/v1/admin/ticket-tags/"+encodeURIComponent(editingTicketTag.tagId):"/v1/admin/ticket-tags",{method:editingTicketTag?"PUT":"POST",body:JSON.stringify(payload)});
  toast(editingTicketTag?"Ticket tag updated.":"Ticket tag created.");resetTicketTagForm();await refreshTicketTags();
 }catch(error){toast(error.message);}
 finally{button.disabled=false;}
});
$("ticketTagReset").addEventListener("click",resetTicketTagForm);
$("adminTicketRefresh")?.addEventListener("click",()=>refreshAdminTicketManager());
$("adminTicketMore")?.addEventListener("click",()=>refreshAdminTicketManager(true));
$("adminTicketQueue")?.addEventListener("change",()=>refreshAdminTicketManager());
$("adminTicketStatus")?.addEventListener("change",()=>refreshAdminTicketManager());
$("adminTicketTag")?.addEventListener("change",()=>refreshAdminTicketManager());
$("adminTicketSort")?.addEventListener("change",()=>refreshAdminTicketManager());
$("adminTicketSearch")?.addEventListener("input",()=>{
 clearTimeout(adminTicketSearchTimer);
 adminTicketSearchTimer=setTimeout(()=>refreshAdminTicketManager(),250);
});
$("adminTicketSearch")?.addEventListener("keydown",event=>{
 if(event.key==="Enter"){event.preventDefault();clearTimeout(adminTicketSearchTimer);refreshAdminTicketManager();}
});
$("ticketTagRows").addEventListener("click",async event=>{
 const edit=event.target.closest("[data-ticket-tag-edit]"),archive=event.target.closest("[data-ticket-tag-archive]");
 if(edit){
  const tag=ticketTagCache.find(item=>item.tagId===edit.dataset.ticketTagEdit);if(!tag)return;
  editingTicketTag=tag;$("ticketTagName").value=tag.name;$("ticketTagColor").value=tag.color;$("ticketTagSave").textContent="Update tag";$("ticketTagName").focus();return;
 }
 if(archive){
  const tag=ticketTagCache.find(item=>item.tagId===archive.dataset.ticketTagArchive);if(!tag||!window.confirm("Archive the tag '"+tag.name+"'? Existing ticket labels will be preserved."))return;
  try{await api("/v1/admin/ticket-tags/"+encodeURIComponent(tag.tagId),{method:"DELETE",body:"{}"});toast("Ticket tag archived.");if(editingTicketTag?.tagId===tag.tagId)resetTicketTagForm();await refreshTicketTags();}
  catch(error){toast(error.message);}
 }
});
$("contactInquiryRefresh")?.addEventListener("click",()=>refreshContactInquiries());
$("contactInquiryStatus")?.addEventListener("change",()=>refreshContactInquiries());
let contactInquirySearchTimer=0;
$("contactInquirySearch")?.addEventListener("input",()=>{
 clearTimeout(contactInquirySearchTimer);
 contactInquirySearchTimer=setTimeout(()=>refreshContactInquiries(),250);
});
$("contactInquirySearch")?.addEventListener("keydown",event=>{if(event.key==="Enter"){event.preventDefault();clearTimeout(contactInquirySearchTimer);refreshContactInquiries();}});
$("contactInquiryRows")?.addEventListener("click",async event=>{
 const button=event.target.closest("[data-contact-inquiry-save]");
 if(!button)return;
 const row=button.closest("[data-contact-inquiry-row]");
 const status=row?.querySelector("[data-contact-inquiry-status]")?.value;
 if(!row||!status)return;
 button.disabled=true;
 try{
  await api("/v1/admin/contact-inquiries/"+encodeURIComponent(button.dataset.contactInquirySave),{
   method:"PATCH",
   body:JSON.stringify({status,expectedVersion:Number(button.dataset.version||0)})
  });
  toast("Contact inquiry status updated.");
  await refreshContactInquiries();
 }catch(error){
  toast(error.message||"The inquiry status could not be updated.");
  button.disabled=false;
 }
});
buildAdminModuleViews();
if(!hasSession){$("auth").hidden=false;return;}
$("dashboard").hidden=false;
$("auth").hidden=true;
const signOutButton=document.querySelector("[data-sign-out]");
if(signOutButton){
  signOutButton.hidden=false;
  signOutButton.addEventListener("click",()=>signOut(signOutButton));
}
refresh(false);
refreshContactInquiries();
refreshTimer=setInterval(()=>{if(!document.hidden)refresh(true);},30000);
document.addEventListener("visibilitychange",()=>{if(!document.hidden)refresh(true);});
window.addEventListener("pagehide",()=>{if(refreshTimer)clearInterval(refreshTimer);},{once:true});
})();