(() => {
  "use strict";
  const boot = window.__HC_AGENT_BOOTSTRAP__ || window.__HC_BOOTSTRAP__ || {};
  const $ = id => document.getElementById(id);
  const state = {
    mailboxes: [], mailboxId: "", folder: "inbox", query: "",
    threads: [], selectedThreadId: null, selected: null,
    elevated: (boot.roles || []).some(role => role === "supervisor" || role === "admin"),
    isAdmin: (boot.roles || []).includes("admin"),
    listBusy: false, detailBusy: false, sending: false, searchTimer: null, refreshQueued: false,
    pendingReply: null, pendingCompose: null, sendingCompose: false, refreshTimer: null,
  };
  const byId = new Map();
  const text = value => String(value == null ? "" : value);
  const dateLabel = value => {
    if (!value) return "";
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return "";
    const now = new Date();
    const sameDay = date.toDateString() === now.toDateString();
    return sameDay
      ? date.toLocaleTimeString(undefined, {hour:"numeric",minute:"2-digit"})
      : date.toLocaleDateString(undefined,{month:"short",day:"numeric"});
  };
  const fullDate = value => {
    if (!value) return "";
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? "" : date.toLocaleString(undefined,{month:"short",day:"numeric",year:"numeric",hour:"numeric",minute:"2-digit"});
  };
  function element(tag, className, value) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (value !== undefined) node.textContent = text(value);
    return node;
  }
  function notice(message, kind = "info") {
    const node = $("mailNotice");
    if (!node) return;
    node.hidden = !message;
    node.className = "transport-note" + (kind === "error" ? " error" : "");
    node.textContent = "";
    if (!message) return;
    const strong = element("strong", "", kind === "error" ? "Problem: " : "HelpCenter Mail: ");
    const body = element("span", "", message);
    node.append(strong, body);
  }
  async function api(path, options) {
    const opts = options || {};
    const response = await fetch(path, {
      ...opts,
      credentials: "same-origin",
      cache: "no-store",
      headers: { Accept:"application/json", ...(opts.body ? {"Content-Type":"application/json"} : {}), ...(opts.headers || {}) },
    });
    const payload = await response.json().catch(() => ({}));
    if (response.status === 401) {
      window.dispatchEvent(new Event("hc:session-expired"));
      throw new Error("Your staff session has expired. Sign in again.");
    }
    if (!response.ok) throw new Error(payload.message || payload.error || "The email request could not be completed.");
    return payload.data;
  }
  function currentMailbox() {
    return state.mailboxes.find(mailbox => mailbox.mailboxId === state.mailboxId) || null;
  }
  function renderMailboxPicker() {
    const select = $("mailMailbox");
    select.replaceChildren();
    if (!state.mailboxes.length) {
      select.append(element("option", "", "No shared mailboxes"));
      select.disabled = true;
      $("mailMailboxList").replaceChildren(element("span","mailbox-empty","No shared mailbox configured."));
      $("mailboxSetupHint").hidden = !state.isAdmin;
      $("mailCompose").disabled = true;
      $("mailComposeTop").disabled = true;
      $("mailList").replaceChildren();
      $("mailEmpty").hidden = false;
      $("mailCount").textContent = "No mailboxes";
      notice(state.isAdmin
        ? "Add a shared mailbox, then configure its Cloudflare Email Routing rule."
        : "No shared mailbox is configured yet. Ask an administrator to add the customer support address.");
      return;
    }
    select.disabled = false;
    $("mailCompose").disabled = false;
    $("mailComposeTop").disabled = false;
    $("mailboxSetupHint").hidden = true;
    const sidebar = $("mailMailboxList");
    sidebar.replaceChildren();
    for (const mailbox of state.mailboxes) {
      const option = element("option", "", mailbox.displayName + " · " + mailbox.emailAddress);
      option.value = mailbox.mailboxId;
      select.append(option);
      const button = element("button", mailbox.mailboxId === state.mailboxId ? "active" : "");
      button.type = "button";
      button.dataset.mailbox = mailbox.mailboxId;
      button.append(element("span","mailbox-dot"),element("span","",mailbox.displayName));
      button.title = mailbox.emailAddress;
      sidebar.append(button);
    }
    select.value = state.mailboxId;
    $("mailCount").textContent = currentMailbox()?.emailAddress || "Shared mailbox";
  }
  function renderFolders() {
    document.querySelectorAll("[data-folder]").forEach(button => {
      button.classList.toggle("active", button.dataset.folder === state.folder);
    });
    $("mailUnassignedFolder").hidden = !state.elevated;
  }
  function renderList() {
    const list = $("mailList");
    list.replaceChildren();
    $("mailEmpty").hidden = state.threads.length > 0;
    $("mailListView").hidden = Boolean(state.selectedThreadId);
    $("mailDetailView").hidden = !state.selectedThreadId;
    for (const thread of state.threads) {
      const row = element("button", "mail-row" + (thread.unread ? " unread" : ""));
      row.type = "button";
      row.dataset.threadId = thread.threadId;
      const sender = element("span","mail-row-sender",
        state.folder === "sent" ? "To: " + thread.requesterEmail : (thread.requesterName || thread.requesterEmail));
      const subject = element("span","mail-row-subject");
      subject.append(element("span","",thread.subject || "(no subject)"));
      subject.append(element("span","mail-row-preview"," — " + (thread.lastMessagePreview || "")));
      if (Number(thread.messageCount) > 1) subject.append(element("span","mail-row-count",String(thread.messageCount)));
      const date = element("time","mail-row-date",dateLabel(thread.lastMessageAt));
      date.dateTime = thread.lastMessageAt;
      row.append(sender,subject,date);
      row.addEventListener("click",() => openThread(thread.threadId));
      list.append(row);
    }
  }
  function renderMailboxDetail(detail) {
    const thread = detail.thread;
    const sameThread = state.selected?.thread?.threadId === thread.threadId;
    const draft = sameThread ? $("mailReplyContent").value : "";
    state.selected = detail;
    $("mailThreadSubject").textContent = thread.subject || "(no subject)";
    $("mailRequester").textContent = (thread.requesterName ? thread.requesterName + " · " : "") + thread.requesterEmail;
    $("mailMailboxAddress").textContent = currentMailbox()?.emailAddress || "";
    $("mailThreadStatus").textContent = thread.status === "closed" ? "Closed" : "Open";
    $("mailMessages").replaceChildren();
    for (const message of detail.messages) {
      const card = element("article","mail-message " + (message.direction === "outbound" ? "outbound" : "inbound"));
      const head = element("div","mail-message-head");
      const sender = element("strong","",message.senderName ? message.senderName + " <" + message.senderEmail + ">" : message.senderEmail);
      const date = element("time","",fullDate(message.createdAt));
      date.dateTime = message.createdAt;
      head.append(sender,date);
      const body = element("div","mail-message-body",message.textBody || "(This message contains no plain-text body.)");
      card.append(head,body);
      const attachments = (message.attachments || []);
      if (attachments.length) {
        const strip = element("div","mail-attachments");
        for (const attachment of attachments) {
          if (attachment.scanStatus === "clean") {
            const link = element("a","",attachment.fileName + " · " + formatBytes(attachment.byteSize));
            link.href = "/v1/agent/emails/" + encodeURIComponent(thread.threadId) + "/attachments/" + encodeURIComponent(attachment.attachmentId);
            link.rel = "noopener";
            strip.append(link);
          } else {
            strip.append(element("span","mail-attachment-state",
              attachment.fileName + (attachment.scanStatus === "rejected" ? " · blocked by security scan" : " · security scan pending")));
          }
        }
        card.append(strip);
      }
      $("mailMessages").append(card);
    }
    const assigned = thread.assignedAgentPrincipalId || "";
    $("mailClaim").hidden = Boolean(assigned) || thread.status !== "open";
    $("mailClaim").textContent = "Assign to me";
    $("mailAssignWrap").hidden = !state.elevated || thread.status !== "open";
    $("mailReplyForm").hidden = thread.status !== "open";
    $("mailReplyContent").value = draft;
    $("mailReplyStatus").textContent = "Replies are sent from " + (currentMailbox()?.emailAddress || "the shared mailbox") + ".";
    if (state.elevated && thread.status === "open") loadAssignmentOptions(assigned, thread.threadId).catch(() => {});
    else $("mailAssignWrap").hidden = true;
  }
  function formatBytes(value) {
    const size = Number(value) || 0;
    return size < 1024 ? size + " B" : size < 1024*1024 ? Math.round(size/1024) + " KB" : (size/1024/1024).toFixed(1) + " MB";
  }
  async function loadAssignmentOptions(selectedId, threadId) {
    const select = $("mailAssignee");
    const data = await api("/v1/admin/agents/presence");
    if (threadId && state.selectedThreadId !== threadId) return;
    select.replaceChildren();
    const unassigned = element("option","","Unassigned");
    unassigned.value = "";
    select.append(unassigned);
    for (const agent of (data.items || [])) {
      const option = element("option","",agent.displayName + " · " + (agent.effectiveAvailable ? "Available" : "Unavailable"));
      option.value = agent.principalId;
      select.append(option);
    }
    select.value = selectedId || "";
  }
  async function loadMailboxes() {
    const data = await api("/v1/agent/email-mailboxes");
    state.mailboxes = Array.isArray(data.items) ? data.items : [];
    if (!state.mailboxId || !state.mailboxes.some(item => item.mailboxId === state.mailboxId)) {
      state.mailboxId = state.mailboxes[0]?.mailboxId || "";
    }
    renderMailboxPicker();
    await loadThreads();
  }
  async function loadThreads(options) {
    if (state.listBusy) { state.refreshQueued = true; return; }
    state.listBusy = true;
    $("mailRefresh").disabled = true;
    $("mailList").setAttribute("aria-busy","true");
    try {
      if (!state.mailboxes.length) {
        $("mailEmpty").hidden = false;
        $("mailList").replaceChildren();
        return;
      }
      const query = new URLSearchParams({ folder:state.folder, limit:"50" });
      if (state.mailboxId) query.set("mailboxId",state.mailboxId);
      if (state.query) query.set("q",state.query);
      const data = await api("/v1/agent/emails?" + query.toString());
      state.threads = Array.isArray(data.items) ? data.items : [];
      renderFolders();
      renderList();
      if (state.selectedThreadId && !(options && options.keepDetail)) {
        state.selectedThreadId = null;
        $("mailDetailView").hidden = true;
        $("mailListView").hidden = false;
      }
      if (state.selectedThreadId) {
        const row = state.threads.find(item => item.threadId === state.selectedThreadId);
        if (!row && !state.elevated) {
          state.selectedThreadId = null;
          $("mailDetailView").hidden = true;
          $("mailListView").hidden = false;
        }
      }
      $("mailCount").textContent = state.threads.length + (state.threads.length === 1 ? " conversation" : " conversations");
      notice("");
    } catch (error) {
      notice(error.message || "The mailbox could not be loaded.", "error");
    } finally {
      state.listBusy = false;
      $("mailRefresh").disabled = false;
      $("mailList").removeAttribute("aria-busy");
      if (state.refreshQueued) { state.refreshQueued = false; queueMicrotask(() => loadThreads({keepDetail:true}).catch(() => {})); }
    }
  }
  async function openThread(threadId) {
    state.selectedThreadId = threadId;
    $("mailListView").hidden = true;
    $("mailDetailView").hidden = false;
    $("mailThreadSubject").textContent = "Loading conversation…";
    $("mailMessages").replaceChildren();
    $("mailReplyForm").hidden = true;
    try {
      const detail = await api("/v1/agent/emails/" + encodeURIComponent(threadId));
      if (state.selectedThreadId !== threadId) return;
      renderMailboxDetail(detail);
      await api("/v1/agent/emails/" + encodeURIComponent(threadId) + "/read",{method:"POST",body:"{}"});
      const row = state.threads.find(item => item.threadId === threadId);
      if (row) row.unread = false;
      renderList();
    } catch (error) {
      notice(error.message || "This email conversation could not be opened.","error");
      state.selectedThreadId = null;
      $("mailDetailView").hidden = true;
      $("mailListView").hidden = false;
    }
  }
  async function refreshSelectedThread() {
    if (!state.selectedThreadId || state.detailBusy) return;
    const id = state.selectedThreadId;
    state.detailBusy = true;
    const list = $("mailMessages");
    const oldTop = list.scrollTop;
    const oldHeight = list.scrollHeight;
    try {
      const detail = await api("/v1/agent/emails/" + encodeURIComponent(id));
      if (state.selectedThreadId !== id) return;
      renderMailboxDetail(detail);
      list.scrollTop = oldTop + Math.max(0, list.scrollHeight - oldHeight);
    } catch (error) {
      notice(error.message || "The conversation could not be refreshed.","error");
    } finally {
      state.detailBusy = false;
    }
  }
  async function claimThread() {
    if (!state.selectedThreadId) return;
    $("mailClaim").disabled = true;
    try {
      await api("/v1/agent/emails/" + encodeURIComponent(state.selectedThreadId) + "/assignment",{
        method:"POST",body:JSON.stringify({agentPrincipalId:boot.principalId}),
      });
      await refreshSelectedThread();
      await loadThreads({keepDetail:true});
    } catch(error) {
      notice(error.message || "The email could not be assigned.","error");
    } finally {
      $("mailClaim").disabled = false;
    }
  }
  async function changeAssignment() {
    if (!state.selectedThreadId) return;
    const value = $("mailAssignee").value || null;
    $("mailAssignee").disabled = true;
    try {
      await api("/v1/agent/emails/" + encodeURIComponent(state.selectedThreadId) + "/assignment",{
        method:"POST",body:JSON.stringify({agentPrincipalId:value}),
      });
      await refreshSelectedThread();
      await loadThreads({keepDetail:true});
    } catch(error) {
      notice(error.message || "The email assignment could not be updated.","error");
    } finally {
      $("mailAssignee").disabled = false;
    }
  }
  async function sendReply(event) {
    event.preventDefault();
    if (!state.selectedThreadId || state.sending) return;
    const content = $("mailReplyContent").value.trim();
    if (!content) return;
    state.sending = true;
    $("mailSendReply").disabled = true;
    $("mailReplyStatus").textContent = "Sending…";
    const threadId = state.selectedThreadId;
    try {
      if (!state.pendingReply || state.pendingReply.threadId !== threadId || state.pendingReply.content !== content) {
        state.pendingReply = {threadId,content,clientMessageId:crypto.randomUUID()};
      }
      const attempt = state.pendingReply;
      const result = await api("/v1/agent/emails/" + encodeURIComponent(threadId) + "/reply",{
        method:"POST",
        headers:{"Idempotency-Key":attempt.clientMessageId},
        body:JSON.stringify({content,clientMessageId:attempt.clientMessageId}),
      });
      if (state.selectedThreadId !== threadId) return;
      $("mailReplyContent").value = "";
      state.pendingReply = null;
      $("mailReplyStatus").textContent = result.status === "sent" ? "Reply accepted by SMTP2GO." : "Reply saved.";
      await refreshSelectedThread();
      await loadThreads({keepDetail:true});
    } catch(error) {
      $("mailReplyStatus").textContent = error.message || "Reply could not be sent.";
      notice(error.message || "The reply could not be sent.","error");
      await refreshSelectedThread();
      await loadThreads({keepDetail:true});
    } finally {
      state.sending = false;
      $("mailSendReply").disabled = false;
    }
  }

  function splitRecipientInput(value) {
    return String(value || "").split(/[;,\\n]+/).map(address=>address.trim()).filter(Boolean);
  }
  function openCompose() {
    if (!state.mailboxId || state.sendingCompose) return;
    const mailbox=currentMailbox();
    $("mailComposeFrom").textContent=(mailbox?.displayName||"Shared mailbox")+" <"+(mailbox?.emailAddress||"")+">";
    $("mailComposeStatus").textContent="";
    $("mailComposeDialog").hidden=false;
    $("mailComposeTo").focus();
  }
  function closeCompose() {
    if (!state.sendingCompose) $("mailComposeDialog").hidden=true;
  }
  async function sendCompose(event) {
    event.preventDefault();
    if (!state.mailboxId || state.sendingCompose) return;
    const to=splitRecipientInput($("mailComposeTo").value);
    const cc=splitRecipientInput($("mailComposeCc").value);
    const subject=$("mailComposeSubject").value.trim();
    const content=$("mailComposeContent").value.trim();
    if (!to.length || !subject || !content) {
      $("mailComposeStatus").textContent="Add at least one recipient, a subject and a message.";
      return;
    }
    const payload={mailboxId:state.mailboxId,to,cc,subject,content};
    const signature=JSON.stringify(payload);
    if (!state.pendingCompose || state.pendingCompose.signature!==signature) {
      state.pendingCompose={...payload,signature,clientMessageId:crypto.randomUUID()};
    }
    const attempt=state.pendingCompose;
    state.sendingCompose=true;
    $("mailComposeSend").disabled=true;
    $("mailComposeStatus").textContent="Sending from "+(currentMailbox()?.emailAddress||"shared mailbox")+"…";
    try {
      const result=await api("/v1/agent/emails/compose",{
        method:"POST",headers:{"Idempotency-Key":attempt.clientMessageId},
        body:JSON.stringify({
          mailboxId:attempt.mailboxId,to:attempt.to,cc:attempt.cc,subject:attempt.subject,
          content:attempt.content,clientMessageId:attempt.clientMessageId,
        }),
      });
      state.pendingCompose=null;
      $("mailComposeForm").reset();
      $("mailComposeDialog").hidden=true;
      state.folder="sent";
      renderFolders();
      backToList();
      await loadThreads();
      notice("Email accepted by SMTP2GO.");
      if (result.threadId) await openThread(result.threadId);
    } catch(error) {
      $("mailComposeStatus").textContent=error.message||"The email could not be sent.";
      notice(error.message||"The email could not be sent.","error");
    } finally {
      state.sendingCompose=false;
      $("mailComposeSend").disabled=false;
    }
  }

  async function createMailbox(event) {
    event.preventDefault();
    if (!state.isAdmin) return;
    const submit = $("mailboxFormSubmit");
    submit.disabled = true;
    $("mailboxFormStatus").textContent = "Saving…";
    try {
      const result = await api("/v1/admin/email-mailboxes",{
        method:"POST",
        body:JSON.stringify({
          emailAddress:$("mailboxEmailAddress").value.trim(),
          displayName:$("mailboxDisplayName").value.trim(),
          assignmentMode:$("mailboxAssignmentMode").value,
        }),
      });
      $("mailboxForm").reset();
      $("mailboxDialog").hidden = true;
      state.mailboxId = result.mailboxId;
      await loadMailboxes();
      notice("Mailbox saved. Configure its Cloudflare Email Routing rule before expecting inbound mail.");
    } catch(error) {
      $("mailboxFormStatus").textContent = error.message || "Mailbox could not be saved.";
    } finally {
      submit.disabled = false;
    }
  }
  function openMailboxDialog() {
    $("mailboxFormStatus").textContent = "";
    $("mailboxDialog").hidden = false;
    $("mailboxDisplayName").focus();
  }
  function closeMailboxDialog() {
    $("mailboxDialog").hidden = true;
  }
  function backToList() {
    state.selectedThreadId = null;
    state.selected = null;
    $("mailDetailView").hidden = true;
    $("mailListView").hidden = false;
    renderList();
  }
  function initialize() {
    const displayName = text(boot.displayName || boot.name || "Agent");
    $("agentProfile").textContent = displayName.trim().split(/\s+/).map(part => part[0]).join("").slice(0,2).toUpperCase() || "A";
    $("agentProfile").title = displayName;
    $("mailManageMailboxes").hidden = !state.isAdmin;
    $("mailUnassignedFolder").hidden = !state.elevated;
    $("mailRefresh").addEventListener("click",() => {
      if (state.selectedThreadId) refreshSelectedThread().catch(() => {});
      loadThreads({keepDetail:true}).catch(() => {});
    });
    $("mailMailbox").addEventListener("change",event => {
      state.mailboxId = event.target.value;
      backToList();
      renderMailboxPicker();
      loadThreads().catch(() => {});
    });
    $("mailSearch").addEventListener("input",event => {
      state.query = event.target.value.trim();
      clearTimeout(state.searchTimer);
      state.searchTimer = setTimeout(() => loadThreads().catch(() => {}),300);
    });
    $("mailFolders").addEventListener("click",event => {
      const button = event.target.closest("[data-folder]");
      if (!button) return;
      state.folder = button.dataset.folder;
      backToList();
      renderFolders();
      loadThreads().catch(() => {});
    });
    $("mailMailboxList").addEventListener("click",event => {
      const button = event.target.closest("[data-mailbox]");
      if (!button) return;
      state.mailboxId = button.dataset.mailbox;
      $("mailMailbox").value = state.mailboxId;
      backToList();
      renderMailboxPicker();
      loadThreads().catch(() => {});
    });
    $("mailBack").addEventListener("click",backToList);
    $("mailClaim").addEventListener("click",claimThread);
    $("mailAssignee").addEventListener("change",changeAssignment);
    $("mailReplyForm").addEventListener("submit",sendReply);
    $("mailCompose").addEventListener("click",openCompose);
    $("mailComposeTop").addEventListener("click",openCompose);
    $("mailComposeForm").addEventListener("submit",sendCompose);
    $("mailComposeClose").addEventListener("click",closeCompose);
    $("mailComposeCancel").addEventListener("click",closeCompose);
    $("mailComposeDialog").addEventListener("click",event=>{
      if(event.target===$("mailComposeDialog"))closeCompose();
    });
    $("mailManageMailboxes").addEventListener("click",openMailboxDialog);
    $("mailboxDialogClose").addEventListener("click",closeMailboxDialog);
    $("mailboxDialog").addEventListener("click",event => {
      if (event.target === $("mailboxDialog")) closeMailboxDialog();
    });
    $("mailboxForm").addEventListener("submit",createMailbox);
    document.addEventListener("keydown",event => {
      if (event.key === "Escape" && !$("mailComposeDialog").hidden) closeCompose();
      if (event.key === "Escape" && !$("mailboxDialog").hidden) closeMailboxDialog();
    });
    loadMailboxes().catch(error => notice(error.message || "Could not load shared mailboxes.","error"));
    window.addEventListener("focus",() => {
      if (!document.hidden) {
        loadThreads({keepDetail:true}).catch(() => {});
        refreshSelectedThread().catch(() => {});
      }
    });
    document.addEventListener("visibilitychange",() => {
      if (!document.hidden) {
        loadThreads({keepDetail:true}).catch(() => {});
        refreshSelectedThread().catch(() => {});
      }
    });
    window.addEventListener("online",() => {
      loadThreads({keepDetail:true}).catch(() => {});
      refreshSelectedThread().catch(() => {});
    });
    window.addEventListener("pageshow",() => {
      if (!document.hidden) loadThreads({keepDetail:true}).catch(() => {});
    });
    state.refreshTimer = window.setInterval(() => {
      if (!document.hidden) loadThreads({keepDetail:true}).catch(() => {});
    },30000);
    window.addEventListener("pagehide",() => {
      if (state.refreshTimer) clearInterval(state.refreshTimer);
      if (state.searchTimer) clearTimeout(state.searchTimer);
    },{once:true});
  }
  if (boot.principalId) initialize();
})();
