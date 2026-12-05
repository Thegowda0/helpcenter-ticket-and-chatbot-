(() => {
  "use strict";
  const bootstrap=window.__HC_BOOTSTRAP__||{};
  const token=typeof bootstrap.sessionToken==="string"?bootstrap.sessionToken:"";
  const state={tickets:[],cursor:null,selected:null,ticket:null,messages:[],sending:false,creatingTicket:false,ticketCreateKey:null,ticketCreateFingerprint:null,liveChat:null,liveMessages:[],liveAfterSequence:0,liveSending:false,liveRefreshing:false,liveStarting:false,liveCreateKey:null};
  const $=id=>document.getElementById(id);
  const esc=value=>String(value??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
  const statusLabel=s=>String(s||"open").replaceAll("_"," ").replace(/\b\w/g,c=>c.toUpperCase());
  const dateLabel=value=>{const d=new Date(value);return Number.isNaN(d.getTime())?"":d.toLocaleString(undefined,{month:"short",day:"numeric",hour:"numeric",minute:"2-digit"});};
  let toastTimer;
  function toast(message){const el=$("toast");el.textContent=message;el.classList.add("visible");clearTimeout(toastTimer);toastTimer=setTimeout(()=>el.classList.remove("visible"),2600);}
  async function api(path,options={}){
    const response=await fetch(path,{...options,headers:{"Authorization":`Bearer ${token}`,"Content-Type":"application/json",...(options.headers||{})}});
    const body=await response.json().catch(()=>({}));
    if(!response.ok)throw new Error(body.message||body.error||`Request failed (${response.status})`);
    return body.data;
  }
  function renderTickets(){
    $("ticketCount").textContent=`${state.tickets.length}${state.cursor?"+":""} request${state.tickets.length===1?"":"s"}`;
    $("ticketList").innerHTML=state.tickets.length?state.tickets.map(t=>`<button type="button" class="ticket-item ${state.selected===t.ticketId?"selected":""}" data-ticket="${esc(t.ticketId)}"><div class="ticket-top"><span class="ticket-number">#${esc(t.ticketNumber)}</span><span class="status-pill status-${esc(t.status)}">${esc(statusLabel(t.status))}</span></div><div class="ticket-title">${esc(t.subject)}</div><div class="ticket-preview">${esc(t.latestMessage||"No messages yet")}</div><div class="ticket-date">${esc(dateLabel(t.lastActivityAt))}</div></button>`).join(""):'<div class="empty-conversation"><h3>No requests yet</h3><p>Your support requests will appear here when you contact our team.</p></div>';
    $("loadMore").hidden=!state.cursor;
  }
  function renderMessages(){
    const list=$("messageList");
    if(!state.messages.length){list.innerHTML='<div class="empty-conversation"><h3>Start the conversation</h3><p>Send a message below and our support team will see it.</p></div>';return;}
    list.innerHTML=state.messages.map(m=>{const mine=m.senderPrincipalId===bootstrap.principalId;const author=mine?"You":m.senderType==="agent"?"Support team":"You";return `<article class="message ${mine?"mine":""}"><span class="message-author">${esc(author)}</span><div class="message-bubble">${esc(m.content)}</div><span class="message-time">${esc(dateLabel(m.createdAt))}</span></article>`;}).join("");
    list.scrollTop=list.scrollHeight;
  }
  async function refreshMessages(){
    const page=await api(`/v1/conversations/${encodeURIComponent(state.ticket.humanConversationId)}/messages?after=0&limit=100`);
    state.messages=page.messages||[];renderMessages();
  }
  async function openTicket(id){
    state.selected=id;renderTickets();$("emptyConversation").hidden=true;$("conversationView").hidden=false;$("ticketSubject").textContent="Loading request…";$("ticketMeta").textContent="";$("messageList").innerHTML="";
    try{
      const ticket=await api(`/v1/tickets/${encodeURIComponent(id)}`);state.ticket=ticket;
      $("ticketSubject").textContent=ticket.subject;$("ticketMeta").textContent=`#${ticket.ticketNumber} · Opened ${dateLabel(ticket.createdAt)}`;
      $("ticketStatus").textContent=statusLabel(ticket.status);$("ticketStatus").className=`status-pill status-${ticket.status}`;
      const concern=$("initialConcern");concern.hidden=!ticket.initialConcern;concern.textContent=ticket.initialConcern||"";
      if(!ticket.humanConversationId){state.messages=[];$("messageList").innerHTML='<div class="empty-conversation"><h3>Conversation not available</h3><p>This request does not currently have an active support conversation.</p></div>';$("replyForm").hidden=true;return;}
      $("replyForm").hidden=["closed","archived","converted"].includes(ticket.status);await refreshMessages();
    }catch(error){toast(error.message);}
  }

  function renderLiveChat(shouldStickToBottom=false){
    const chat=state.liveChat;
    $("liveChatBadge").textContent=chat?statusLabel(chat.status):"Not started";
    $("liveChatBadge").className="status-pill "+(chat&&chat.status==="accepted"?"status-active":"");
    $("liveChatStatus").textContent=!chat?"Connect with a support agent in real time.":chat.status==="waiting"?"Your request is in the queue. We are finding an available agent.":chat.status==="accepted"?"Connected with "+(chat.assignedAgentName||"a support agent")+". Send a message below.":"This chat has ended. You can review the conversation here.";
    $("startLiveChat").hidden=!!chat&&chat.status!=="ended";
    $("liveChatForm").hidden=!chat||chat.status!=="accepted";
    $("endLiveChat").hidden=!chat||!["waiting","accepted"].includes(chat.status);
    const list=$("liveChatMessages");
    if(!state.liveMessages.length){list.innerHTML='<div class="chat-empty">Your conversation will appear here.</div>';return;}
    const oldHeight=list.scrollHeight, oldTop=list.scrollTop;
    list.innerHTML=state.liveMessages.map(m=>{const mine=m.senderPrincipalId===bootstrap.principalId;return '<article class="chat-message '+(mine?'mine':'')+'"><span class="message-author">'+(mine?'You':'Support team')+'</span><div class="message-bubble">'+esc(m.content)+'</div><span class="message-time">'+esc(dateLabel(m.createdAt))+'</span></article>';}).join("");
    if(shouldStickToBottom) list.scrollTop=list.scrollHeight;
    else list.scrollTop=oldTop + Math.max(0,list.scrollHeight-oldHeight);
  }
  async function refreshLiveChat(){
    if(state.liveRefreshing)return;
    state.liveRefreshing=true;
    try{
      const current=await api("/v1/live-chats/current");
      const previousChatId=state.liveChat?.liveChatId||null;
      const nextChatId=current?.liveChatId||null;
      if(previousChatId!==nextChatId){state.liveMessages=[];state.liveAfterSequence=0;}
      const previousStatus=state.liveChat?.status||null;
      state.liveChat=current||null;
      let added=false;
      if(state.liveChat){
        const list=$("liveChatMessages");
        const wasNearBottom=list.scrollHeight-list.scrollTop-list.clientHeight<80;
        const page=await api("/v1/conversations/"+encodeURIComponent(state.liveChat.conversationId)+"/messages?after="+state.liveAfterSequence+"&limit=100");
        const known=new Set(state.liveMessages.map(m=>m.messageId));
        const incoming=(page.messages||[]).filter(m=>!known.has(m.messageId));
        if(incoming.length){state.liveMessages.push(...incoming);added=true;}
        if(page.nextAfterSequence!==null&&page.nextAfterSequence!==undefined){
          state.liveAfterSequence=Math.max(state.liveAfterSequence,Number(page.nextAfterSequence)||0);
        }
        renderLiveChat(added&&wasNearBottom);
      }else{
        state.liveMessages=[];state.liveAfterSequence=0;renderLiveChat(false);
      }
      if(previousStatus!==state.liveChat?.status) renderLiveChat(false);
    }finally{state.liveRefreshing=false;}
  }
  async function startLiveChat(){
    if(state.liveStarting)return;
    state.liveStarting=true;$("startLiveChat").disabled=true;
    try{
      const created=await api("/v1/live-chats",{method:"POST",headers:{"Idempotency-Key":(state.liveCreateKey||(state.liveCreateKey=crypto.randomUUID()))},body:JSON.stringify({subject:"Live chat"})});
      state.liveCreateKey=null;state.liveChat=created;state.liveMessages=[];state.liveAfterSequence=0;await refreshLiveChat();
      toast(state.liveChat.status==="accepted"?"You are connected to support":"Your chat request is in the queue");
    }finally{state.liveStarting=false;$("startLiveChat").disabled=false;}
  }
  $("startLiveChat").addEventListener("click",()=>startLiveChat().catch(e=>toast(e.message)));
  let pendingLiveMessageAttempt=null;
  $("liveChatForm").addEventListener("submit",async event=>{
    event.preventDefault();
    if(state.liveSending||state.liveChat?.status!=="accepted")return;
    const input=$("liveChatInput"),content=input.value.trim();
    if(!content)return;
    const conversationId=state.liveChat.conversationId;
    const sameAttempt=pendingLiveMessageAttempt&&pendingLiveMessageAttempt.conversationId===conversationId&&pendingLiveMessageAttempt.content===content;
    if(!sameAttempt)pendingLiveMessageAttempt={conversationId,content,key:crypto.randomUUID()};
    const attempt=pendingLiveMessageAttempt;
    state.liveSending=true;$("liveChatSend").disabled=true;
    try{
      await api("/v1/conversations/"+encodeURIComponent(conversationId)+"/messages",{
        method:"POST",
        headers:{"Idempotency-Key":attempt.key},
        body:JSON.stringify({content})
      });
      if(pendingLiveMessageAttempt===attempt)pendingLiveMessageAttempt=null;
      if(state.liveChat?.conversationId!==conversationId)return;
      input.value="";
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

  async function loadTickets(append=false){
    const query=new URLSearchParams({limit:"25"});if(append&&state.cursor){query.set("before",state.cursor.before);query.set("beforeId",state.cursor.beforeId);}
    const page=await api(`/v1/tickets?${query.toString()}`);state.tickets=append?state.tickets.concat(page.items||[]):page.items||[];state.cursor=page.nextCursor||null;renderTickets();
  }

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
      const fingerprint=JSON.stringify({subject,initialConcern,priority:"normal"});
      if(!state.ticketCreateKey||state.ticketCreateFingerprint!==fingerprint){
        state.ticketCreateKey=crypto.randomUUID?crypto.randomUUID():("ticket-"+Date.now()+"-"+Math.random().toString(36).slice(2)+"-"+Math.random().toString(36).slice(2));
        state.ticketCreateFingerprint=fingerprint;
      }
      const created=await api("/v1/tickets",{method:"POST",headers:{"Idempotency-Key":state.ticketCreateKey},body:fingerprint});
      state.ticketCreateKey=null;state.ticketCreateFingerprint=null;
      $("createTicketForm").reset();
      await loadTickets();
      if(created?.ticketId) await openTicket(created.ticketId);
      else if(state.tickets[0]) await openTicket(state.tickets[0].ticketId);
      toast(created?.created===false?"This ticket was already submitted.":"Support ticket created.");
      $("createTicketPanel").scrollIntoView({behavior:"smooth",block:"start"});
    }catch(error){toast(error.message||"Unable to create your ticket. Please try again.");}
    finally{state.creatingTicket=false;button.disabled=false;button.innerHTML='Submit ticket <span>↗</span>';}
  });
  $("ticketList").addEventListener("click",event=>{const button=event.target.closest("[data-ticket]");if(button)openTicket(button.dataset.ticket);});
  $("refreshButton").addEventListener("click",()=>loadTickets().then(()=>toast("Requests refreshed")).catch(e=>toast(e.message)));
  $("loadMore").addEventListener("click",()=>loadTickets(true).catch(e=>toast(e.message)));
  $("replyForm").addEventListener("submit",async event=>{
    event.preventDefault();if(state.sending||!state.ticket?.humanConversationId)return;
    const input=$("replyInput"),content=input.value.trim();if(!content)return;
    state.sending=true;$("sendButton").disabled=true;
    try{
      await api(`/v1/conversations/${encodeURIComponent(state.ticket.humanConversationId)}/messages`,{method:"POST",headers:{"Idempotency-Key":crypto.randomUUID()},body:JSON.stringify({content})});
      input.value="";await refreshMessages();await loadTickets();toast("Message sent");
    }catch(error){toast(error.message);}finally{state.sending=false;$("sendButton").disabled=false;}
  });
  if(!token){$("authNotice").hidden=false;return;}
  const realtime = window.HCRealtime?.connect({
    sessionToken: token,
    principalId: bootstrap.principalId,
    onEvent: () => {
      if (!document.hidden) {
        refreshLiveChat().catch(() => {});
        if (state.ticket?.humanConversationId) refreshMessages().catch(() => {});
      }
    }
  });
  window.addEventListener("pagehide", () => realtime?.close(), { once: true });
  $("authNotice").hidden=true;$("portal").hidden=false;
  $("liveChatPanel").hidden=false;
  loadTickets().then(async()=>{if(state.tickets.length)openTicket(state.tickets[0].ticketId);await refreshLiveChat();setInterval(()=>{if(!document.hidden)refreshLiveChat().catch(()=>{});},4000);document.addEventListener("visibilitychange",()=>{if(!document.hidden)refreshLiveChat().catch(()=>{});});}).catch(error=>{
    $("portal").hidden=true;$("authNotice").hidden=false;$("authNotice").querySelector("strong").textContent="Unable to load support history";$("authNotice").querySelector("p").textContent=error.message;
  });
})();
