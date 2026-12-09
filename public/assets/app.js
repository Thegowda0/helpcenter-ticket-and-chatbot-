(() => {
  "use strict";
  const bootstrap=window.__HC_BOOTSTRAP__||{};
  const hasSession=Boolean(bootstrap.principalId);
  let sessionExpired=false;
  window.addEventListener("hc:session-expired",()=>{sessionExpired=true;const portal=$("portal"),notice=$("authNotice");if(portal)portal.hidden=true;if(notice){notice.hidden=false;notice.querySelector("strong").textContent="Your support session has expired";notice.querySelector("p").textContent="Please sign in again to continue. Your conversation history remains saved.";} });
  let requestedLiveChatId=new URLSearchParams(location.search).get("liveChat");
  const state={tickets:[],cursor:null,ticketSearch:"",ticketStatus:"",ticketListRequest:0,selected:null,ticket:null,messages:[],satisfactionSubmittedFor:null,ticketSatisfaction:null,sending:false,creatingTicket:false,ticketCreateKey:null,ticketCreateFingerprint:null,liveChat:null,liveMessages:[],liveAfterSequence:0,liveSending:false,liveRefreshing:false,liveRefreshPending:false,liveStarting:false,liveCreateKey:null,aiConversation:null,aiMessages:[],aiHistory:[],aiAfterSequence:0,aiSending:false,aiRefreshing:false,aiStarting:false,aiEscalating:false,aiEscalateKey:null,aiCreateTicketOrigin:null,notifications:[],moduleView:null};
  const $=id=>document.getElementById(id);
  const esc=value=>String(value??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
  const statusLabel=s=>String(s||"open").replaceAll("_"," ").replace(/\b\w/g,c=>c.toUpperCase());
  const dateLabel=value=>{const d=new Date(value);return Number.isNaN(d.getTime())?"":d.toLocaleString(undefined,{month:"short",day:"numeric",hour:"numeric",minute:"2-digit"});};
  let toastTimer;
  function toast(message){const el=$("toast");el.textContent=message;el.classList.add("visible");clearTimeout(toastTimer);toastTimer=setTimeout(()=>el.classList.remove("visible"),2600);}
  async function api(path,options={}){
    if(sessionExpired)throw new Error("Your support session has expired. Please sign in again.");
    const response=await fetch(path,{...options,credentials:"same-origin",headers:{"Content-Type":"application/json",...(options.headers||{})}});
    const body=await response.json().catch(()=>({}));
    if(response.status===401){window.dispatchEvent(new Event("hc:session-expired"));throw new Error("Your support session has expired. Please sign in again.");}
    if(!response.ok)throw new Error(body.message||body.error||`Request failed (${response.status})`);
    return body.data;
  }
  let notificationCursor=null,notificationLoading=false,notificationRefreshPending=false;
  async function refreshNotifications(append=false){
    if(notificationLoading){if(!append)notificationRefreshPending=true;return;}notificationLoading=true;
    try{
    const query=new URLSearchParams({limit:"30"});if(append&&notificationCursor)query.set("cursor",notificationCursor);
    const data=await api("/v1/notifications?"+query.toString());state.notifications=append?state.notifications.concat(data.items||[]):(data.items||[]);notificationCursor=data.nextCursor||null;
    $("notificationUnread").textContent=String(data.unreadCount||0)+" unread";
    $("notificationList").innerHTML=(state.notifications.length?state.notifications.map(item=>'<button type="button" class="ticket-item '+(item.isRead?'':'selected')+'" data-notification="'+esc(item.eventId)+'" data-ticket="'+esc(item.ticketId)+'"><div class="ticket-top"><span class="ticket-number">#'+esc(item.ticketNumber)+'</span><span class="status-pill">'+(item.isRead?'Read':'New')+'</span></div><div class="ticket-title">'+esc(item.title)+'</div><div class="ticket-preview">'+esc(item.body)+'</div><div class="ticket-date">'+esc(dateLabel(item.createdAt))+'</div></button>').join(""):'<div class="empty-conversation"><p>You’re all caught up. Ticket updates will appear here.</p></div>')+(notificationCursor?'<button type="button" class="secondary-button" data-load-older-notifications>Load older notifications</button>':'');
    }finally{notificationLoading=false;if(notificationRefreshPending){notificationRefreshPending=false;queueMicrotask(()=>refreshNotifications(false).catch(()=>{}));}}
  }
  const notificationReadChannel=typeof BroadcastChannel==="function"?new BroadcastChannel("hc-notification-read-state-v1"):null;
  const notificationPrincipal=String(bootstrap.principalId||"");
  function announceNotificationRead(){const signal={principalId:notificationPrincipal,at:Date.now(),nonce:Math.random().toString(36).slice(2)};notificationReadChannel?.postMessage(signal);try{localStorage.setItem("hc_notification_read_signal_v1",JSON.stringify(signal));}catch{}}
  function syncNotificationRead(signal){if(!signal||signal.principalId!==notificationPrincipal)return;refreshNotifications().catch(()=>{});}
  notificationReadChannel?.addEventListener("message",event=>syncNotificationRead(event.data));
  window.addEventListener("storage",event=>{if(event.key==="hc_notification_read_signal_v1"&&event.newValue){try{syncNotificationRead(JSON.parse(event.newValue));}catch{}}});
  window.addEventListener("focus",()=>refreshNotifications().catch(()=>{}));
  document.addEventListener("visibilitychange",()=>{if(!document.hidden)refreshNotifications().catch(()=>{});});
  window.setInterval(()=>{if(!document.hidden)refreshNotifications().catch(()=>{});},60000);
  function renderCustomerOverview(){
    const items=state.tickets||[];
    const closedStatuses=new Set(["closed","archived","converted"]);
    const closed=items.filter(ticket=>closedStatuses.has(String(ticket.status||"").toLowerCase())).length;
    const waiting=items.filter(ticket=>String(ticket.status||"").toLowerCase()==="waiting_customer").length;
    if(!$("customerMetricTotal"))return;
    $("customerMetricTotal").textContent=String(items.length)+(state.cursor?"+":"");
    $("customerMetricTotalHint").textContent=state.cursor?"More requests are available":"Current result page";
    $("customerMetricOpen").textContent=String(Math.max(0,items.length-closed-waiting));
    $("customerMetricWaiting").textContent=String(waiting);
    $("customerMetricClosed").textContent=String(closed);
  }
  function customerModuleTickets(){
    const items=state.tickets||[];
    if(state.moduleView==="waiting")return items.filter(t=>String(t.status||"").toLowerCase()==="waiting_customer");
    if(state.moduleView==="closed")return items.filter(t=>["closed","archived","converted"].includes(String(t.status||"").toLowerCase()));
    if(state.moduleView==="in-progress")return items.filter(t=>!["closed","archived","converted","waiting_customer"].includes(String(t.status||"").toLowerCase()));
    return items;
  }
  function renderTickets(){
    renderCustomerOverview();
    const visibleTickets=customerModuleTickets();
    $("ticketCount").textContent=`${visibleTickets.length}${state.cursor?"+":""} request${visibleTickets.length===1?"":"s"}`;
    $("ticketList").innerHTML=visibleTickets.length?visibleTickets.map(t=>`<button type="button" class="ticket-item ${state.selected===t.ticketId?"selected":""}" data-ticket="${esc(t.ticketId)}"><div class="ticket-top"><span class="ticket-number">#${esc(t.ticketNumber)}</span><span class="status-pill status-${esc(t.status)}">${esc(statusLabel(t.status))}</span></div><div class="ticket-title">${esc(t.subject)}</div><div class="ticket-preview">${esc(t.latestMessage||"No messages yet")}</div><div class="ticket-date">${esc(dateLabel(t.lastActivityAt))}</div></button>`).join(""):'<div class="empty-conversation"><h3>No requests yet</h3><p>Your support requests will appear here when you contact our team.</p></div>';
    $("loadMore").hidden=!state.cursor;
  }
  function renderMessages(forceBottom=false){
    const list=$("messageList");
    const oldHeight=list.scrollHeight,oldTop=list.scrollTop;
    const nearBottom=oldHeight-oldTop-list.clientHeight<80;
    if(!state.messages.length){list.innerHTML='<div class="empty-conversation"><h3>Start the conversation</h3><p>Send a message below and our support team will see it.</p></div>';return;}
    list.innerHTML=state.messages.map(m=>{const mine=m.senderPrincipalId===bootstrap.principalId;const author=mine?"You":m.senderType==="agent"?"Support team":"You";return `<article class="message ${mine?"mine":""}"><span class="message-author">${esc(author)}</span><div class="message-bubble">${esc(m.content)}</div>${window.HCAttachments?.render(m.attachments)}<span class="message-time">${esc(dateLabel(m.createdAt))}</span></article>`;}).join("");
    if(forceBottom||nearBottom)list.scrollTop=list.scrollHeight;
    else list.scrollTop=oldTop+(list.scrollHeight-oldHeight);
  }
  async function refreshMessages(forceBottom=false){
    const conversationId=state.ticket?.humanConversationId;
    if(!conversationId)return;
    const page=await api(`/v1/conversations/${encodeURIComponent(conversationId)}/messages?after=0&limit=100`);
    if(state.ticket?.humanConversationId!==conversationId)return;
    state.messages=page.messages||[];
    renderMessages(forceBottom);
  }
  async function openTicket(id){
    state.selected=id;renderTickets();$("emptyConversation").hidden=true;$("conversationView").hidden=false;$("ticketSubject").textContent="Loading request…";$("ticketMeta").textContent="";$("messageList").innerHTML="";
    try{
      const ticket=await api(`/v1/tickets/${encodeURIComponent(id)}`);state.ticket=ticket;const fullPageLink=$("openTicketPage");if(fullPageLink){fullPageLink.href="/customer/ticket.html?id="+encodeURIComponent(ticket.ticketId);fullPageLink.hidden=false;}
      $("ticketSubject").textContent=ticket.subject;$("ticketMeta").textContent=`#${ticket.ticketNumber} · Opened ${dateLabel(ticket.createdAt)}`;
      $("ticketStatus").textContent=statusLabel(ticket.status);$("ticketStatus").className=`status-pill status-${ticket.status}`;
      const concern=$("initialConcern");concern.hidden=!ticket.initialConcern;concern.textContent=ticket.initialConcern||"";
      if(!ticket.humanConversationId){state.messages=[];$("messageList").innerHTML='<div class="empty-conversation"><h3>Conversation not available</h3><p>This request does not currently have an active support conversation.</p></div>';$("replyForm").hidden=true;return;}
      const terminalForFeedback=["closed","archived"].includes(ticket.status);
      $("satisfactionForm").hidden=!terminalForFeedback;
      state.ticketSatisfaction=null;
      $("satisfactionRating").value="";
      $("satisfactionComment").value="";
      if(terminalForFeedback){
        try{
          state.ticketSatisfaction=await api("/v1/tickets/"+encodeURIComponent(ticket.ticketId)+"/satisfaction");
          if(state.ticketSatisfaction){
            state.satisfactionSubmittedFor=ticket.ticketId;
            $("satisfactionRating").value=String(state.ticketSatisfaction.rating);
            $("satisfactionComment").value=state.ticketSatisfaction.comment||"";
          }else if(state.satisfactionSubmittedFor===ticket.ticketId){state.satisfactionSubmittedFor=null;}
        }catch(error){toast(error.message);}
      }
      const hasFeedback=state.ticketSatisfaction?.ticketId===ticket.ticketId;
      $("satisfactionStatus").textContent=hasFeedback?"Thank you for your feedback. You can update it below.":"How was your support experience?";
      $("satisfactionSubmit").textContent=hasFeedback?"Update feedback":"Submit feedback";
      $("replyForm").hidden=["closed","archived","converted"].includes(ticket.status);await refreshMessages(true);
    }catch(error){toast(error.message);}
  }

  function renderAiMessages(shouldStickToBottom=false){
    const list=$("aiMessages");
    if(!state.aiMessages.length){list.innerHTML='<div class="chat-empty">Ask a question to get started.</div>';return;}
    const oldHeight=list.scrollHeight,oldTop=list.scrollTop,nearBottom=oldHeight-oldTop-list.clientHeight<80;
    list.innerHTML=state.aiMessages.map(m=>{
      const mine=m.senderType==="customer"||m.senderPrincipalId===bootstrap.principalId;
      const author=mine?"You":m.senderType==="assistant"?"AI assistant":"Support";
      return '<article class="ai-message '+(mine?"mine":"")+'"><span class="message-author">'+esc(author)+'</span><div class="message-bubble">'+esc(m.content)+'</div>'+window.HCAttachments.render(m.attachments)+'<span class="message-time">'+esc(dateLabel(m.createdAt))+'</span></article>';
    }).join("");
    if(shouldStickToBottom||nearBottom)list.scrollTop=list.scrollHeight;else list.scrollTop=oldTop+(list.scrollHeight-oldHeight);
  }
  function renderAiHistory(){
    const list=$("aiHistoryList");
    if(!state.aiHistory.length){list.innerHTML='<p class="ai-history-empty">No previous AI chats yet.</p>';return;}
    list.innerHTML=state.aiHistory.map(item=>'<button type="button" class="ai-history-item '+(state.aiConversation?.conversationId===item.conversationId?"selected":"")+'" data-ai-conversation="'+esc(item.conversationId)+'"><strong>'+esc(item.title||"AI conversation")+'</strong><span>'+esc(item.lastMessagePreview||"No messages yet")+'</span><small>'+esc(dateLabel(item.updatedAt))+'</small></button>').join("");
  }
  async function loadAiHistory(){
    const page=await api("/v1/ai-conversations?limit=30");
    state.aiHistory=page.items||[];renderAiHistory();
  }
  async function loadAiConversation(conversationId,stick=false){
    const page=await api("/v1/ai-conversations/"+encodeURIComponent(conversationId)+"?after=0&limit=100");
    state.aiConversation=page.conversation;state.aiMessages=page.messages||[];
    state.aiAfterSequence=Number(page.nextAfterSequence||page.conversation?.lastCommittedSequence||0);
    renderAiMessages(stick);renderAiHistory();renderAiState();
  }
  function renderAiState(){
    const active=state.aiConversation?.status==="active";
    $("aiSupportBadge").textContent=state.aiConversation?statusLabel(state.aiConversation.status):"AI assistant";
    $("aiSupportStatus").textContent=!state.aiConversation?"Ask a question and the assistant will help you get started.":active?"Ask a question below. Your AI chat is saved and can be reopened later.":"This AI conversation is read-only. Start a new chat or open a previous conversation.";
    $("aiMessageForm").hidden=!active;
    $("aiNewConversation").hidden=active||!state.aiConversation;
    $("aiCreateTicket").hidden=!active||!state.aiMessages.some(m=>m.senderType==="customer");
    $("aiEscalateLive").hidden=!active||!state.aiMessages.some(m=>m.senderType==="customer");
    $("aiEscalateLive").disabled=state.aiEscalating;
  }
  async function refreshAiConversation(){
    if(state.aiRefreshing||!state.aiConversation||state.aiConversation.status!=="active")return;
    state.aiRefreshing=true;
    try{
      const list=$("aiMessages"),wasNearBottom=list.scrollHeight-list.scrollTop-list.clientHeight<80;
      const page=await api("/v1/ai-conversations/"+encodeURIComponent(state.aiConversation.conversationId)+"?after="+state.aiAfterSequence+"&limit=100");
      const known=new Set(state.aiMessages.map(m=>m.messageId));
      const incoming=(page.messages||[]).filter(m=>!known.has(m.messageId));
      if(incoming.length){state.aiMessages.push(...incoming);renderAiMessages(wasNearBottom);}
      state.aiAfterSequence=Math.max(state.aiAfterSequence,Number(page.nextAfterSequence||0));
      if(page.conversation){state.aiConversation=page.conversation;renderAiState();}
      if(incoming.length)loadAiHistory().catch(()=>{});
    }finally{state.aiRefreshing=false;}
  }
  async function startAiConversation(){
    if(state.aiStarting)return;
    state.aiStarting=true;$("aiNewConversation").disabled=true;
    try{
      const result=await api("/v1/ai-conversations/current",{method:"POST",body:"{}"});
      await loadAiConversation(result.conversationId,true);await loadAiHistory();
      $("aiMessageInput").focus();
    }finally{state.aiStarting=false;$("aiNewConversation").disabled=false;}
  }
  $("aiHistoryList").addEventListener("click",event=>{
    const button=event.target.closest("[data-ai-conversation]");
    if(button)loadAiConversation(button.dataset.aiConversation,true).catch(error=>toast(error.message));
  });
  $("aiNewConversation").addEventListener("click",()=>startAiConversation().catch(error=>toast(error.message)));
  let pendingAiMessageAttempt=null;
  $("aiMessageForm").addEventListener("submit",async event=>{
    event.preventDefault();
    if(state.aiSending||state.aiConversation?.status!=="active")return;
    const input=$("aiMessageInput"),content=input.value.trim();if(!content)return;
    const conversationId=state.aiConversation.conversationId;
    const same=pendingAiMessageAttempt&&pendingAiMessageAttempt.conversationId===conversationId&&pendingAiMessageAttempt.content===content;
    if(!same)pendingAiMessageAttempt={conversationId,content,key:crypto.randomUUID()};
    const attempt=pendingAiMessageAttempt;
    state.aiSending=true;$("aiSendButton").disabled=true;
    try{
      await api("/v1/ai-conversations/"+encodeURIComponent(conversationId)+"/messages",{method:"POST",headers:{"Idempotency-Key":attempt.key},body:JSON.stringify({content})});
      if(pendingAiMessageAttempt===attempt)pendingAiMessageAttempt=null;
      if(state.aiConversation?.conversationId!==conversationId)return;
      input.value="";await refreshAiConversation();await loadAiHistory();
    }catch(error){toast(error.message);}
    finally{state.aiSending=false;$("aiSendButton").disabled=false;}
  });
  $("aiEscalateLive").addEventListener("click",async()=>{
    if(state.aiEscalating||!state.aiConversation||state.aiConversation.status!=="active")return;
    const conversationId=state.aiConversation.conversationId;
    state.aiEscalating=true;renderAiState();
    if(!state.aiEscalateKey)state.aiEscalateKey=crypto.randomUUID();
    try{
      const result=await api("/v1/ai-conversations/"+encodeURIComponent(conversationId)+"/escalate",{
        method:"POST",headers:{"Idempotency-Key":state.aiEscalateKey},
        body:JSON.stringify({subject:state.aiConversation.title||"Help from AI chat"})
      });
      state.aiEscalateKey=null;
      if(state.aiConversation?.conversationId===conversationId){
        state.aiConversation.status="converted";renderAiState();await loadAiHistory();
      }
      await refreshLiveChat();
      $("liveChatPanel").scrollIntoView({behavior:"smooth",block:"center"});
      toast(result.status==="accepted"?"A support agent has joined your chat.":"Your request is in the live-support queue.");
    }catch(error){toast(error.message||"Unable to request a live agent.");}
    finally{state.aiEscalating=false;renderAiState();}
  });
  $("aiCreateTicket").addEventListener("click",()=>{
    const first=state.aiMessages.find(m=>m.senderType==="customer");
    if(!first||!state.aiConversation)return;
    state.aiCreateTicketOrigin=state.aiConversation.conversationId;
    $("newTicketSubject").value=(state.aiConversation.title&&state.aiConversation.title!=="New conversation"?state.aiConversation.title:"Help needed from AI chat").slice(0,180);
    $("newTicketConcern").value=first.content;
    $("createTicketPanel").scrollIntoView({behavior:"smooth",block:"center"});
    $("newTicketSubject").focus();
    toast("Review the ticket details and submit when ready.");
  });
  async function initializeAiSupport(){
    $("aiSupportPanel").hidden=false;
    try{
      const current=await api("/v1/ai-conversations/current",{method:"POST",body:"{}"});
      await loadAiConversation(current.conversationId,true);
      await loadAiHistory();
      setInterval(()=>{if(!document.hidden&&state.aiConversation?.status==="active")refreshAiConversation().catch(()=>{});},3000);
    }catch(error){$("aiSupportStatus").textContent="AI chat is temporarily unavailable. You can still use Live Support or create a ticket.";toast(error.message);}
  }

  function renderLiveChat(shouldStickToBottom=false){
    const chat=state.liveChat;
    $("liveChatBadge").textContent=chat?statusLabel(chat.status):"Not started";
    $("liveChatBadge").className="status-pill "+(chat&&chat.status==="accepted"?"status-active":"");
    $("liveChatStatus").textContent=!chat?"Connect with a support agent in real time.":chat.status==="waiting"?(chat.lastAgentDeclinedAt?"An agent became unavailable. We are finding another available agent.":"Your request is in the queue. We are finding an available agent."):chat.status==="accepted"?"Connected with "+(chat.assignedAgentName||"a support agent")+". Send a message below.":chat.status==="expired"?"No agent became available before the queue waiting limit. You can start a new live-chat request or create a support ticket.":"This chat has ended. You can review the conversation here.";
    $("startLiveChat").hidden=!!chat&&!["ended","expired"].includes(chat.status);
    $("liveChatForm").hidden=!chat||chat.status!=="accepted";
    $("endLiveChat").hidden=!chat||!["waiting","accepted"].includes(chat.status);
    const list=$("liveChatMessages");
    if(!state.liveMessages.length){list.innerHTML='<div class="chat-empty">Your conversation will appear here.</div>';return;}
    const oldHeight=list.scrollHeight, oldTop=list.scrollTop;
    list.innerHTML=state.liveMessages.map(m=>{const mine=m.senderPrincipalId===bootstrap.principalId;return '<article class="chat-message '+(mine?'mine':'')+'"><span class="message-author">'+(mine?'You':'Support team')+'</span><div class="message-bubble">'+esc(m.content)+'</div>'+window.HCAttachments.render(m.attachments)+'<span class="message-time">'+esc(dateLabel(m.createdAt))+'</span></article>';}).join("");
    if(shouldStickToBottom) list.scrollTop=list.scrollHeight;
    else list.scrollTop=oldTop + Math.max(0,list.scrollHeight-oldHeight);
  }
  async function refreshLiveChat(){
    if(state.liveRefreshing){state.liveRefreshPending=true;return;}
    state.liveRefreshing=true;
    try{
      const current=await api(requestedLiveChatId?"/v1/live-chats/"+encodeURIComponent(requestedLiveChatId):"/v1/live-chats/current");
      const previousChatId=state.liveChat?.liveChatId||null;
      const nextChatId=current?.liveChatId||null;
      if(previousChatId!==nextChatId){state.liveMessages=[];state.liveAfterSequence=0;}
      const previousStatus=state.liveChat?.status||null;
      state.liveChat=current||null;
      let added=false;
      if(state.liveChat){
        const list=$("liveChatMessages");
        const wasNearBottom=list.scrollHeight-list.scrollTop-list.clientHeight<80;
        // Drain several committed-sequence pages during restoration so a long
        // conversation is not shown as incomplete for multiple polling cycles.
        // The bound keeps one refresh from monopolizing the customer's browser.
        for(let pageNumber=0;pageNumber<10;pageNumber++){
          const conversationId=state.liveChat.conversationId;
          const page=await api("/v1/conversations/"+encodeURIComponent(conversationId)+"/messages?after="+state.liveAfterSequence+"&limit=100");
          if(state.liveChat?.conversationId!==conversationId)break;
          const known=new Set(state.liveMessages.map(m=>m.messageId));
          const incoming=(page.messages||[]).filter(m=>!known.has(m.messageId));
          if(incoming.length){state.liveMessages.push(...incoming);added=true;}
          if(page.nextAfterSequence!==null&&page.nextAfterSequence!==undefined){
            const nextSequence=Number(page.nextAfterSequence)||0;
            if(nextSequence>state.liveAfterSequence)state.liveAfterSequence=nextSequence;
          }
          if(!page.hasMore||!incoming.length)break;
        }
        renderLiveChat(added&&wasNearBottom);
      }else{
        state.liveMessages=[];state.liveAfterSequence=0;renderLiveChat(false);
      }
      if(previousStatus!==state.liveChat?.status) renderLiveChat(false);
    }finally{
      state.liveRefreshing=false;
      if(state.liveRefreshPending){state.liveRefreshPending=false;queueMicrotask(()=>refreshLiveChat().catch(()=>{}));}
    }
  }
  async function startLiveChat(){
    if(state.liveStarting)return;
    state.liveStarting=true;$("startLiveChat").disabled=true;
    try{
      const created=await api("/v1/live-chats",{method:"POST",headers:{"Idempotency-Key":(state.liveCreateKey||(state.liveCreateKey=crypto.randomUUID()))},body:JSON.stringify({subject:"Live chat"})});
      state.liveCreateKey=null;state.liveChat=created;requestedLiveChatId=created.liveChatId;const nextUrl=new URL(location.href);nextUrl.searchParams.set("liveChat",created.liveChatId);history.replaceState(history.state,"",nextUrl.pathname+nextUrl.search+nextUrl.hash);state.liveMessages=[];state.liveAfterSequence=0;await refreshLiveChat();
      toast(state.liveChat.status==="accepted"?"You are connected to support":"Your chat request is in the queue");
    }finally{state.liveStarting=false;$("startLiveChat").disabled=false;}
  }
  $("startLiveChat").addEventListener("click",()=>startLiveChat().catch(e=>toast(e.message)));
  let pendingLiveMessageAttempt=null;
  $("liveChatForm").addEventListener("submit",async event=>{
    event.preventDefault();
    if(state.liveSending||state.liveChat?.status!=="accepted")return;
    const input=$("liveChatInput"),content=input.value.trim(),files=Array.from($("liveChatFiles").files);
    if(!content&&!files.length)return;
    const conversationId=state.liveChat.conversationId;
    const fileSignature=files.map(file=>file.name+":"+file.size+":"+file.lastModified).join("|");
    const sameAttempt=pendingLiveMessageAttempt&&pendingLiveMessageAttempt.conversationId===conversationId&&pendingLiveMessageAttempt.content===content&&pendingLiveMessageAttempt.fileSignature===fileSignature;
    if(!sameAttempt)pendingLiveMessageAttempt={conversationId,content,fileSignature,key:crypto.randomUUID()};
    const attempt=pendingLiveMessageAttempt;
    state.liveSending=true;$("liveChatSend").disabled=true;
    try{
      const attachmentIds=await window.HCAttachments.upload(conversationId,files,attempt.key,"liveAttachmentStatus");
      await api("/v1/conversations/"+encodeURIComponent(conversationId)+"/messages",{
        method:"POST",
        headers:{"Idempotency-Key":attempt.key},
        body:JSON.stringify({content,attachmentIds})
      });
      window.HCAttachments.clear(attempt.key);
      if(pendingLiveMessageAttempt===attempt)pendingLiveMessageAttempt=null;
      if(state.liveChat?.conversationId!==conversationId)return;
      input.value="";$("liveChatFiles").value="";$("liveAttachmentStatus").textContent="";
      await refreshLiveChat();
    }catch(error){toast(error.message);}
    finally{state.liveSending=false;$("liveChatSend").disabled=false;}
  });
  $("endLiveChat").addEventListener("click",async()=>{
    if(!state.liveChat||!["waiting","accepted"].includes(state.liveChat.status))return;
    $("endLiveChat").disabled=true;
    try{await api("/v1/live-chats/"+encodeURIComponent(state.liveChat.liveChatId)+"/end",{method:"POST"});await refreshLiveChat();toast("Live chat ended");}
    catch(error){toast(error.message);}finally{$("endLiveChat").disabled=false;}
  });

  let ticketFilterTimer;
  function resetTicketSelectionForFilter(){
    state.selected=null;state.ticket=null;state.messages=[];
    $("conversationView").hidden=true;$("emptyConversation").hidden=false;
  }
  async function loadTickets(append=false){
    const requestId=++state.ticketListRequest;
    const search=state.ticketSearch,status=state.ticketStatus;
    const cursor=append?state.cursor:null;
    const query=new URLSearchParams({limit:"25"});
    if(search)query.set("q",search);
    if(status)query.set("status",status);
    if(cursor){query.set("before",cursor.before);query.set("beforeId",cursor.beforeId);}
    const page=await api(`/v1/tickets?${query.toString()}`);
    if(requestId!==state.ticketListRequest||search!==state.ticketSearch||status!==state.ticketStatus)return;
    state.tickets=append?state.tickets.concat(page.items||[]):page.items||[];
    state.cursor=page.nextCursor||null;
    renderTickets();
  }
  $("ticketSearch").addEventListener("input",event=>{
    state.ticketSearch=event.target.value.trim().slice(0,100);
    resetTicketSelectionForFilter();
    clearTimeout(ticketFilterTimer);
    ticketFilterTimer=setTimeout(()=>loadTickets(false).catch(error=>toast(error.message)),250);
  });
  $("ticketStatusFilter").addEventListener("change",event=>{
    state.ticketStatus=event.target.value;
    resetTicketSelectionForFilter();
    loadTickets(false).catch(error=>toast(error.message));
  });

  $("createTicketForm").addEventListener("submit",async event=>{
    event.preventDefault();
    if(state.creatingTicket)return;
    const subject=$("newTicketSubject").value.trim();
    const initialConcern=$("newTicketConcern").value.trim();
    if(!subject||!initialConcern){toast("Please enter a subject and describe your concern.");return;}
    state.creatingTicket=true;
    const button=$("createTicketButton");
    button.disabled=true;
    button.textContent="Submitting…";
    try{
      const originAiConversationId=state.aiCreateTicketOrigin;const fingerprint=JSON.stringify({subject,initialConcern,priority:"normal",originAiConversationId:originAiConversationId||null});
      if(!state.ticketCreateKey||state.ticketCreateFingerprint!==fingerprint){
        state.ticketCreateKey=crypto.randomUUID?crypto.randomUUID():("ticket-"+Date.now()+"-"+Math.random().toString(36).slice(2)+"-"+Math.random().toString(36).slice(2));
        state.ticketCreateFingerprint=fingerprint;
      }
      const created=await api("/v1/tickets",{method:"POST",headers:{"Idempotency-Key":state.ticketCreateKey},body:JSON.stringify({subject,initialConcern,priority:"normal",...(originAiConversationId?{originAiConversationId}:{})})});
      state.ticketCreateKey=null;state.ticketCreateFingerprint=null;state.aiCreateTicketOrigin=null;
      $("createTicketForm").reset();
      await loadTickets();
      if(created?.ticketId) await openTicket(created.ticketId);
      else if(state.tickets[0]) await openTicket(state.tickets[0].ticketId);
      toast(created?.created===false?"This ticket was already submitted.":"Support ticket created.");
      $("createTicketPanel").scrollIntoView({behavior:"smooth",block:"start"});
    }catch(error){toast(error.message||"Unable to create your ticket. Please try again.");}
    finally{state.creatingTicket=false;button.disabled=false;button.innerHTML='Submit ticket <span>↗</span>';}
  });
  $("notificationList").addEventListener("click",async event=>{if(event.target.closest("[data-load-older-notifications]")){refreshNotifications(true).catch(error=>toast(error.message));return;}const button=event.target.closest("[data-notification]");if(!button)return;try{await api("/v1/notifications/"+encodeURIComponent(button.dataset.notification)+"/read",{method:"POST",body:"{}"});announceNotificationRead();await refreshNotifications();await openTicket(button.dataset.ticket);}catch(error){toast(error.message);}});
  $("markNotificationsRead").addEventListener("click",async()=>{try{await api("/v1/notifications",{method:"POST",body:"{}"});announceNotificationRead();await refreshNotifications();}catch(error){toast(error.message);}});
  $("ticketList").addEventListener("click",event=>{const button=event.target.closest("[data-ticket]");if(button)openTicket(button.dataset.ticket);});
  $("refreshButton").addEventListener("click",()=>loadTickets().then(()=>toast("Requests refreshed")).catch(e=>toast(e.message)));
  $("loadMore").addEventListener("click",()=>loadTickets(true).catch(e=>toast(e.message)));
  $("satisfactionForm").addEventListener("submit",async event=>{
    event.preventDefault();
    if(!state.ticket||!["closed","archived"].includes(state.ticket.status))return;
    const submit=$("satisfactionSubmit");
    submit.disabled=true;
    try{
      const rating=Number($("satisfactionRating").value);
      if(!Number.isInteger(rating)||rating<1||rating>5){toast("Choose a rating from 1 to 5.");return;}
      await api("/v1/tickets/"+encodeURIComponent(state.ticket.ticketId)+"/satisfaction",{
        method:"POST",
        body:JSON.stringify({rating,comment:$("satisfactionComment").value.trim()})
      });
      state.satisfactionSubmittedFor=state.ticket.ticketId;
      state.ticketSatisfaction={ticketId:state.ticket.ticketId,rating,comment:$("satisfactionComment").value.trim()};
      $("satisfactionStatus").textContent="Thank you. Your feedback helps us improve our support.";
      submit.textContent="Update feedback";
      toast("Feedback saved");
    }catch(error){toast(error.message);}
    finally{submit.disabled=false;}
  });
  let pendingCustomerAttempt=null;
  $("replyForm").addEventListener("submit",async event=>{
    event.preventDefault();if(state.sending||!state.ticket?.humanConversationId)return;
    const input=$("replyInput"),content=input.value.trim(),files=Array.from($("replyFiles").files);if(!content&&!files.length)return;
    state.sending=true;$("sendButton").disabled=true;
    try{
      const signature=files.map(file=>file.name+":"+file.size+":"+file.lastModified).join("|");if(!pendingCustomerAttempt||pendingCustomerAttempt.content!==content||pendingCustomerAttempt.signature!==signature)pendingCustomerAttempt={content,signature,key:crypto.randomUUID()};const key=pendingCustomerAttempt.key,attachmentIds=await window.HCAttachments.upload(state.ticket.humanConversationId,files,key);await api(`/v1/conversations/${encodeURIComponent(state.ticket.humanConversationId)}/messages`,{method:"POST",headers:{"Idempotency-Key":key},body:JSON.stringify({content,attachmentIds})});
      window.HCAttachments.clear(key);pendingCustomerAttempt=null;input.value="";$("replyFiles").value="";$("attachmentStatus").textContent="";await refreshMessages(true);await loadTickets();toast("Message sent");
    }catch(error){toast(error.message);}finally{state.sending=false;$("sendButton").disabled=false;}
  });
  if(!hasSession){$("authNotice").hidden=false;return;}
  const realtime = window.HCRealtime?.connect({
    principalId: bootstrap.principalId,
    onEvent: (event) => {
      window.HCNotifications?.notify(event);
      if (!document.hidden) refreshNotifications().catch(() => {});
      if (!document.hidden) {
        refreshLiveChat().catch(() => {});
        if (state.ticket?.humanConversationId) refreshMessages().catch(() => {});
        if (state.aiConversation?.status === "active") refreshAiConversation().catch(() => {});
      }
    },
    // Reconcile from the durable message cursor after every Ably reconnect.
    // Realtime is only a wake-up signal; the API remains the source of truth.
    onStatus: (status) => {
      if (status === "connected" && !document.hidden) {
        refreshNotifications().catch(() => {});
        refreshLiveChat().catch(() => {});
        if (state.ticket?.humanConversationId) refreshMessages().catch(() => {});
        if (state.aiConversation?.status === "active") refreshAiConversation().catch(() => {});
      }
    }
  });
  window.addEventListener("pagehide", () => realtime?.close(), { once: true });
  $("authNotice").hidden=true;$("portal").hidden=false;
  const customerParams=new URLSearchParams(location.search);
  state.moduleView=customerParams.get("view")||"overview";
  const customerModules={
    "overview":["Support overview","Your support requests, saved conversations and quick ways to get help"],
    "requests":["All support requests","Review your submitted requests and continue a conversation"],
    "in-progress":["Requests in progress","Track requests currently being handled by support"],
    "waiting":["Waiting for your reply","These requests need your response to move forward"],
    "closed":["Closed request history","Review completed, archived and converted requests"],
    "live-support":["Live support","Start or continue a conversation with our support team"]
  };
  const hasRequestedTicket=Boolean(customerParams.get("ticket"));
  const hasRequestedLiveChat=Boolean(customerParams.get("liveChat"));
  const customerModule=hasRequestedTicket?customerModules.requests:customerModules[state.moduleView]||customerModules.overview;
  const isOverview=state.moduleView==="overview"&&!hasRequestedTicket&&!hasRequestedLiveChat;
  const isLiveSupport=state.moduleView==="live-support"||hasRequestedLiveChat;
  const isRequestList=["overview","requests","in-progress","waiting","closed"].includes(state.moduleView)||hasRequestedTicket;
  document.body.classList.add("customer-workspace-ready");
  const welcome=document.querySelector(".welcome"),overview=document.querySelector(".customer-overview");
  const notificationSection=document.querySelector("#portal>[aria-labelledby=notificationHeading]");
  const portalGrid=document.querySelector("#portal .portal-grid");
  if(welcome)welcome.hidden=!isOverview;
  if(overview)overview.hidden=!isOverview;
  $("aiSupportPanel").hidden=!isOverview;
  $("liveChatPanel").hidden=!isLiveSupport;
  $("createTicketPanel").hidden=true;
  if(notificationSection)notificationSection.hidden=false;
  if(portalGrid)portalGrid.hidden=!isRequestList;
  const heading=document.querySelector("#portal>.section-heading");
  if(heading){
    heading.querySelector("h2").textContent=isOverview?"Recent requests":isLiveSupport?"Live support":customerModule[0];
    const existing=heading.querySelector(".customer-module-back");if(existing)existing.remove();
  }
  document.querySelectorAll("[data-customer-nav]").forEach(link=>{
    const key=link.dataset.customerNav;
    const active=(key==="overview"&&isOverview)||(key==="requests"&&isRequestList&&!isOverview)||(key==="create"&&location.pathname.includes("create-ticket"))||(key==="notifications"&&location.pathname.includes("notifications"))||(key==="account"&&location.pathname.includes("account"));
    link.classList.toggle("active",active);
    if(active)link.setAttribute("aria-current","page");else link.removeAttribute("aria-current");
  });
  document.title=customerModule[0]+" · HelpCenter";
  const initialLiveChatLoad=isLiveSupport?refreshLiveChat().catch(error=>toast(error.message)):Promise.resolve();
  if(isOverview)initializeAiSupport().catch(error=>{ $("aiSupportStatus").textContent=error.message||"AI support is temporarily unavailable."; });
  loadTickets().then(async()=>{const params=new URLSearchParams(location.search),requestedTicket=params.get("ticket"),requestedLiveChat=params.get("liveChat");if(requestedTicket)openTicket(requestedTicket);else if(isRequestList&&state.moduleView!=="overview"){const first=customerModuleTickets()[0];if(first)openTicket(first.ticketId);}await initialLiveChatLoad;if(requestedLiveChat&&state.liveChat?.liveChatId===requestedLiveChat){$("liveChatPanel").scrollIntoView({behavior:"smooth",block:"center"});toast("Your support agent has connected.");}if(isLiveSupport){setInterval(()=>{if(!document.hidden)refreshLiveChat().catch(()=>{});},4000);document.addEventListener("visibilitychange",()=>{if(!document.hidden)refreshLiveChat().catch(()=>{});});
      const reconcileCustomerWorkspace=()=>{if(document.hidden||!navigator.onLine)return;refreshNotifications().catch(()=>{});refreshLiveChat().catch(()=>{});if(state.ticket?.humanConversationId)refreshMessages().catch(()=>{});if(state.aiConversation?.status==="active")refreshAiConversation().catch(()=>{});loadTickets().catch(()=>{});};
      window.addEventListener("online",reconcileCustomerWorkspace);
      window.addEventListener("pageshow",reconcileCustomerWorkspace);}}).catch(error=>{
    $("portal").hidden=true;$("authNotice").hidden=false;$("authNotice").querySelector("strong").textContent="Unable to load support history";$("authNotice").querySelector("p").textContent=error.message;
  });
})();
