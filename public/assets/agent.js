(() => {
"use strict";
const boot=window.__HC_AGENT_BOOTSTRAP__||window.__HC_BOOTSTRAP__||{};
const hasSession=Boolean(boot.principalId);
const recentRealtimeEvents=new Set();
let sessionExpired=false;
window.addEventListener("hc:session-expired",()=>{sessionExpired=true;const workspace=$("workspace"),auth=$("auth"),availability=$("availability");if(workspace)workspace.hidden=true;if(availability)availability.hidden=true;if(auth){auth.hidden=false;auth.querySelector("strong").textContent="Your support session has expired";auth.querySelector("p").textContent="Please sign in again to continue. No further ticket or live-chat updates will be loaded.";} });
const state={mode:"tickets",queue:"assigned",chatQueue:"waiting",items:[],chats:[],cursor:null,selected:null,selectedChat:null,ticket:null,conversationId:null,messages:[],search:"",busy:false,transferTargets:[],assignmentTargets:[],ticketTransferTargets:[],moduleFilter:null,listRequestId:0,detailRequestId:0,chatListRequestId:0,chatDetailRequestId:0,messageRequestId:0,messageBeforeSequence:null,hasOlderMessages:false,loadingOlderMessages:false};
const $=id=>document.getElementById(id);
const esc=v=>String(v==null?"":v).replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
const label=v=>String(v||"—").replace(/_/g," ").replace(/\b\w/g,c=>c.toUpperCase());
const date=v=>{if(!v)return "—";const d=new Date(v);return isNaN(d.getTime())?"—":d.toLocaleString(undefined,{month:"short",day:"numeric",hour:"numeric",minute:"2-digit"});};
let timer;
function toast(s){$("toast").textContent=s;$("toast").classList.add("show");clearTimeout(timer);timer=setTimeout(()=>$("toast").classList.remove("show"),2500);}
async function api(path,opts){if(sessionExpired)throw Error("Your support session has expired. Please sign in again.");opts=opts||{};const r=await fetch(path,Object.assign({},opts,{credentials:"same-origin",headers:Object.assign({"Content-Type":"application/json"},opts.headers||{})}));const b=await r.json().catch(()=>({}));if(r.status===401){window.dispatchEvent(new Event("hc:session-expired"));throw Error("Your support session has expired. Please sign in again.");}if(!r.ok)throw Error(b.message||b.error||("Request failed ("+r.status+")"));return b.data;}
let notificationItems=[],notificationCursor=null,notificationLoading=false,notificationRefreshPending=false;
async function loadNotifications(append=false){
 if(!hasSession||sessionExpired)return;
 if(notificationLoading){if(!append)notificationRefreshPending=true;return;}
 notificationLoading=true;
 try{
 const query=new URLSearchParams({limit:"30"});if(append&&notificationCursor)query.set("cursor",notificationCursor);
 const data=await api("/v1/notifications?"+query.toString());
 notificationItems=append?notificationItems.concat(data.items||[]):(data.items||[]);notificationCursor=data.nextCursor||null;
 const badge=document.querySelector("[data-notification-count]");
 if(badge)badge.textContent=data.unreadCount?("("+data.unreadCount+")"):"";
 const list=document.querySelector("[data-notification-list]");
 if(!list)return;
 list.innerHTML=(notificationItems.length?notificationItems.map(item=>'<button type="button" class="staff-notification-item '+(item.isRead?"":"unread")+'" data-notification-event="'+esc(item.eventId)+'" data-notification-url="'+esc(item.url)+'"><strong>'+esc(item.title)+'</strong><p>'+esc(item.body)+(item.ticketNumber?" · #"+esc(item.ticketNumber):"")+'</p><time>'+esc(date(item.createdAt))+'</time></button>').join(""):'<p class="staff-notification-empty">You are all caught up.</p>')+(notificationCursor?'<button type="button" class="staff-notification-load-more" data-load-older-notifications>Load older notifications</button>':'');
 }finally{notificationLoading=false;if(notificationRefreshPending){notificationRefreshPending=false;queueMicrotask(()=>loadNotifications(false).catch(()=>{}));}}
}
const notificationReadChannel=typeof BroadcastChannel==="function"?new BroadcastChannel("hc-notification-read-state-v1"):null;
const notificationPrincipal=String(boot.principalId||"");
function announceNotificationRead(){const signal={principalId:notificationPrincipal,at:Date.now(),nonce:Math.random().toString(36).slice(2)};notificationReadChannel?.postMessage(signal);try{localStorage.setItem("hc_notification_read_signal_v1",JSON.stringify(signal));}catch{}}
function syncNotificationRead(signal){if(!signal||signal.principalId!==notificationPrincipal)return;loadNotifications().catch(()=>{});
loadCannedResponses().catch(()=>{});}
notificationReadChannel?.addEventListener("message",event=>syncNotificationRead(event.data));
window.addEventListener("storage",event=>{if(event.key==="hc_notification_read_signal_v1"&&event.newValue){try{syncNotificationRead(JSON.parse(event.newValue));}catch{}}});
window.addEventListener("focus",()=>loadNotifications().catch(()=>{}));
document.addEventListener("visibilitychange",()=>{if(!document.hidden)loadNotifications().catch(()=>{});});
window.setInterval(()=>{if(!document.hidden)loadNotifications().catch(()=>{});},60000);
async function markAllNotificationsRead(){
 try{await api("/v1/notifications",{method:"POST",body:"{}"});announceNotificationRead();await loadNotifications();}
 catch(error){toast(error.message);}
}
const notificationToggle=document.querySelector("[data-open-notifications]");
const notificationPanel=document.querySelector("[data-notification-panel]");
notificationToggle?.addEventListener("click",()=>{
 const opening=notificationPanel.hidden;
 notificationPanel.hidden=!opening;
 notificationToggle.setAttribute("aria-expanded",String(opening));
 if(opening)loadNotifications().catch(error=>toast("Could not load notifications: "+error.message));
});
document.querySelector("[data-mark-all-notifications]")?.addEventListener("click",markAllNotificationsRead);
document.querySelector("[data-notification-list]")?.addEventListener("click",async event=>{
 if(event.target.closest("[data-load-older-notifications]")){loadNotifications(true).catch(error=>toast(error.message));return;}
 const item=event.target.closest("[data-notification-event]");
 if(!item)return;
 const eventId=item.dataset.notificationEvent,url=item.dataset.notificationUrl||"/agent.html";
 try{await api("/v1/notifications/"+encodeURIComponent(eventId)+"/read",{method:"POST",body:"{}"});announceNotificationRead();}catch(error){toast(error.message);return;}
 location.href=url;
});

function renderWorkspaceOverview(){
  if(!$("metricTickets"))return;
  const queueNames={assigned:"Assigned to me",unassigned:"Unassigned",closed_by_me:"Closed by me",archived:"Archived"};
  $("metricTicketsLabel").textContent=queueNames[state.queue]||"Current ticket queue";
  $("metricTickets").textContent=String(state.items.length)+(state.cursor?"+":"");
  $("metricTicketsHint").textContent=state.search?"Matching tickets in the current search":"Visible tickets"+(state.cursor?" · more available":"");
  $("metricChatsLabel").textContent=state.chatQueue==="waiting"?"Waiting live chats":"Active live chats";
  $("metricChats").textContent=String(state.chats.length);
  $("metricChatsHint").textContent=state.chatQueue==="waiting"?"Customers waiting in the loaded queue":"Chats assigned to you in the loaded queue";
  $("metricMessages").textContent=state.selected||state.selectedChat?String(state.messages.length):"—";
  $("metricMessagesHint").textContent=state.selectedChat?"Messages in selected live chat":state.selected?"Messages in selected ticket":"Select a ticket or live chat";
  const enabled=$("availabilityEnabled")?.checked===true;
  const effective=$("availabilityDot")?.classList.contains("on")===true;
  $("metricAvailability").textContent=effective?"Available":enabled?"Restricted / off schedule":"Unavailable";
  $("metricAvailabilityHint").textContent=effective?"Eligible for new live-chat routing":enabled?"Schedule or routing policy prevents assignment":"Turn on availability to accept new chats";
  const activeTickets=state.items.filter(ticket=>!["closed","archived","converted"].includes(ticket.status));
  const breached=activeTickets.filter(ticket=>ticketSlaSummary(ticket).state==="breached").length;
  const paused=activeTickets.filter(ticket=>ticketSlaSummary(ticket).state==="paused").length;
  $("metricSlaBreached").textContent=String(breached)+(state.cursor?"+":"");
  $("metricSlaBreachedHint").textContent="Breached in the loaded active queue";
  $("metricSlaPaused").textContent=String(paused)+(state.cursor?"+":"");
  $("metricSlaPausedHint").textContent="Paused in the loaded active queue";
}
function draw(){ const visibleItems=state.moduleFilter?state.items.filter(t=>ticketSlaSummary(t).state===state.moduleFilter):state.items; $("count").textContent=visibleItems.length+(state.cursor?"+":"")+" tickets";$("tickets").innerHTML=visibleItems.length?visibleItems.map(t=>'<button class="ticket '+(state.selected===t.ticketId?"selected":"")+'" data-id="'+esc(t.ticketId)+'"><div class="ticket-top"><span>#'+esc(t.ticketNumber)+'</span><span>'+esc(label(t.status))+(t.retentionHoldAt?' · RETENTION HOLD':'')+'</span></div><strong>'+esc(t.subject)+'</strong>'+(t.retentionHoldAt?'<small class="retention-list-note" title="'+esc(t.retentionHoldReason||"Preservation hold")+'">Preservation hold · '+esc(t.retentionHoldReason||"Reason not recorded")+'</small>':'')+'<p>'+esc(t.latestMessage||"No public reply yet")+'</p><small class="ticket-sla ticket-sla-'+esc(ticketSlaSummary(t).state)+'">'+esc(ticketSlaSummary(t).label)+'</small><time>'+esc(date(t.lastActivityAt))+' · '+esc(t.priority)+'</time></button>').join(""):'<p class="empty">No tickets match this module in the loaded queue.</p>';$("more").hidden=!state.cursor;renderWorkspaceOverview();}
async function load(append){
  const requestId=++state.listRequestId;
  const queue=state.queue,search=state.search,cursor=append?state.cursor:null;
  const q=new URLSearchParams({limit:"50",queue});
  if(search)q.set("q",search);
  if(cursor){q.set("before",cursor.before);q.set("beforeId",cursor.beforeId);}
  const p=await api("/v1/tickets?"+q.toString());
  if(requestId!==state.listRequestId||queue!==state.queue||search!==state.search)return;
  state.items=append?state.items.concat(p.items||[]):p.items||[];
  state.cursor=p.nextCursor||null;draw();
}

function drawChats(){
  $("count").textContent=state.chats.length+" "+(state.chatQueue==="waiting"?"waiting":"active")+" live chats";
  $("tickets").innerHTML=state.chats.length?state.chats.map(c=>'<article class="chat-card"><button class="chat-open" data-chat-open="'+esc(c.liveChatId)+'"><div class="ticket-top"><span>LIVE CHAT</span><span>'+esc(label(c.status))+'</span></div><strong>'+esc(c.customerName||"Customer")+'</strong><p>'+esc("Requested "+date(c.requestedAt))+'</p></button>'+(state.chatQueue==="waiting"?'<button class="chat-accept" data-chat-accept="'+esc(c.liveChatId)+'">Accept chat</button>':'')+'</article>').join(""):'<p class="empty">No '+(state.chatQueue==="waiting"?"customers are waiting.":"active chats assigned to you.")+'</p>';
  $("more").hidden=true;renderWorkspaceOverview();
}
async function loadChats(){
  const requestId=++state.chatListRequestId;
  const queue=state.chatQueue;
  const p=await api("/v1/agent/live-chats?queue="+queue);
  if(requestId!==state.chatListRequestId||queue!==state.chatQueue)return;
  state.chats=p.items||[];
  if(queue==="waiting"){ $("waitingBadge").textContent=state.chats.length?String(state.chats.length):"";const navBadge=$("agentNavChatCount");if(navBadge)navBadge.textContent=state.chats.length?String(state.chats.length):"";}
  // Realtime may refresh chat data while the ticket workspace is visible.
  // Never let a background chat refresh replace the active ticket list.
  if(state.mode==="chats")drawChats();else renderWorkspaceOverview();
}
async function openChat(id){
  const requestId=++state.chatDetailRequestId;
  $("ticketTagsPanel").hidden=true;
  $("claimTicket").hidden=true;$("assignTicket").hidden=true;$("transferTicket").hidden=true;$("closeTicket").hidden=true;$("archiveTicket").hidden=true;$("retentionHold").hidden=true;
  const c=state.chats.find(x=>x.liveChatId===id);
  if(!c)return;
  if(c.status==="waiting"){toast("Accept this chat before opening the conversation.");return;}
  state.selectedChat=id;state.selected=id;state.ticket=null;state.conversationId=c.conversationId;state.messageRequestId++;
  $("empty").hidden=true;$("detail").hidden=false;$("composer").hidden=false;
  $("detailType").textContent="LIVE CUSTOMER CHAT";$("endChat").hidden=c.status!=="accepted";$("transferChat").hidden=c.status!=="accepted";
  $("customerInfoPanel").hidden=true;
  $("factsHeading").textContent="Live chat details";
  $("subject").textContent="Live chat · "+(c.customerName||"Customer");
  $("meta").textContent="Requested "+date(c.requestedAt)+" · Accepted "+date(c.acceptedAt);
  $("status").textContent=label(c.status);
  $("number").textContent="Live chat";
  $("priority").textContent="—";
  $("priority").hidden=false;$("prioritySelect").hidden=true;
  $("assignee").textContent=c.assignedAgentPrincipalId===boot.principalId?"You":(c.assignedAgentPrincipalId||"—");
  $("firstDue").textContent="—";$("resolveDue").textContent="—";
  $("concern").hidden=true;
  const [p, transferPage, handoff]=await Promise.all([
    api("/v1/conversations/"+encodeURIComponent(c.conversationId)+"/messages?before=9007199254740991&limit=100"),
    api("/v1/live-chats/"+encodeURIComponent(id)+"/transfers"),
    api("/v1/agent/live-chats/"+encodeURIComponent(id)+"/handoff")
  ]);
  if(requestId!==state.chatDetailRequestId||state.selectedChat!==id||state.mode!=="chats")return;
  state.messages=p.messages||[];state.messageBeforeSequence=p.nextBeforeSequence??(state.messages.length?state.messages[0].conversationSequence:null);state.hasOlderMessages=!!p.hasMore;drawMessages(true);drawTransferHistory(transferPage.items||[]);
  const handoffEl=$("aiHandoffHistory");
  if(handoffEl){
    const history=handoff.messages||[];
    handoffEl.hidden=!history.length;
    handoffEl.innerHTML=history.length?'<strong>Original AI conversation · read-only</strong><p>'+esc(handoff.firstCustomerConcern||"Original concern unavailable")+'</p>'+history.map(m=>'<article><span>'+esc(m.senderType==="customer"?"Customer":m.senderType==="assistant"?"AI assistant":"Support")+'</span><small>'+esc(m.content)+'</small><time>'+esc(date(m.createdAt))+'</time></article>').join(""):"";
  }
  $("composer").hidden=c.status!=="accepted";
  $("internal").checked=false;$("mode").textContent="Public reply";
}
async function openTicketTransferDialog(){
  if(!state.selected||!state.ticket)return;
  const elevated=(boot.roles||[]).some(r=>r==="supervisor"||r==="admin");
  const dialog=$("ticketTransferDialog"),select=$("ticketTransferAgent"),confirm=$("confirmTicketTransfer");
  dialog.hidden=false;select.disabled=true;confirm.disabled=true;
  select.innerHTML='<option value="">Loading available agents…</option>';
  $("ticketTransferWorkload").textContent="Only currently available support agents can receive a transferred ticket.";
  try{
    const page=await api("/v1/agent/ticket-transfer-targets");
    state.ticketTransferTargets=(page.items||[]).filter(agent=>Number(agent.openTickets)<Number(agent.maxActiveTickets));
    const options=state.ticketTransferTargets.map(agent=>'<option value="'+esc(agent.principalId)+'">'+esc(agent.displayName)+' · tickets '+esc(agent.openTickets)+'/'+esc(agent.maxActiveTickets)+' + '+esc(agent.activeLiveChats)+' live chats</option>').join("");
    select.innerHTML=(elevated?'<option value="">Select an action…</option><option value="__unassign__">Return to unassigned queue</option>':'<option value="">Select an available agent…</option>')+options;
    select.disabled=false;
    updateTicketTransferWorkload();
  }catch(error){
    select.innerHTML='<option value="">Could not load agents</option>';
    $("ticketTransferWorkload").textContent=error.message;
  }
}
function updateTicketTransferWorkload(){
  const value=$("ticketTransferAgent").value;
  const agent=state.ticketTransferTargets.find(item=>item.principalId===value);
  const elevated=(boot.roles||[]).some(r=>r==="supervisor"||r==="admin");
  $("ticketTransferWorkload").textContent=value==="__unassign__"&&elevated
    ?"The ticket will return to the unassigned queue for another available agent."
    :agent?agent.displayName+" · Available now · tickets "+agent.openTickets+"/"+agent.maxActiveTickets+" · "+agent.activeLiveChats+" live chats · workload "+agent.workload
    :"Select an available agent to receive this ticket.";
  $("confirmTicketTransfer").disabled=!(agent||(value==="__unassign__"&&elevated));
}
function closeTicketTransferDialog(){
  $("ticketTransferDialog").hidden=true;
  $("ticketTransferAgent").value="";
  $("confirmTicketTransfer").disabled=true;
}
async function confirmTicketTransfer(){
  if(!state.selected||!state.ticket)return;
  const selectedTicket=state.selected;
  const value=$("ticketTransferAgent").value;
  const elevated=(boot.roles||[]).some(r=>r==="supervisor"||r==="admin");
  if(!value||(!state.ticketTransferTargets.some(item=>item.principalId===value)&&!(value==="__unassign__"&&elevated)))return;
  const target=value==="__unassign__"?null:value;
  const button=$("confirmTicketTransfer");button.disabled=true;button.textContent="Transferring…";
  try{
    await api("/v1/tickets/"+encodeURIComponent(selectedTicket)+"/transfer",{method:"POST",body:JSON.stringify({agentPrincipalId:target})});
    closeTicketTransferDialog();
    toast(target?"Ticket transferred successfully":"Ticket returned to the unassigned queue");
    await load(false);
    if(elevated){await open(selectedTicket);}
    else{
      state.selected=null;state.ticket=null;state.conversationId=null;state.messageRequestId++;
      $("detail").hidden=true;$("empty").hidden=false;
      $("empty").querySelector("h2").textContent="Ticket transferred";
      $("empty").querySelector("p").textContent="The ticket has been handed over. It is no longer assigned to your queue.";
    }
  }catch(error){
    toast(error.message);
    await openTicketTransferDialog();
  }finally{
    button.textContent="Confirm transfer";
    updateTicketTransferWorkload();
  }
}
async function openTransferDialog(){
  if(!state.selectedChat)return;
  const dialog=$("transferDialog"),select=$("transferAgent"),confirm=$("confirmTransfer");
  dialog.hidden=false;select.disabled=true;confirm.disabled=true;
  select.innerHTML='<option value="">Loading eligible agents…</option>';
  $("transferCapacity").textContent="Only available agents with fewer than three active chats are listed.";
  try{
    const page=await api("/v1/agent/live-chat-transfer-targets");
    state.transferTargets=page.items||[];
    if(!state.transferTargets.length){
      select.innerHTML='<option value="">No eligible agents available</option>';
      $("transferCapacity").textContent="There are currently no available agents with spare live-chat capacity.";
      return;
    }
    select.innerHTML='<option value="">Select an agent…</option>'+state.transferTargets.map(agent=>'<option value="'+esc(agent.principalId)+'">'+esc(agent.displayName)+' · '+esc(agent.activeLiveChats)+' / 3 active chats · '+esc(agent.capacityRemaining)+' slots</option>').join("");
    select.disabled=false;
  }catch(error){
    select.innerHTML='<option value="">Could not load agents</option>';
    $("transferCapacity").textContent=error.message;
  }
}
function closeTransferDialog(){
  $("transferDialog").hidden=true;
  $("transferAgent").value="";
  $("confirmTransfer").disabled=true;
}
async function confirmChatTransfer(){
  if(!state.selectedChat)return;
  const target=$("transferAgent").value;
  if(!target)return;
  const confirm=$("confirmTransfer");
  confirm.disabled=true;confirm.textContent="Transferring…";
  try{
    await api("/v1/live-chats/"+encodeURIComponent(state.selectedChat)+"/transfer",{method:"POST",body:JSON.stringify({agentPrincipalId:target})});
    closeTransferDialog();
    state.selectedChat=null;state.conversationId=null;state.messageRequestId++;state.messages=[];
    $("detail").hidden=true;$("empty").hidden=false;
    $("empty").querySelector("h2").textContent="Chat transferred";
    $("empty").querySelector("p").textContent="The conversation has been handed over to the selected agent.";
    await loadChats();
    toast("Live chat transferred successfully");
  }catch(error){
    toast(error.message);
    await openTransferDialog();
  }finally{
    confirm.textContent="Confirm transfer";
    confirm.disabled=!$("transferAgent").value;
  }
}
async function claimSelectedTicket(){
  if(!state.selected||!state.ticket||state.ticket.assignedAgentPrincipalId)return;
  const ticketId=state.selected,button=$("claimTicket");
  button.disabled=true;button.textContent="Claiming…";
  try{
    await api("/v1/tickets/"+encodeURIComponent(ticketId)+"/claim",{method:"POST",body:"{}"});
    toast("Ticket claimed successfully.");
    await load(false);
    await open(ticketId);
  }catch(error){toast(error.message);}
  finally{button.disabled=false;button.textContent="Claim ticket";}
}
$("claimTicket").addEventListener("click",claimSelectedTicket);
$("assignTicket").addEventListener("click",openAssignmentDialog);
$("transferTicket").addEventListener("click",openTicketTransferDialog);
$("closeTicketTransfer").addEventListener("click",closeTicketTransferDialog);
$("cancelTicketTransfer").addEventListener("click",closeTicketTransferDialog);
$("ticketTransferDialog").addEventListener("click",event=>{if(event.target===$("ticketTransferDialog"))closeTicketTransferDialog();});
$("ticketTransferAgent").addEventListener("change",updateTicketTransferWorkload);
$("confirmTicketTransfer").addEventListener("click",confirmTicketTransfer);
$("closeAssignment").addEventListener("click",closeAssignmentDialog);
$("cancelAssignment").addEventListener("click",closeAssignmentDialog);
$("assignmentDialog").addEventListener("click",e=>{if(e.target===$("assignmentDialog"))closeAssignmentDialog();});
$("assignmentAgent").addEventListener("change",updateAssignmentWorkload);
$("confirmAssignment").addEventListener("click",confirmTicketAssignment);
$("transferChat").addEventListener("click",openTransferDialog);
$("closeTransfer").addEventListener("click",closeTransferDialog);
$("cancelTransfer").addEventListener("click",closeTransferDialog);
$("transferDialog").addEventListener("click",event=>{if(event.target===$("transferDialog"))closeTransferDialog();});
$("transferAgent").addEventListener("change",()=>{
  const agent=state.transferTargets.find(item=>item.principalId===$("transferAgent").value);
  $("confirmTransfer").disabled=!agent;
  $("transferCapacity").textContent=agent?agent.activeLiveChats+" of 3 active chats · "+agent.capacityRemaining+" available slot(s).":"Only available agents with fewer than three active chats are listed.";
});
$("confirmTransfer").addEventListener("click",confirmChatTransfer);

async function acceptChat(id){
  try{
    await api("/v1/live-chats/"+encodeURIComponent(id)+"/accept",{method:"POST",body:"{}"});
    await loadChats();
    const item=state.chats.find(c=>c.liveChatId===id);
    if(item)await openChat(id);
    toast("Live chat accepted");
  }catch(e){toast(e.message);await loadChats().catch(()=>{});}
}

function drawMessages(forceBottom=false,preserveTop=false){
  const el=$("messages");
  const oldHeight=el.scrollHeight,oldTop=el.scrollTop;
  const wasNearBottom=el.scrollHeight-el.clientHeight-el.scrollTop<80;
  el.innerHTML=state.messages.map(m=>'<article class="message '+(m.senderPrincipalId===boot.principalId?"mine":"")+' '+(m.visibility==="internal"?"internal":"")+'"><small>'+esc(m.visibility==="internal"?"Internal note":m.senderPrincipalId===boot.principalId?"You":m.senderType==="customer"?"Customer":"Support team")+'</small><div>'+esc(m.content)+'</div>'+window.HCAttachments.render(m.attachments)+'<time>'+esc(date(m.createdAt))+'</time></article>').join("")||'<p class="empty">No messages yet.</p>';
  if(preserveTop)el.scrollTop=oldTop+(el.scrollHeight-oldHeight);
  else if(forceBottom||wasNearBottom)el.scrollTop=el.scrollHeight;
  const older=$("loadOlderMessages");
  if(older){older.hidden=!state.hasOlderMessages;older.disabled=state.loadingOlderMessages;older.textContent=state.loadingOlderMessages?"Loading earlier messages…":"Load earlier messages";}
  renderWorkspaceOverview();
}
async function loadLatestConversationMessages(conversationId){
  const page=await api("/v1/conversations/"+encodeURIComponent(conversationId)+"/messages?before=9007199254740991&limit=100");
  state.messages=page.messages||[];
  state.messageBeforeSequence=page.nextBeforeSequence??(state.messages.length?state.messages[0].conversationSequence:null);
  state.hasOlderMessages=!!page.hasMore;
  drawMessages(true);
}
async function loadOlderConversationMessages(){
  if(!state.conversationId||!state.hasOlderMessages||state.loadingOlderMessages||!state.messageBeforeSequence)return;
  const conversationId=state.conversationId,selected=state.selected,selectedChat=state.selectedChat,mode=state.mode;
  state.loadingOlderMessages=true;drawMessages();
  try{
    const page=await api("/v1/conversations/"+encodeURIComponent(conversationId)+"/messages?before="+encodeURIComponent(state.messageBeforeSequence)+"&limit=100");
    if(state.conversationId!==conversationId||state.selected!==selected||state.selectedChat!==selectedChat||state.mode!==mode)return;
    const existing=new Set(state.messages.map(m=>m.conversationSequence));
    state.messages=(page.messages||[]).filter(m=>!existing.has(m.conversationSequence)).concat(state.messages);
    state.messageBeforeSequence=page.nextBeforeSequence??(state.messages.length?state.messages[0].conversationSequence:null);
    state.hasOlderMessages=!!page.hasMore;
    state.loadingOlderMessages=false;drawMessages(false,true);
  }catch(error){state.loadingOlderMessages=false;drawMessages();toast("Could not load earlier messages: "+error.message);}
}
async function refreshSelectedMessages(){
  const conversationId=state.conversationId;
  if(!conversationId)return;
  const requestId=++state.messageRequestId;
  const selected=state.selected;
  const selectedChat=state.selectedChat;
  const mode=state.mode;
  try{
    const lastSequence=state.messages.length?state.messages[state.messages.length-1].conversationSequence:0;
    const page=await api("/v1/conversations/"+encodeURIComponent(conversationId)+"/messages?after="+encodeURIComponent(lastSequence)+"&limit=100");
    if(requestId!==state.messageRequestId||state.conversationId!==conversationId||
       state.selected!==selected||state.selectedChat!==selectedChat||state.mode!==mode)return;
    if((page.messages||[]).length){
      const existing=new Set(state.messages.map(m=>m.conversationSequence));
      state.messages=state.messages.concat(page.messages.filter(m=>!existing.has(m.conversationSequence)));
      drawMessages();
    }
  }catch{}
}

function drawTicketAssignmentHistory(items){
  const el=$("ticketAssignmentHistory");if(!el)return;
  el.hidden=!items.length;
  el.innerHTML=items.length?'<strong>Ticket assignment history</strong>'+items.map(item=>
    '<article><span>'+esc(item.agentName||"Support agent")+'</span><small>'+esc(item.assignmentType||"assignment")+' · assigned by '+esc(item.assignedByName||"System")+' · '+esc(date(item.assignedAt))+(item.endedAt?" · ended "+esc(date(item.endedAt)):" · current")+'</small></article>'
  ).join(""):"";
}
async function loadTicketAssignmentHistory(ticketId){
  const el=$("ticketAssignmentHistory");if(!el)return;
  const elevated=(boot.roles||[]).some(r=>r==="supervisor"||r==="admin");
  if(!elevated){el.hidden=true;return;}
  try{const page=await api("/v1/tickets/"+encodeURIComponent(ticketId)+"/assignments");drawTicketAssignmentHistory(page.items||[]);}
  catch{el.hidden=true;}
}
async function openAssignmentDialog(){
  if(!state.selected||!state.ticket)return;
  const dialog=$("assignmentDialog"),select=$("assignmentAgent"),confirm=$("confirmAssignment");
  dialog.hidden=false;select.disabled=true;confirm.disabled=true;select.innerHTML='<option value="">Loading agents…</option>';
  try{
    const page=await api("/v1/agent/ticket-assignment-targets");state.assignmentTargets=page.items||[];
    select.innerHTML='<option value="">Select an agent…</option>'+state.assignmentTargets.map(a=>
      '<option value="'+esc(a.principalId)+'">'+esc(a.displayName)+' · '+(a.effectiveAvailable?"Available":"Unavailable")+' · tickets '+esc(a.openTickets)+'/'+esc(a.maxActiveTickets)+' · '+esc(a.activeLiveChats)+' chats</option>'
    ).join("");
    select.disabled=false;
    const current=state.ticket.assignedAgentPrincipalId;
    if(current&&state.assignmentTargets.some(a=>a.principalId===current))select.value=current;
    updateAssignmentWorkload();
  }catch(e){select.innerHTML='<option value="">Could not load agents</option>';$("assignmentWorkload").textContent=e.message;}
}
function updateAssignmentWorkload(){
  const a=(state.assignmentTargets||[]).find(x=>x.principalId===$("assignmentAgent").value);
  $("assignmentWorkload").textContent=a?(a.displayName+" · "+(a.effectiveAvailable?"Available now":"Not currently available")+" · tickets "+a.openTickets+"/"+a.maxActiveTickets+" · "+a.capacityRemaining+" ticket slots remaining · "+a.activeLiveChats+" active live chats · workload "+a.workload):"Ticket capacity is enforced separately from live-chat concurrency.";
  $("confirmAssignment").disabled=!a||a.principalId===state.ticket?.assignedAgentPrincipalId;
}
function closeAssignmentDialog(){$("assignmentDialog").hidden=true;}
async function confirmTicketAssignment(){
  const target=$("assignmentAgent").value;if(!target||!state.selected||!state.ticket)return;
  const button=$("confirmAssignment");button.disabled=true;button.textContent="Assigning…";
  try{
    await api("/v1/tickets/"+encodeURIComponent(state.selected)+"/assignment",{method:"POST",body:JSON.stringify({agentPrincipalId:target,assignmentType:"manual"})});
    closeAssignmentDialog();toast("Ticket assigned successfully");
    await open(state.selected);await load(false);
  }catch(e){toast(e.message);}
  finally{button.textContent="Assign ticket";updateAssignmentWorkload();}
}
function drawTransferHistory(items){
  const el=$("transferHistory");
  if(!el)return;
  el.hidden=!items.length;
  el.innerHTML=items.length?'<strong>Internal transfer history</strong>'+items.map(item=>
    '<article><span>'+esc(item.previousAgentName||"Previous agent")+' → '+esc(item.assignedAgentName||"Receiving agent")+'</span><small>Transferred by '+esc(item.actorName||"Support staff")+' · '+esc(date(item.createdAt))+'</small></article>'
  ).join(""):"";
}
function openRetentionDialog(){
  if(!state.ticket)return;
  const held=!!state.ticket.retentionHoldAt;
  $("retentionTitle").textContent=held?"Release retention hold":"Place retention hold";
  $("retentionDescription").textContent=held
    ?"Releasing the hold removes this preservation restriction. The action remains in the audit trail."
    :"Preserve this ticket from future deletion or purge workflows. A reason is required.";
  $("retentionReason").value="";
  $("retentionReason").hidden=held;
  $("confirmRetention").textContent=held?"Release hold":"Place hold";
  $("retentionDialog").hidden=false;
}
function closeRetentionDialog(){$("retentionDialog").hidden=true;}
async function confirmRetentionHold(){
  if(!state.selected||!state.ticket)return;
  const onHold=!state.ticket.retentionHoldAt;
  const reason=$("retentionReason").value.trim();
  if(onHold&&reason.length<8){toast("Please provide a reason of at least 8 characters.");return;}
  const button=$("confirmRetention");button.disabled=true;
  try{
    const result=await api("/v1/tickets/"+encodeURIComponent(state.selected)+"/retention-hold",{
      method:"POST",body:JSON.stringify({onHold,reason:onHold?reason:undefined})
    });
    state.ticket.retentionHoldAt=result.holdAt;
    state.ticket.retentionHoldReason=result.reason;
    closeRetentionDialog();
    toast(onHold?"Retention hold placed":"Retention hold released");
    await open(state.selected);
  }catch(error){toast(error.message);}
  finally{button.disabled=false;}
}
$("retentionHold").addEventListener("click",openRetentionDialog);
$("closeRetention").addEventListener("click",closeRetentionDialog);
$("cancelRetention").addEventListener("click",closeRetentionDialog);
$("confirmRetention").addEventListener("click",confirmRetentionHold);

async function loadTicketTags(ticketId,ticket){
  const panel=$("ticketTagSelect"),chips=$("ticketTagChips"),save=$("saveTicketTags");
  if(!panel||!chips||!save)return;
  const canView=(boot.roles||[]).some(r=>r==="supervisor"||r==="admin")||ticket.assignedAgentPrincipalId===boot.principalId;
  if(!canView){$("ticketTagsPanel").hidden=true;return;}
  const editable=!["closed","archived","converted"].includes(ticket.status)&&((boot.roles||[]).some(r=>r==="supervisor"||r==="admin")||ticket.assignedAgentPrincipalId===boot.principalId);
  save.hidden=!editable;panel.disabled=!editable;
  const [available,current]=await Promise.all([
    api("/v1/admin/ticket-tags"),
    api("/v1/tickets/"+encodeURIComponent(ticketId)+"/tags")
  ]);
  if(state.selected!==ticketId||state.ticket?.ticketId!==ticketId)return;
  const selected=new Set((current.items||[]).map(tag=>tag.tagId));
  const all=available.items||[];
  panel.innerHTML=all.map(tag=>'<option value="'+esc(tag.tagId)+'" '+(selected.has(tag.tagId)?"selected":"")+'>'+esc(tag.name)+'</option>').join("");
  chips.innerHTML=(current.items||[]).length?(current.items||[]).map(tag=>'<span class="ticket-tag-chip" style="--tag-color:'+esc(tag.color)+'">'+esc(tag.name)+(tag.status==="archived"?' · archived':'')+'</span>').join(""):'<span class="ticket-tags-empty">No tags assigned</span>';
  save.disabled=!editable;
}
async function saveCurrentTicketTags(){
  if(!state.selected||!state.ticket)return;
  const select=$("ticketTagSelect"),button=$("saveTicketTags");
  const tagIds=Array.from(select.selectedOptions).map(option=>option.value);
  if(tagIds.length>10){toast("Choose no more than 10 tags.");return;}
  button.disabled=true;
  try{
    await api("/v1/tickets/"+encodeURIComponent(state.selected)+"/tags",{method:"PUT",body:JSON.stringify({tagIds})});
    toast("Ticket tags saved");
    await loadTicketTags(state.selected,state.ticket);
    await load(false);
  }catch(error){toast(error.message);}
  finally{button.disabled=false;}
}
$("saveTicketTags")?.addEventListener("click",saveCurrentTicketTags);

function slaMetric(dueAt,completedAt,pausedAt){
  if(completedAt)return {state:"met",label:"Met · "+date(completedAt)};
  if(!dueAt)return {state:"unset",label:"Not set"};
  const due=Date.parse(dueAt),now=Date.now();
  if(pausedAt)return {state:"paused",label:"Paused · due "+date(dueAt)};
  if(!Number.isFinite(due))return {state:"unset",label:"Not set"};
  const delta=due-now,minutes=Math.max(1,Math.ceil(Math.abs(delta)/60000));
  const duration=minutes>=1440?Math.floor(minutes/1440)+"d "+Math.floor(minutes%1440/60)+"h":minutes>=60?Math.floor(minutes/60)+"h "+minutes%60+"m":minutes+"m";
  if(delta<=0)return {state:"breached",label:"Breached · "+duration+" overdue"};
  if(delta<=3600000)return {state:"soon",label:"Due soon · "+duration+" left"};
  return {state:"on-track",label:"On track · "+duration+" left"};
}
function renderSlaValue(element,metric){
  element.innerHTML='<span class="sla-state sla-'+esc(metric.state)+'">'+esc(metric.label)+'</span>';
}
function ticketSlaSummary(ticket){
  const metrics=[
    slaMetric(ticket.firstResponseDueAt,ticket.firstResponseAt,ticket.slaPausedAt),
    slaMetric(ticket.resolutionDueAt,ticket.resolvedAt,ticket.slaPausedAt),
  ];
  if(metrics.some(metric=>metric.state==="breached"))return {state:"breached",label:"SLA breached"};
  if(metrics.some(metric=>metric.state==="soon"))return {state:"soon",label:"SLA due soon"};
  if(metrics.some(metric=>metric.state==="paused"))return {state:"paused",label:"SLA paused"};
  if(metrics.some(metric=>metric.state==="on-track"))return {state:"on-track",label:"SLA on track"};
  return {state:"unset",label:"SLA not set"};
}
function renderCustomerInfo(customer){
  const panel=$("customerInfoPanel");
  if(!panel)return;
  panel.hidden=false;
  $("customerName").textContent=customer?.displayName||"Customer";
  $("customerEmail").textContent=customer?.email||"No email on file";
  const previous=customer?.previousTickets||[];
  $("customerTicketCount").textContent=String(customer?.previousTicketCount??previous.length);
  $("customerTicketHistory").innerHTML=previous.length?previous.map(item=>
    '<article><strong>'+esc(item.ticketNumber)+'</strong><span>'+esc(item.subject)+'</span><small>'+esc(label(item.status))+' · '+esc(date(item.createdAt))+'</small></article>'
  ).join(""):'<span class="customer-history-empty">No previous tickets.</span>';
}
async function open(id){
  const requestId=++state.detailRequestId;
  $("ticketTagsPanel").hidden=false;
  $("waitCustomer").hidden=true;
  $("claimTicket").hidden=true;
  $("transferTicket").hidden=true;
  $("assignTicket").hidden=!(boot.roles||[]).some(r=>r==="supervisor"||r==="admin");
  $("archiveTicket").hidden=true;
  $("endChat").hidden=true;state.selected=id;state.selectedChat=null;state.conversationId=null;state.messageRequestId++;state.messages=[];state.messageBeforeSequence=null;state.hasOlderMessages=false;state.loadingOlderMessages=false;
  draw();$("empty").hidden=true;$("detail").hidden=false;$("subject").textContent="Loading…";
  try{
    const t=await api("/v1/tickets/"+encodeURIComponent(id));
    if(requestId!==state.detailRequestId||state.selected!==id)return;
    state.ticket=t;state.conversationId=t.humanConversationId||null;loadTicketAssignmentHistory(id);loadTicketTags(id,t).catch(error=>toast("Could not load ticket tags: "+error.message));
    $("detailType").textContent="SUPPORT TICKET";$("transferChat").hidden=true;
    $("closeTicket").hidden=["closed","archived","converted"].includes(t.status);
    $("archiveTicket").hidden=t.status!=="closed"||!(boot.roles||[]).some(r=>r==="supervisor"||r==="admin");
    const elevated=(boot.roles||[]).some(r=>r==="supervisor"||r==="admin");$("retentionHold").hidden=!elevated;$("retentionHold").textContent=t.retentionHoldAt?"Release retention hold":"Place retention hold";$("retentionHold").title=t.retentionHoldAt?"Held since "+date(t.retentionHoldAt)+" · "+(t.retentionHoldReason||"No reason recorded"):"Preserve this ticket from future purge workflows";
    $("assignTicket").hidden=!elevated;
    $("claimTicket").hidden=Boolean(t.assignedAgentPrincipalId)||["closed","archived","converted"].includes(t.status);
    $("transferTicket").hidden=(["closed","archived","converted"].includes(t.status))||!(elevated||t.assignedAgentPrincipalId===boot.principalId);
    $("factsHeading").textContent="Ticket details";$("subject").textContent=t.subject;
    $("meta").textContent="#"+t.ticketNumber+" · Created "+date(t.createdAt);$("status").textContent=label(t.status);
    $("number").textContent=t.ticketNumber;$("priority").textContent=label(t.priority);$("prioritySelect").value=t.priority;
    const canEditPriority=!["closed","archived","converted"].includes(t.status)&&(elevated||t.assignedAgentPrincipalId===boot.principalId);
    $("priority").hidden=canEditPriority;$("prioritySelect").hidden=!canEditPriority;
    $("assignee").textContent=t.assignedAgentName||"Unassigned";
    renderCustomerInfo(t.customer);
    renderSlaValue($("firstDue"),slaMetric(t.firstResponseDueAt,t.firstResponseAt,t.slaPausedAt));
    renderSlaValue($("resolveDue"),slaMetric(t.resolutionDueAt,t.resolvedAt,t.slaPausedAt));
    if(t.slaPausedAt){$("status").textContent=label(t.status)+" · SLA PAUSED";}
    if(t.retentionHoldAt){$("status").textContent=label(t.status)+(t.slaPausedAt?" · SLA PAUSED":"")+" · RETENTION HOLD";$("status").title="Held since "+date(t.retentionHoldAt)+" · "+(t.retentionHoldReason||"No reason recorded");}else{$("status").title="";}
    $("concern").hidden=!t.initialConcern;$("concern").textContent=t.initialConcern||"";
    if(!t.humanConversationId){state.messages=[];$("messages").textContent="No human conversation is linked to this ticket.";$("composer").hidden=true;return;}
    await loadLatestConversationMessages(t.humanConversationId);
    if(requestId!==state.detailRequestId||state.selected!==id)return;
    $("composer").hidden=(state.queue!=="assigned"&&!((boot.roles||[]).some(r=>r==="supervisor"||r==="admin")))||["closed","archived","converted"].includes(t.status);
    $("internal").checked=false;$("mode").textContent="Public reply";
  }catch(e){if(requestId===state.detailRequestId)toast(e.message);}
}
$("tickets").addEventListener("click",e=>{const a=e.target.closest("[data-chat-accept]");if(a){acceptChat(a.dataset.chatAccept);return;}const c=e.target.closest("[data-chat-open]");if(c){openChat(c.dataset.chatOpen);return;}const b=e.target.closest("[data-id]");if(b)open(b.dataset.id).catch(e=>toast(e.message));});
$("more").addEventListener("click",()=>load(true).catch(e=>toast(e.message)));
$("refresh").addEventListener("click",()=>{const task=state.mode==="chats"?loadChats():load(false);task.then(()=>toast("Inbox refreshed")).catch(e=>toast(e.message));});
$("prioritySelect").addEventListener("change",async()=>{
  if(!state.selected||!state.ticket)return;
  const select=$("prioritySelect"),previous=state.ticket.priority,next=select.value;
  select.disabled=true;
  try{
    const result=await api("/v1/tickets/"+encodeURIComponent(state.selected)+"/priority",{method:"PUT",body:JSON.stringify({priority:next})});
    state.ticket.priority=result.priority;
    $("priority").textContent=label(result.priority);
    toast("Ticket priority updated.");
    await load(false);
  }catch(error){select.value=previous;toast(error.message);}
  finally{select.disabled=false;}
});
$("closeTicket").addEventListener("click",async()=>{
  if(!state.selected||!state.ticket)return;
  const ticketId=state.selected;
  $("closeTicket").disabled=true;
  try{
    await api("/v1/tickets/"+encodeURIComponent(ticketId)+"/close",{method:"POST",body:"{}"});
    toast("Ticket closed");
    await load(false);
    if(state.selected===ticketId)await open(ticketId);
  }catch(e){toast(e.message);}
  finally{$("closeTicket").disabled=false;}
});
$("archiveTicket").addEventListener("click",async()=>{
  if(!state.selected||!state.ticket||state.ticket.status!=="closed")return;
  const ticketId=state.selected;
  $("archiveTicket").disabled=true;
  try{
    await api("/v1/tickets/"+encodeURIComponent(ticketId)+"/archive",{method:"POST",body:"{}"});
    toast("Ticket archived");
    state.selected=null;state.ticket=null;state.conversationId=null;
    $("detail").hidden=true;$("empty").hidden=false;
    await load(false);
  }catch(e){toast(e.message);}
  finally{$("archiveTicket").disabled=false;}
});
$("endChat").addEventListener("click",async()=>{if(!state.selectedChat)return;try{await api("/v1/live-chats/"+encodeURIComponent(state.selectedChat)+"/end",{method:"POST",body:"{}"});$("composer").hidden=true;$("endChat").hidden=true;$("status").textContent="Ended";toast("Live chat ended");await loadChats();}catch(e){toast(e.message);}});
$("archivedQueue").hidden=!(boot.roles||[]).some(r=>r==="supervisor"||r==="admin");
document.querySelectorAll("[data-queue]").forEach(b=>b.addEventListener("click",()=>{
  state.mode="tickets";state.queue=b.dataset.queue;state.cursor=null;state.selected=null;state.ticket=null;
  state.selectedChat=null;state.conversationId=null;state.messages=[];state.detailRequestId++;state.chatDetailRequestId++;
  document.querySelectorAll("[data-queue]").forEach(x=>x.classList.toggle("active",x===b));
  $("detail").hidden=true;$("empty").hidden=false;load(false).catch(e=>toast(e.message));
}));

document.querySelectorAll("[data-workspace]").forEach(b=>b.addEventListener("click",()=>{
  state.mode=b.dataset.workspace;
  document.querySelectorAll("[data-workspace]").forEach(x=>x.classList.toggle("active",x===b));
  $("ticketQueues").hidden=state.mode!=="tickets";$("chatQueues").hidden=state.mode!=="chats";
  $("inboxHeading").textContent=state.mode==="tickets"?"Ticket inbox":"Live chat inbox";
  $("search").hidden=state.mode==="chats";$("more").hidden=true;
  $("detail").hidden=true;$("empty").hidden=false;
  state.selected=null;state.ticket=null;state.selectedChat=null;state.conversationId=null;state.messageRequestId++;state.messages=[];state.detailRequestId++;state.chatDetailRequestId++;
  if(state.mode==="chats")loadChats().catch(e=>toast(e.message));else load(false).catch(e=>toast(e.message));
}));
document.querySelectorAll("[data-chat-queue]").forEach(b=>b.addEventListener("click",()=>{
  state.chatQueue=b.dataset.chatQueue;state.selectedChat=null;state.selected=null;state.ticket=null;state.conversationId=null;state.messageRequestId++;state.messages=[];state.detailRequestId++;state.chatDetailRequestId++;
  document.querySelectorAll("[data-chat-queue]").forEach(x=>x.classList.toggle("active",x===b));
  $("detail").hidden=true;$("empty").hidden=false;loadChats().catch(e=>toast(e.message));
}));

$("search").addEventListener("input",e=>{state.search=e.target.value.trim();clearTimeout(timer);timer=setTimeout(()=>load(false).catch(x=>toast(x.message)),250);});
$("internal").addEventListener("change",e=>$("mode").textContent=e.target.checked?"Internal note":"Public reply");
let cannedResponses=[];
async function loadCannedResponses(){
 try{const data=await api("/v1/agent/canned-responses");cannedResponses=Array.isArray(data.items)?data.items:[];const select=$("cannedResponseSelect");select.innerHTML='<option value="">Insert saved reply…</option>'+cannedResponses.map(item=>'<option value="'+esc(item.responseId)+'">'+esc(item.category)+" · "+esc(item.title)+'</option>').join("");select.disabled=!cannedResponses.length;}
 catch(error){$("cannedResponseSelect").disabled=true;console.warn("Saved replies could not be loaded.",error);}
}
$("cannedResponseSelect").addEventListener("change",()=>{
 const item=cannedResponses.find(x=>x.responseId===$("cannedResponseSelect").value);if(!item)return;
 const input=$("content"),start=input.selectionStart??input.value.length,end=input.selectionEnd??input.value.length;
 const before=input.value.slice(0,start),after=input.value.slice(end),separator=before&&!before.endsWith("\n")?"\n\n":"";
 input.value=before+separator+item.body+after;const cursor=(before+separator+item.body).length;
 input.focus();input.setSelectionRange(cursor,cursor);$("cannedResponseSelect").value="";
 toast("Saved reply inserted. Review and personalize it before sending.");
});
let pendingMessageAttempt=null;
$("loadOlderMessages")?.addEventListener("click",loadOlderConversationMessages);
$("composer").addEventListener("submit",async e=>{
  e.preventDefault();
  if(state.busy||!state.conversationId)return;
  const content=$("content").value.trim(),files=Array.from($("attachmentFiles").files);
  if(!content&&!files.length)return;
  const conversationId=state.conversationId;
  const messageKind=$("internal").checked?"internal_note":"message";
  const fileSignature=files.map(file=>file.name+":"+file.size+":"+file.lastModified).join("|");
  const sameAttempt=pendingMessageAttempt&&pendingMessageAttempt.conversationId===conversationId&&pendingMessageAttempt.content===content&&pendingMessageAttempt.messageKind===messageKind&&pendingMessageAttempt.fileSignature===fileSignature;
  if(!sameAttempt)pendingMessageAttempt={conversationId,content,messageKind,fileSignature,key:crypto.randomUUID()};
  const attempt=pendingMessageAttempt;
  state.busy=true;$("send").disabled=true;
  try{
    const attachmentIds=await window.HCAttachments.upload(conversationId,files,attempt.key);
    await api("/v1/conversations/"+encodeURIComponent(conversationId)+"/messages",{
      method:"POST",
      headers:{"Idempotency-Key":attempt.key},
      body:JSON.stringify({content,messageKind,attachmentIds})
    });
    window.HCAttachments.clear(attempt.key);
    if(pendingMessageAttempt===attempt)pendingMessageAttempt=null;
    if(state.conversationId!==conversationId)return;
    $("content").value="";$("attachmentFiles").value="";$("attachmentStatus").textContent="";
    const lastSequence=state.messages.length?state.messages[state.messages.length-1].conversationSequence:0;
    const p=await api("/v1/conversations/"+encodeURIComponent(conversationId)+"/messages?after="+encodeURIComponent(lastSequence)+"&limit=100");
    if(state.conversationId!==conversationId)return;
    const existing=new Set(state.messages.map(m=>m.conversationSequence));
    state.messages=state.messages.concat((p.messages||[]).filter(m=>!existing.has(m.conversationSequence)));drawMessages(true);
    if(state.mode==="tickets")await load(false);else await loadChats();
    toast("Message saved");
  }catch(x){toast(x.message);}
  finally{state.busy=false;$("send").disabled=false;}
});
let presenceSettingsLoaded=false;
async function loadPresence(){
  const p=await api("/v1/agent/presence");
  $("availabilityEnabled").checked=!!p.isAvailable;
  $("scheduleFrom").value=p.dailyAvailableFrom||"";
  $("scheduleUntil").value=p.dailyAvailableUntil||"";
  $("scheduleTimezone").value=p.timezone||Intl.DateTimeFormat().resolvedOptions().timeZone||"UTC";
  presenceSettingsLoaded=true;
  renderPresence(p);
}
let presenceHeartbeatBusy=false;
async function renewPresenceLease(){
  if(!hasSession||sessionExpired||presenceHeartbeatBusy)return;
  presenceHeartbeatBusy=true;
  try{
    const p=await api("/v1/agent/presence",{method:"POST",body:"{}"});
    renderPresence(p);
  }catch(error){
    if(!sessionExpired)console.warn("Agent presence heartbeat failed; server lease will expire safely.",error);
  }finally{presenceHeartbeatBusy=false;}
}
function renderPresence(p){
  const enabled=!!p.isAvailable,effective=!!p.effectiveAvailable;
  const headerToggle=$("headerAvailabilityToggle");
  if(headerToggle){
    headerToggle.disabled=!presenceSettingsLoaded;
    headerToggle.setAttribute("aria-pressed",String(enabled));
    headerToggle.classList.toggle("is-available",effective);
    headerToggle.title=enabled?"Disable live-chat availability":"Enable live-chat availability";
    const label=headerToggle.querySelector("[data-header-availability-label]");
    if(label)label.textContent=effective?"Available":"Unavailable";
  }
  $("availabilityDot").classList.toggle("on",effective);
  $("availabilityLabel").textContent=effective?"Available for live chats":enabled?"Unavailable · outside schedule or restricted":"Not accepting live chats";
  $("availabilityHint").textContent=enabled&&!effective?"Your daily schedule, cooldown or admin restriction currently prevents routing.":"Manual availability controls whether new live chats can be routed to you.";
  renderWorkspaceOverview();
}
async function savePresence(){
  const from=$("scheduleFrom").value||null,until=$("scheduleUntil").value||null;
  if((from===null)!==(until===null)){toast("Set both daily start and end times, or leave both blank.");return;}
  $("saveAvailability").disabled=true;
  try{
    const p=await api("/v1/agent/presence",{method:"PUT",body:JSON.stringify({isAvailable:$("availabilityEnabled").checked,dailyAvailableFrom:from,dailyAvailableUntil:until,timezone:$("scheduleTimezone").value.trim()||"UTC"})});
    renderPresence(p);toast("Availability settings saved.");
  }catch(error){toast(error.message);}
  finally{$("saveAvailability").disabled=false;}
}
$("saveAvailability").addEventListener("click",savePresence);
$("headerAvailabilityToggle")?.addEventListener("click",()=>{
  const control=$("availabilityEnabled");
  if(!control||$("headerAvailabilityToggle").disabled)return;
  control.checked=!control.checked;
  savePresence();
});
$("availabilityEnabled").addEventListener("change",()=>{const on=$("availabilityEnabled").checked;$("availabilityLabel").textContent=on?"Availability change not saved":"Availability change not saved";});
if(!hasSession){$("auth").hidden=false;return;}
$("auth").hidden=true;$("workspace").hidden=false;$("availability").hidden=false;
$("headerAvailabilityToggle").hidden=false;
const agentModuleView=new URLSearchParams(location.search).get("view")||"overview";
{
  const modules={
   "overview":["Agent workspace","Your support workload, live-chat queue and service-level health at a glance"],
   "tickets":["Ticket inbox","Work tickets assigned to you and manage customer replies"],
   "chats":["Live chats","Accept waiting customers and handle active conversations"],
   "conversation":["Conversations","Open a ticket or live-chat transcript and respond"],
   "availability":["Availability settings","Control live-chat routing and your daily schedule"],
   "sla-breached":["Breached SLA","Tickets requiring immediate SLA attention"],
   "sla-paused":["Paused SLA","Tickets whose SLA clock is currently paused"]
  };
  const module=modules[agentModuleView]||modules.overview;
  document.body.classList.add("agent-module-page");
  document.body.dataset.agentView=modules[agentModuleView]?agentModuleView:"overview";
  const hero=document.querySelector("main>.hero"),title=hero?.querySelector("h1"),eyebrow=hero?.querySelector("p"),description=hero?.querySelector("span");
  if(title)title.textContent=module[0];if(eyebrow)eyebrow.textContent=agentModuleView==="overview"?"SUPPORT OPERATIONS":"AGENT WORKSPACE / "+agentModuleView.replace(/-/g," ").toUpperCase();if(description)description.textContent=module[1];
  if(hero&&agentModuleView!=="overview"){const back=document.createElement("a");back.className="agent-module-back";back.href="/agent.html?view=overview";back.innerHTML='<i class="fa-solid fa-arrow-left" aria-hidden="true"></i> Back to overview';hero.append(back);}
  const overview=document.querySelector(".agent-overview"),notifications=document.querySelector("[data-notification-controls]"),mainGrid=document.querySelector(".agent-main-grid");
  const isOverview=agentModuleView==="overview",isAvailability=agentModuleView==="availability";
  if(overview)overview.hidden=!isOverview;
  if(notifications)notifications.hidden=isOverview||isAvailability;
  $("availability").hidden=!isAvailability;
  if(mainGrid)mainGrid.hidden=isOverview||isAvailability;
  document.querySelectorAll("[data-agent-nav-link]").forEach(link=>{
   const active=link.dataset.agentNavLink===agentModuleView;
   link.classList.toggle("active",active);
   if(active)link.setAttribute("aria-current","page");else link.removeAttribute("aria-current");
  });
  if(agentModuleView==="chats"){state.mode="chats";state.chatQueue="waiting";$("ticketQueues").hidden=true;$("chatQueues").hidden=false;$("inboxHeading").textContent="Live chats";}
  else{state.mode="tickets";state.queue="assigned";state.moduleFilter=agentModuleView==="sla-breached"?"breached":agentModuleView==="sla-paused"?"paused":null;}
  document.title=module[0]+" · Agent workspace · HelpCenter";
}
loadPresence().catch(error=>{toast("Could not load availability: "+error.message);$("availabilityHint").textContent="Availability settings could not be loaded.";});
renewPresenceLease().catch(()=>{});
window.setInterval(renewPresenceLease,30000);
window.addEventListener("focus",()=>renewPresenceLease().catch(()=>{}));
document.addEventListener("visibilitychange",()=>renewPresenceLease().catch(()=>{}));
loadNotifications().catch(()=>{});
const realtime = window.HCRealtime?.connect({
  principalId: boot.principalId,
  onEvent: (event) => {
    window.HCNotifications?.notify(event);
    loadNotifications().catch(()=>{});
    const eventId = typeof event.eventId === "string" ? event.eventId : "";
    if (eventId && recentRealtimeEvents.has(eventId)) return;
    if (eventId) {
      recentRealtimeEvents.add(eventId);
      if (recentRealtimeEvents.size > 150) recentRealtimeEvents.delete(recentRealtimeEvents.values().next().value);
    }

    const eventType = typeof event.eventType === "string" ? event.eventType : "";
    const data = event.data && typeof event.data === "object" ? event.data : {};
    if (eventType === "message.created" && data.senderPrincipalId !== boot.principalId) {
      toast(data.senderType === "customer" ? "New customer message received" : "New support message received");
    }
    const isTicketInboxEvent = eventType === "ticket.created" || eventType === "ticket.assigned" || eventType === "ticket.closed" || eventType === "ticket.reopened" || eventType === "ticket.archived";
    const isLiveChatEvent = eventType.startsWith("live_chat.");

    if (eventType === "ticket.created") {
      toast("A new support ticket has arrived");
    } else if (eventType === "ticket.reopened") {
      if (data.reopenedByPrincipalId === boot.principalId || data.assignedAgentPrincipalId === boot.principalId) {
        toast(data.reopenedByPrincipalId === boot.principalId ? "You reopened a support ticket" : "A support ticket assigned to you was reopened");
      }
      if (state.selected === data.ticketId && state.mode === "tickets") {
        state.detailRequestId++;
        open(data.ticketId).catch(error => toast(error.message));
      }
    } else if (eventType === "ticket.closed") {
      if (data.assignedAgentPrincipalId === boot.principalId || data.closedByPrincipalId === boot.principalId) {
        toast(data.closedByPrincipalId === boot.principalId ? "You closed a support ticket" : "A support ticket assigned to you was closed");
      }
      if (state.selected === data.ticketId && state.mode === "tickets") {
        state.detailRequestId++;
        state.messageRequestId++;
        state.ticket = null;
        state.conversationId = null;
        state.messages = [];
        $("detail").hidden = true;
        $("empty").hidden = false;
      }
    } else if (eventType === "ticket.assigned") {
      if (data.assignedAgentPrincipalId === boot.principalId) {
        toast("A support ticket has been assigned to you");
      } else if (data.previousAgentPrincipalId === boot.principalId) {
        toast("A support ticket has been reassigned");
      }
    }

    if (eventType === "live_chat.ended") {
      const isAssignedAgent = data.assignedAgentPrincipalId === boot.principalId;
      const isEndingActor = data.endedByPrincipalId === boot.principalId;
      if (isAssignedAgent || isEndingActor) {
        toast(isEndingActor ? "You ended the live chat" : "The live chat has ended");
        if (state.selectedChat && state.selectedChat === data.liveChatId) {
          state.chatDetailRequestId++;
          state.messageRequestId++;
          state.selectedChat = null;
          state.selected = null;
          state.conversationId = null;
          state.messages = [];
          $("detail").hidden = true;
          $("empty").hidden = false;
          $("composer").hidden = true;
          $("endChat").hidden = true;
          $("transferChat").hidden = true;
        }
      }
    }

    if (isLiveChatEvent && eventType === "live_chat.transferred") {
      if (data.assignedAgentPrincipalId === boot.principalId) {
        state.chatQueue = "active";
        document.querySelectorAll("[data-chat-queue]").forEach(button => {
          button.classList.toggle("active", button.dataset.chatQueue === "active");
        });
        toast("A live chat has been transferred to you");
      } else if (data.previousAgentPrincipalId === boot.principalId) {
        toast("A live chat was transferred to another agent");
      }
    }
    if (isLiveChatEvent) loadChats().catch(() => {});
    if (state.mode === "tickets" && isTicketInboxEvent) load(false).catch(() => {});

    // Only a matching conversation event may refresh the open transcript.
    // Unrelated ticket/chat events must never redraw the selected conversation.
    if (state.conversationId && data.conversationId === state.conversationId) {
      refreshSelectedMessages();
    }
    if (eventType === "message.created") {
      if (state.mode === "tickets") load(false).catch(() => {});
      else loadChats().catch(() => {});
    }
  },
  onStatus: (status) => {
    if (status === "connected") refreshVisibleWorkspace();
  }
});
window.addEventListener("pagehide", () => realtime?.close(), { once: true });
const initialAgentParams=new URLSearchParams(location.search);
const initialRequestedTicket=initialAgentParams.get("ticket"),initialRequestedChat=initialAgentParams.get("chat");
if(initialRequestedChat||agentModuleView==="chats"){
 state.mode="chats";
 state.chatQueue=initialRequestedChat?(initialAgentParams.get("queue")==="waiting"?"waiting":"active"):(initialAgentParams.get("queue")==="active"?"active":"waiting");
 $("ticketQueues").hidden=true;$("chatQueues").hidden=false;$("inboxHeading").textContent="Live chats";
 document.querySelectorAll("[data-workspace]").forEach(button=>button.classList.toggle("active",button.dataset.workspace==="chats"));
 document.querySelectorAll("[data-chat-queue]").forEach(button=>button.classList.toggle("active",button.dataset.chatQueue===state.chatQueue));
}
const shouldLoadTickets=!initialRequestedChat&&!["availability","chats"].includes(agentModuleView);
const shouldLoadChats=Boolean(initialRequestedChat)||agentModuleView==="chats"||agentModuleView==="overview"||!agentModuleView;
const initialTicketLoad=shouldLoadTickets?load(false):Promise.resolve();
const initialChatLoad=shouldLoadChats?loadChats():Promise.resolve();
initialTicketLoad.then(()=>{
 if(initialRequestedTicket)open(initialRequestedTicket);
 else if(state.mode==="tickets"&&state.items.length){const first=state.moduleFilter?state.items.find(ticket=>ticketSlaSummary(ticket).state===state.moduleFilter):state.items[0];if(first)open(first.ticketId);}
}).catch(e=>{$("workspace").hidden=true;$("auth").hidden=false;$("auth").querySelector("strong").textContent="Unable to load agent inbox";$("auth").querySelector("p").textContent=e.message;});
initialChatLoad.then(()=>{
 if(initialRequestedChat){const requested=state.chats.find(chat=>chat.liveChatId===initialRequestedChat);if(requested&&requested.status!=="waiting")openChat(initialRequestedChat);else if(requested){document.querySelector(`[data-chat-open="${CSS.escape(initialRequestedChat)}"]`)?.focus();toast("A customer is waiting. Accept the chat when ready.");}}
}).catch(error=>{if(initialRequestedChat)toast("Could not load the requested live chat: "+error.message);});
async function refreshSelectedTicketState(){
  if(state.mode!=="tickets"||!state.selected||!state.ticket)return;
  try{
    const latest=await api("/v1/tickets/"+encodeURIComponent(state.selected));
    if(!state.ticket||latest.ticketId!==state.selected)return;
    state.ticket=latest;$("status").textContent=label(latest.status);
    if(latest.slaPausedAt)$("status").textContent+=" · SLA PAUSED";
    if(latest.retentionHoldAt)$("status").textContent+=" · RETENTION HOLD";
    $("resolveDue").textContent=date(latest.resolutionDueAt);
    const elevated=(boot.roles||[]).some(r=>r==="supervisor"||r==="admin");
    $("waitCustomer").hidden=!["active","waiting_customer"].includes(latest.status)||(!elevated&&latest.assignedAgentPrincipalId!==boot.principalId);
    $("waitCustomer").textContent=latest.status==="waiting_customer"?"Resume SLA":"Wait for customer";
  }catch{}
}
function refreshVisibleWorkspace(){
  if (document.hidden) return;
  if (state.mode === "chats") loadChats().catch(() => {});
  else load(false).catch(() => {});
  refreshSelectedMessages();
  refreshSelectedTicketState();
  loadNotifications().catch(()=>{});
}
setInterval(refreshVisibleWorkspace, 15000);
document.addEventListener("visibilitychange", () => {
  if (!document.hidden) refreshVisibleWorkspace();
});
window.addEventListener("online", () => { if (!document.hidden) refreshVisibleWorkspace(); });
window.addEventListener("pageshow", () => { if (!document.hidden) refreshVisibleWorkspace(); });
})();