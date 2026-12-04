(() => {
  "use strict";
  const bootstrap = window.__HC_BOOTSTRAP__ || {};
  const token = typeof bootstrap.sessionToken === "string" ? bootstrap.sessionToken : "";
  const state = { tickets: [], cursor: null, selected: null, ticket: null, messages: [], sending: false };
  const $ = (id) => document.getElementById(id);
  const esc = (value) => String(value ?? "").replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
  const statusLabel = s => String(s || "open").replaceAll("_"," ").replace(/\b\w/g,c=>c.toUpperCase());
  const dateLabel = value => { const d=new Date(value); return Number.isNaN(d.getTime())?"":d.toLocaleString(undefined,{month:"short",day:"numeric",hour:"numeric",minute:"2-digit"}); };
  let toastTimer;
  function toast(message){const el=$("toast");el.textContent=message;el.classList.add("visible");clearTimeout(toastTimer);toastTimer=setTimeout(()=>el.classList.remove("visible"),2600);}
  async function api(path,options={}) {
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
  async function openTicket(id){
    state.selected=id;renderTickets();$("emptyConversation").hidden=true;$("conversationView").hidden=false;$("ticketSubject").textContent="Loading request…";$("ticketMeta").textContent="";$("messageList").innerHTML="";
    try{
      const ticket=await api(`/v1/tickets/${encodeURIComponent(id)}`);state.ticket=ticket;
      $("ticketSubject").textContent=ticket.subject;$("ticketMeta").textContent=`#${ticket.ticketNumber} · Opened ${dateLabel(ticket.createdAt)}`;
      $("ticketStatus").textContent=statusLabel(ticket.status);$("ticketStatus").className=`status-pill status-${ticket.status}`;
      const concern=$("initialConcern");concern.hidden=!ticket.initialConcern;concern.textContent=ticket.initialConcern||"";
      if(!ticket.humanConversationId){state.messages=[];$("messageList").innerHTML='<div class="empty-conversation"><h3>Conversation not available</h3><p>This request does not currently have an active support conversation.</p></div>';$("replyForm").hidden=true;return;}
      $("replyForm").hidden=["closed","archived","converted"].includes(ticket.status);
      const page=await api(`/v1/conversations/${encodeURIComponent(ticket.humanConversationId)}/messages?after=0&limit=100`);state.messages=page.messages||[];renderMessages();
    }catch(error){toast(error.message);}
  }
  async function loadTickets(append=false){
    const query=new URLSearchParams({limit:"25"});if(append&&state.cursor){query.set("before",state.cursor.before);query.set("beforeId",state.cursor.beforeId);}
    const page=await api(`/v1/tickets?${query.toString()}`);state.tickets=append?state.tickets.concat(page.items||[]):page.items||[];state.cursor=page.nextCursor||null;renderTickets();
  }
  $("ticketList").addEventListener("click",event=>{const button=event.target.closest("[data-ticket]");if(button)openTicket(button.dataset.ticket);});
  $("refreshButton").addEventListener("click",()=>loadTickets().then(()=>toast("Requests refreshed")).catch(e=>toast(e.message)));
  $("loadMore").addEventListener("click",()=>loadTickets(true).catch(e=>toast(e.message)));
  $("replyForm").addEventListener("submit",async event=>{
    event.preventDefault();if(state.sending||!state.ticket?.humanConversationId)return;
    const input=$("replyInput"),content=input.value.trim();if(!content)return;
    state.sending=true;$("sendButton").disabled=true;
    try{
      const saved=await api(`/v1/conversations/${encodeURIComponent(state.ticket.humanConversationId)}/messages`,{method:"POST",headers:{"Idempotency-Key":crypto.randomUUID()},body:JSON.stringify({content})});
      state.messages.push(saved);input.value="";renderMessages();await loadTickets();toast("Message sent");
    }catch(error){toast(error.message);}finally{state.sending=false;$("sendButton").disabled=false;}
  });
  if(!token){$("authNotice").hidden=false;return;}
  $("authNotice").hidden=true;$("portal").hidden=false;
  loadTickets().then(()=>{if(state.tickets.length)openTicket(state.tickets[0].ticketId);}).catch(error=>{
    $("portal").hidden=true;$("authNotice").hidden=false;$("authNotice").querySelector("strong").textContent="Unable to load support history";$("authNotice").querySelector("p").textContent=error.message;
  });
})();
