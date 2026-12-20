(() => {
  "use strict";
  const boot = window.__HC_BOOTSTRAP__ || {};
  const $ = id => document.getElementById(id);
  const state = {
    principalId: boot.principalId || "",
    roles: Array.isArray(boot.roles) ? boot.roles : [],
    elevated: (boot.roles || []).some(role => role === "supervisor" || role === "admin"),
    filter: "all", search: "", conversations: [], selectedId: "",
    detail: null, staff: [], mentionIds: new Set(), replyToMessageId: null,
    pendingSend: null, pendingAttachments: [], busy: false, detailBusy: false, searchTimer: null,
    refreshTimer: null, createType: "direct", highlightMessageId: null, highlightSequence: 0,
    messageSearchResults: [], messageSearchCursor: null, messageSearchBusy: false,
    thread: null, threadBusy: false,
    presenceClientId: crypto.randomUUID(), presenceQueue: Promise.resolve(),
    presenceTimer: null, typingStopTimer: null, isTyping: false, realtimeConnection: null,
    notificationSettings: {notifyMode:"all",desktopAlertsEnabled:true,soundAlertsEnabled:true},
  };
  const text = value => String(value == null ? "" : value);
  const byId = id => document.getElementById(id);
  const node = (tag, className, value) => {
    const el = document.createElement(tag);
    if (className) el.className = className;
    if (value !== undefined) el.textContent = text(value);
    return el;
  };
  const initials = value => text(value).trim().split(/\s+/).filter(Boolean).map(part => part[0]).join("").slice(0,2).toUpperCase() || "HC";
  const friendlyTime = value => {
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return "";
    const today = new Date();
    return date.toDateString() === today.toDateString()
      ? date.toLocaleTimeString(undefined,{hour:"numeric",minute:"2-digit"})
      : date.toLocaleDateString(undefined,{month:"short",day:"numeric"});
  };
  const fullTime = value => {
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? "" : date.toLocaleString(undefined,{month:"short",day:"numeric",year:"numeric",hour:"numeric",minute:"2-digit"});
  };
  async function api(path, options) {
    const opts = options || {};
    const response = await fetch(path,{
      ...opts,credentials:"same-origin",cache:"no-store",
      headers:{Accept:"application/json",...(opts.body && !(typeof FormData!=="undefined" && opts.body instanceof FormData)?{"Content-Type":"application/json"}:{}),...(opts.headers||{})},
    });
    const payload = await response.json().catch(() => ({}));
    if (response.status === 401) {
      window.dispatchEvent(new Event("hc:session-expired"));
      throw new Error("Your staff session has expired. Sign in again.");
    }
    if (!response.ok) throw new Error(payload.message || payload.error || "The Team request could not be completed.");
    return payload.data;
  }
  function publishPresence(active = true, typing = state.isTyping) {
    if (!state.principalId) return Promise.resolve();
    const payload = {
      clientId:state.presenceClientId,active,
      conversationId:active ? (state.selectedId || null) : null,
      isTyping:active && Boolean(typing) && Boolean(state.selectedId),
    };
    const request = () => api("/v1/agent/team/presence",{
      method:"POST",body:JSON.stringify(payload),
    }).catch(() => {});
    state.presenceQueue = state.presenceQueue.catch(() => {}).then(request);
    return state.presenceQueue;
  }
  function stopTyping(publish = true) {
    if (state.typingStopTimer) window.clearTimeout(state.typingStopTimer);
    state.typingStopTimer = null;
    if (state.isTyping) {
      state.isTyping = false;
      if (publish) void publishPresence(true,false);
    }
  }
  function updateTypingFromInput() {
    const hasText = Boolean($("teamMessageInput").value.trim());
    if (!state.selectedId || !hasText) {
      stopTyping();
      return;
    }
    if (!state.isTyping) {
      state.isTyping = true;
      void publishPresence(true,true);
    }
    if (state.typingStopTimer) window.clearTimeout(state.typingStopTimer);
    state.typingStopTimer = window.setTimeout(() => {
      state.typingStopTimer = null;
      if (state.isTyping) {
        state.isTyping = false;
        void publishPresence(true,false);
      }
    },2000);
  }
  function notice(message, kind = "info") {
    const el = $("teamNotice");
    el.hidden = !message;
    el.className = "team-notice" + (kind === "error" ? " error" : "");
    el.textContent = message || "";
  }
  function conversationLabel(item) {
    if (item.conversationType === "group") return item.name || "Group space";
    return item.otherMemberName || "Direct message";
  }
  function setSelectedFilter(filter) {
    state.filter = filter;
    document.querySelectorAll("[data-team-filter]").forEach(button => {
      button.classList.toggle("active", button.dataset.teamFilter === filter);
    });
    loadConversations().catch(error => notice(error.message,"error"));
  }
  function renderConversationButton(item) {
    const row = node("div","team-conversation-row");
    const button = node("button","team-conversation-item" + (state.selectedId === item.conversationId ? " active" : ""));
    button.type = "button";
    button.dataset.conversationId = item.conversationId;
    const icon = node("span","",item.conversationType === "group" ? "▦" : initials(conversationLabel(item)));
    if (item.conversationType === "direct") icon.className = "team-avatar team-side-avatar";
    const label = node("span","team-item-label",conversationLabel(item));
    button.append(icon,label);
    if (Boolean(item.isMuted)) {
      const muted = node("span","team-muted-indicator","🔕");
      muted.title = "Notifications muted for you";
      muted.setAttribute("aria-label","Notifications muted");
      button.append(muted);
    }
    if (Number(item.unreadCount) > 0) button.append(node("span","team-unread",String(item.unreadCount > 99 ? "99+" : item.unreadCount)));
    const save = node("button","team-save-conversation"+(item.isSaved ? " active" : ""),item.isSaved ? "★" : "☆");
    save.type = "button";
    save.dataset.saveConversationId = item.conversationId;
    save.title = item.isSaved ? "Remove from saved conversations" : "Save conversation";
    save.setAttribute("aria-label",save.title);
    save.setAttribute("aria-pressed",item.isSaved ? "true" : "false");
    save.addEventListener("click",async event=>{
      event.stopPropagation();
      try {
        await api("/v1/agent/team/conversations/"+encodeURIComponent(item.conversationId)+"/saved",{
          method:item.isSaved ? "DELETE" : "POST",
        });
        if (state.detail?.conversation?.conversationId === item.conversationId) {
          state.detail.conversation.isSaved = !item.isSaved;
          renderDetail();
        }
        await loadConversations();
        if (state.filter === "saved" && item.isSaved) notice("Conversation removed from Saved.");
        else notice(item.isSaved ? "Conversation removed from Saved." : "Conversation saved.");
      } catch(error) { notice(error.message || "The conversation could not be saved.","error"); }
    });
    row.append(button,save);
    return row;
  }
  function renderSidebar() {
    const direct = state.conversations.filter(item => item.conversationType === "direct");
    const groups = state.conversations.filter(item => item.conversationType === "group");
    const directList = $("teamDirectList");
    const groupList = $("teamGroupList");
    directList.replaceChildren();
    groupList.replaceChildren();
    if (!direct.length) directList.append(node("span","team-side-empty","No direct messages yet."));
    else direct.forEach(item => directList.append(renderConversationButton(item)));
    if (!groups.length) groupList.append(node("span","team-side-empty","No group spaces yet."));
    else groups.forEach(item => groupList.append(renderConversationButton(item)));
    const unread = state.conversations.reduce((sum,item) => sum + Number(item.unreadCount || 0),0);
    $("teamUnreadCount").textContent = "Unread " + unread;
  }
  function setView() {
    const selected = Boolean(state.selectedId && state.detail);
    $("teamHomeView").hidden = selected;
    $("teamConversationView").hidden = !selected;
    $("teamBackToList").hidden = !selected;
    $("teamMembersButton").hidden = !selected;
    $("teamSaveConversationButton").hidden = !selected;
    $("teamMuteControls").hidden = !selected;
    $("teamSidebarToggle").hidden = selected;
  }
  function renderHome() {
    state.selectedId = "";
    stopTyping(false);
    void publishPresence(true,false);
    state.detail = null;
    $("teamHeading").textContent = "Team conversations";
    $("teamSubheading").textContent = "Internal communication between HelpCenter staff";
    setView();
  }
  function renderMessages(keepPosition = false) {
    const detail = state.detail;
    if (!detail) return;
    const list = $("teamConversationMessages");
    const wasNearBottom = list.scrollHeight - list.scrollTop - list.clientHeight < 100;
    const oldTop = list.scrollTop;
    const memberMap = new Map(detail.members.map(member => [member.principalId,member.displayName]));
    list.replaceChildren();
    for (const message of detail.messages) {
      const card = node("article","team-message" + (message.messageId === state.highlightMessageId ? " search-highlight" : ""));
      card.dataset.messageId = message.messageId;
      const avatar = node("span","team-avatar",initials(message.senderName));
      const content = node("div","team-message-content");
      const meta = node("div","team-message-meta");
      const name = node("strong","",message.senderName);
      const time = node("time","",friendlyTime(message.createdAt));
      time.dateTime = message.createdAt;
      time.title = fullTime(message.createdAt);
      meta.append(name,time);
      const body = node("div","team-message-body",message.body);
      content.append(meta);
      if (message.replyContext) {
        const quoted = node("button","team-reply-context");
        quoted.type = "button";
        quoted.title = "Jump to the original message";
        quoted.append(
          node("strong","","↳ "+message.replyContext.senderName),
          node("span","",message.replyContext.body),
        );
        quoted.addEventListener("click",()=>openConversation(state.selectedId,{
          aroundSequence:Number(message.replyContext.sequence),
          highlightMessageId:message.replyContext.messageId,
        }));
        content.append(quoted);
      }
      content.append(body);
      if (message.mentions?.length) {
        const chips = node("div","team-message-mentions");
        message.mentions.forEach(id => chips.append(node("span","team-mention-chip","@"+(memberMap.get(id)||"colleague"))));
        content.append(chips);
      }
      const actions = node("div","team-message-actions");
      const reply = node("button","","Reply");
      reply.type = "button";
      reply.addEventListener("click",() => {
        state.replyToMessageId = message.messageId;
        $("teamReplyText").textContent = "Replying to " + message.senderName + ": " + message.body.slice(0,100);
        $("teamReplyBanner").hidden = false;
        $("teamMessageInput").focus();
      });
      actions.append(reply);
      if (Number(message.replyCount) > 0) {
        const replies = node("button","team-reply-count",Number(message.replyCount)+" "+(Number(message.replyCount)===1?"reply":"replies"));
        replies.type = "button";
        replies.setAttribute("aria-label","View "+message.replyCount+" replies");
        replies.addEventListener("click",()=>openThread(message.messageId));
        actions.append(replies);
      }
      const pin = node("button","team-message-pin"+(message.isPinned ? " active" : ""),message.isPinned ? "Unpin" : "Pin");
      pin.type = "button";
      pin.title = message.isPinned ? "Remove this message from the pinned list" : "Pin this message for conversation members";
      pin.addEventListener("click",async()=>{
        try {
          await api("/v1/agent/team/messages/"+encodeURIComponent(message.messageId)+"/pin",{
            method:message.isPinned ? "DELETE" : "POST",
          });
          state.highlightMessageId = null;
          await refreshCurrentConversation();
          notice(message.isPinned ? "Message unpinned." : "Message pinned.");
        } catch(error) { notice(error.message || "The pin could not be updated.","error"); }
      });
      actions.append(pin);
      const authoredByMe = message.senderPrincipalId === state.principalId;
      const ageMs = Date.now() - new Date(message.createdAt).getTime();
      const canChange = authoredByMe && Number.isFinite(ageMs) && ageMs >= 0 && ageMs <= 15 * 60 * 1000;
      if (canChange) {
        const edit = node("button","","Edit");
        edit.type = "button";
        edit.addEventListener("click",async () => {
          const nextBody = window.prompt("Edit your message",message.body);
          if (nextBody === null || nextBody.trim() === message.body) return;
          try {
            await api("/v1/agent/team/messages/"+encodeURIComponent(message.messageId),{
              method:"PATCH",body:JSON.stringify({body:nextBody}),
            });
            await refreshCurrentConversation();
            notice("Message updated.");
          } catch(error) { notice(error.message || "The message could not be edited.","error"); }
        });
        const remove = node("button","","Delete");
        remove.type = "button";
        remove.addEventListener("click",async () => {
          if (!window.confirm("Delete this Team message? This cannot be undone.")) return;
          try {
            await api("/v1/agent/team/messages/"+encodeURIComponent(message.messageId),{method:"DELETE"});
            await refreshCurrentConversation();
            notice("Message deleted.");
          } catch(error) { notice(error.message || "The message could not be deleted.","error"); }
        });
        actions.append(edit,remove);
      }
      content.append(actions);
      if (message.editedAt) content.append(node("small","team-edited-label","Edited"));
      const reactions = node("div","team-message-reactions");
      for (const emoji of ["👍","❤️","😂","👀","🎉","✅","🙏"]) {
        const current = (message.reactions || []).find(item => item.emoji === emoji);
        const reaction = node("button","team-reaction-chip"+(current?.reactedByMe ? " active" : ""),emoji+(current?.count ? " "+current.count : ""));
        reaction.type = "button";
        reaction.setAttribute("aria-label",(current?.reactedByMe ? "Remove" : "Add")+" "+emoji+" reaction");
        reaction.setAttribute("aria-pressed",current?.reactedByMe ? "true" : "false");
        reaction.addEventListener("click",async () => {
          try {
            await api("/v1/agent/team/messages/"+encodeURIComponent(message.messageId)+"/reactions",{
              method:current?.reactedByMe ? "DELETE" : "POST",body:JSON.stringify({emoji}),
            });
            await refreshCurrentConversation();
          } catch(error) { notice(error.message || "The reaction could not be saved.","error"); }
        });
        reactions.append(reaction);
      }
      content.append(reactions);
      if (message.attachments?.length) {
        const files = node("div","team-message-attachments");
        for (const attachment of message.attachments) {
          if (attachment.available && attachment.downloadUrl) {
            const link = node("a","team-message-attachment","↧ "+attachment.fileName);
            link.href = attachment.downloadUrl;
            link.setAttribute("download",attachment.fileName);
            link.title = attachment.fileName + " · " + Math.round(attachment.byteSize/1024) + " KB";
            files.append(link);
          } else {
            const label = node("div","team-message-attachment team-attachment-waiting",
              attachment.fileName + (attachment.scanStatus === "rejected" ? " · Blocked by security scan" : " · Security scan pending"));
            files.append(label);
          }
        }
        content.append(files);
      }
      const seenBy = Array.isArray(message.seenBy) ? message.seenBy : [];
      if (authoredByMe && seenBy.length) {
        const summary = state.detail.conversation.conversationType === "direct"
          ? "Seen"
          : "Seen by " + (seenBy.length > 2
            ? seenBy.slice(0,2).join(", ") + " +" + (seenBy.length - 2)
            : seenBy.join(", "));
        const receipt = node("div","team-read-receipt","✓✓ " + summary);
        receipt.title = "Read by " + seenBy.join(", ");
        receipt.setAttribute("aria-label","Read by " + seenBy.join(", "));
        content.append(receipt);
      }
      card.append(avatar,content);
      list.append(card);
    }
    if (keepPosition && !wasNearBottom) list.scrollTop = oldTop;
    else list.scrollTop = list.scrollHeight;
    renderMentionPicker();
  }
  function renderPendingFiles() {
    const container = $("teamPendingFiles");
    container.replaceChildren();
    container.hidden = state.pendingAttachments.length === 0;
    for (const attachment of state.pendingAttachments) {
      const chip = node("div","team-pending-file");
      chip.append(node("span","",attachment.fileName),node("small","","Uploaded · scan pending"));
      const remove = node("button","","×");
      remove.type = "button";
      remove.setAttribute("aria-label","Remove "+attachment.fileName+" from this message");
      remove.addEventListener("click",() => {
        state.pendingAttachments = state.pendingAttachments.filter(item => item.attachmentId !== attachment.attachmentId);
        state.pendingSend = null;
        renderPendingFiles();
      });
      chip.append(remove);
      container.append(chip);
    }
  }

  function renderThreadFileList(container,files) {
    if (!files?.length) return;
    const row = node("div","team-thread-reply-files");
    for (const file of files) {
      if (file.available && file.downloadUrl) {
        const link = node("a","", "↧ "+file.fileName);
        link.href = file.downloadUrl;
        link.setAttribute("download",file.fileName);
        row.append(link);
      } else {
        row.append(node("span","",file.fileName+(file.scanStatus==="rejected"?" · blocked by security scan":" · scan pending")));
      }
    }
    container.append(row);
  }
  function renderThread() {
    const thread = state.thread;
    if (!thread) return;
    const parent = $("teamThreadParent");
    parent.replaceChildren();
    const head = node("div","team-thread-reply-head");
    head.append(node("strong","",thread.parent.senderName),node("time","",fullTime(thread.parent.createdAt)));
    parent.append(head,node("p","",thread.parent.body));
    renderThreadFileList(parent,thread.parent.attachments);
    const list = $("teamThreadReplies");
    list.replaceChildren();
    if (!thread.replies.length) {
      list.append(node("div","team-thread-empty","No replies yet. Start the discussion with a reply."));
    } else {
      for (const reply of thread.replies) {
        const card = node("article","team-thread-reply");
        const meta = node("div","team-thread-reply-head");
        meta.append(node("strong","",reply.senderName),node("time","",fullTime(reply.createdAt)));
        card.append(meta,node("p","",reply.body));
        renderThreadFileList(card,reply.attachments);
        list.append(card);
      }
    }
    $("teamThreadTitle").textContent = Number(thread.replyCount)+" "+(Number(thread.replyCount)===1?"reply":"replies");
    $("teamThreadDescription").textContent = "Replies to this message · visible to active members of this conversation";
    $("teamThreadCount").textContent = thread.replies.length+" loaded";
    $("teamThreadMore").hidden = !thread.hasMore;
    $("teamThreadMore").disabled = state.threadBusy;
  }
  async function openThread(messageId) {
    if (!messageId || state.threadBusy) return;
    state.threadBusy = true;
    state.thread = null;
    $("teamThreadDialog").hidden = false;
    $("teamThreadParent").replaceChildren();
    $("teamThreadReplies").replaceChildren(node("div","team-thread-empty","Loading replies…"));
    $("teamThreadStatus").textContent = "";
    $("teamThreadMore").hidden = true;
    $("teamThreadReply").disabled = true;
    try {
      const data = await api("/v1/agent/team/messages/"+encodeURIComponent(messageId)+"/thread?limit=30");
      if (state.selectedId !== data.conversationId) throw new Error("This conversation is no longer open.");
      state.thread = {...data,rootMessageId:messageId};
      renderThread();
      $("teamThreadReply").disabled = false;
    } catch(error) {
      $("teamThreadStatus").textContent = error.message || "The message thread could not be loaded.";
      $("teamThreadReplies").replaceChildren(node("div","team-thread-empty",error.message || "The message thread could not be loaded."));
    } finally {
      state.threadBusy = false;
      $("teamThreadMore").disabled = false;
    }
  }
  async function loadEarlierThreadReplies() {
    if (!state.thread?.hasMore || state.threadBusy) return;
    state.threadBusy = true;
    $("teamThreadMore").disabled = true;
    try {
      const params = new URLSearchParams({limit:"30",beforeSequence:String(state.thread.nextBeforeSequence)});
      const data = await api("/v1/agent/team/messages/"+encodeURIComponent(state.thread.rootMessageId)+"/thread?"+params.toString());
      if (state.thread?.rootMessageId !== data.parent.messageId) return;
      const existing = new Set(state.thread.replies.map(reply=>reply.messageId));
      const earlier = data.replies.filter(reply=>!existing.has(reply.messageId));
      state.thread.replies = earlier.concat(state.thread.replies);
      state.thread.hasMore = data.hasMore;
      state.thread.nextBeforeSequence = data.nextBeforeSequence;
      renderThread();
    } catch(error) {
      $("teamThreadStatus").textContent = error.message || "Earlier replies could not be loaded.";
    } finally {
      state.threadBusy = false;
      $("teamThreadMore").disabled = false;
    }
  }
  function closeThread() {
    $("teamThreadDialog").hidden = true;
    state.thread = null;
  }
  function replyInThread() {
    if (!state.thread || !state.detail) return;
    const parent = state.thread.parent;
    state.replyToMessageId = parent.messageId;
    $("teamReplyText").textContent = "Replying to "+parent.senderName+": "+parent.body.slice(0,100);
    $("teamReplyBanner").hidden = false;
    closeThread();
    $("teamMessageInput").focus();
  }
  function renderPinnedMessages() {
    const detail = state.detail;
    const panel = $("teamPinnedPanel");
    const pins = Array.isArray(detail?.pinnedMessages) ? detail.pinnedMessages : [];
    panel.hidden = !pins.length;
    $("teamPinnedCount").textContent = pins.length ? pins.length+" of 10" : "";
    const list = $("teamPinnedList");
    list.replaceChildren();
    for (const pin of pins) {
      const button = node("button","team-pinned-item");
      button.type = "button";
      button.dataset.pinnedMessageId = pin.messageId;
      button.dataset.sequence = String(pin.sequence);
      const heading = node("strong","",pin.senderName+" · "+fullTime(pin.createdAt));
      const preview = node("span","",pin.body);
      button.title = "Pinned by "+pin.pinnedByName+" · "+fullTime(pin.pinnedAt);
      button.append(heading,preview);
      list.append(button);
    }
  }
  async function saveCurrentConversation() {
    if (!state.detail?.conversation?.conversationId) return;
    const conversation = state.detail.conversation;
    const saved = Boolean(conversation.isSaved);
    try {
      await api("/v1/agent/team/conversations/"+encodeURIComponent(conversation.conversationId)+"/saved",{
        method:saved ? "DELETE" : "POST",
      });
      conversation.isSaved = !saved;
      $("teamSaveConversationButton").textContent = conversation.isSaved ? "★ Saved" : "☆ Save";
      $("teamSaveConversationButton").setAttribute("aria-pressed",conversation.isSaved ? "true" : "false");
      await loadConversations();
      notice(conversation.isSaved ? "Conversation saved." : "Conversation removed from Saved.");
    } catch(error) { notice(error.message || "The conversation could not be saved.","error"); }
  }
  async function toggleConversationMute() {
    const conversation = state.detail?.conversation;
    if (!conversation?.conversationId) return;
    const muted = Boolean(conversation.isMuted);
    const button = $("teamMuteConversationButton");
    button.disabled = true;
    try {
      const durationMinutes = Number($("teamMuteDuration").value);
      const result = await api("/v1/agent/team/conversations/"+encodeURIComponent(conversation.conversationId)+"/notifications",{
        method:muted ? "DELETE" : "POST",
        ...(muted ? {} : {body:JSON.stringify({durationMinutes})}),
      });
      conversation.isMuted = Boolean(result.muted);
      button.textContent = conversation.isMuted ? "Unmute" : "Mute";
      button.setAttribute("aria-pressed",conversation.isMuted ? "true" : "false");
      await loadConversations();
      notice(conversation.isMuted
        ? (result.mutedUntilAt ? "Notifications muted until "+fullTime(result.mutedUntilAt)+"." : "Notifications muted until you unmute this conversation.")
        : "Notifications unmuted for this conversation.");
    } catch(error) {
      notice(error.message || "The notification preference could not be updated.","error");
    } finally {
      button.disabled = false;
    }
  }
  function applyNotificationSettings(settings) {
    state.notificationSettings = {
      notifyMode:["all","mentions","off"].includes(settings?.notifyMode) ? settings.notifyMode : "all",
      desktopAlertsEnabled:settings?.desktopAlertsEnabled !== false,
      soundAlertsEnabled:settings?.soundAlertsEnabled !== false,
    };
    window.HCNotifications?.setTeamPreferences?.(state.notificationSettings);
    $("teamNotificationMode").value = state.notificationSettings.notifyMode;
    $("teamDesktopAlertsEnabled").checked = state.notificationSettings.desktopAlertsEnabled;
    $("teamSoundAlertsEnabled").checked = state.notificationSettings.soundAlertsEnabled;
  }
  async function loadNotificationSettings() {
    const settings = await api("/v1/agent/team/notification-settings");
    applyNotificationSettings(settings || {});
  }
  async function saveNotificationSettings(event) {
    event.preventDefault();
    const button = $("teamNotificationSettingsForm").querySelector('button[type="submit"]');
    const status = $("teamNotificationSettingsStatus");
    button.disabled = true;
    status.textContent = "Saving…";
    try {
      const settings = await api("/v1/agent/team/notification-settings",{
        method:"PUT",
        body:JSON.stringify({
          notifyMode:$("teamNotificationMode").value,
          desktopAlertsEnabled:$("teamDesktopAlertsEnabled").checked,
          soundAlertsEnabled:$("teamSoundAlertsEnabled").checked,
        }),
      });
      applyNotificationSettings(settings || {});
      status.textContent = "Your Team notification settings have been saved.";
    } catch(error) {
      status.textContent = error.message || "Your notification settings could not be saved.";
    } finally {
      button.disabled = false;
    }
  }
  function openNotificationSettings() {
    $("teamNotificationSettingsStatus").textContent = "";
    applyNotificationSettings(state.notificationSettings);
    $("teamNotificationSettingsDialog").hidden = false;
  }
  function closeNotificationSettings() {
    $("teamNotificationSettingsDialog").hidden = true;
  }
  async function enableDesktopAlertsOnDevice() {
    const status = $("teamNotificationSettingsStatus");
    const button = $("teamEnableDesktopAlerts");
    button.disabled = true;
    status.textContent = "Enabling browser notifications…";
    try {
      if (!window.HCNotifications?.enablePush) throw new Error("Browser notification setup is not available on this page.");
      await window.HCNotifications.enablePush();
      status.textContent = "This device is registered for browser notifications.";
    } catch(error) {
      status.textContent = error.message || "Browser notifications could not be enabled.";
    } finally {
      button.disabled = false;
    }
  }
  function testTeamNotificationSound() {
    if (!window.HCNotifications?.playTeamSound) {
      $("teamNotificationSettingsStatus").textContent = "Sound playback is not available in this browser.";
      return;
    }
    window.HCNotifications.playTeamSound();
    $("teamNotificationSettingsStatus").textContent = "Sound test played. Browser audio may require a click or key press first.";
  }
  function connectTeamRealtime() {
    if (!window.HCRealtime?.connect) return;
    state.realtimeConnection = window.HCRealtime.connect({
      principalId:state.principalId,
      onEvent:event => {
        if (!event || event.eventType !== "team.message.created") return;
        const data = event.data || {};
        if (data.actorPrincipalId === state.principalId) return;
        const conversationId = typeof data.teamConversationId === "string" ? data.teamConversationId : "";
        if (!conversationId) return;
        const messageId = typeof data.messageId === "string" ? data.messageId : "";
        const url = "/agent/team.html?conversation="+encodeURIComponent(conversationId)
          +(messageId ? "&messageId="+encodeURIComponent(messageId) : "");
        if (window.HCNotifications?.notify) {
          Promise.resolve(window.HCNotifications.notify({...event,url})).catch(()=>{});
        }
        loadConversations().catch(()=>{});
        if (state.selectedId === conversationId) refreshCurrentConversation().catch(()=>{});
      },
      onStatus:status => {
        if (status === "polling") {
          // Existing eight-second list/history refresh remains the realtime fallback.
        }
      },
    });
  }
  function renderDetail() {
    if (!state.detail) return;
    const detail = state.detail;
    const conv = detail.conversation;
    const title = conv.conversationType === "group"
      ? (conv.name || "Group space")
      : (detail.members.find(member => member.principalId !== state.principalId)?.displayName || "Direct message");
    $("teamHeading").textContent = title;
    $("teamSubheading").textContent = conv.conversationType === "group"
      ? detail.members.length + " members · Group space"
      : "Direct message · Private to both colleagues";
    const peers = detail.members.filter(member=>member.principalId!==state.principalId);
    const typingPeers = peers.filter(member=>member.isTyping);
    const activePeers = peers.filter(member=>member.isOnline);
    const liveStatus = $("teamLiveStatus");
    liveStatus.classList.toggle("typing",typingPeers.length>0);
    liveStatus.textContent = typingPeers.length
      ? typingPeers.map(member=>member.displayName).join(", ")+(typingPeers.length===1?" is typing…":" are typing…")
      : activePeers.length
        ? activePeers.length+" colleague"+(activePeers.length===1?"":"s")+" active now"
        : "No colleagues active right now";
    $("teamMembersButton").textContent = "People · " + detail.members.length;
    $("teamSaveConversationButton").textContent = conv.isSaved ? "★ Saved" : "☆ Save";
    $("teamSaveConversationButton").setAttribute("aria-pressed",conv.isSaved ? "true" : "false");
    $("teamMuteConversationButton").textContent = conv.isMuted ? "Unmute" : "Mute";
    $("teamMuteConversationButton").setAttribute("aria-pressed",conv.isMuted ? "true" : "false");
    $("teamComposer").hidden = false;
    const replyTarget = state.replyToMessageId
      ? detail.messages.find(message => message.messageId === state.replyToMessageId)
      : null;
    $("teamReplyBanner").hidden = !replyTarget;
    if (replyTarget) $("teamReplyText").textContent = "Replying to " + replyTarget.senderName + ": " + replyTarget.body.slice(0,100);
    renderPinnedMessages();
    renderMessages(true);
    setView();
  }
  function renderMentionPicker() {
    const picker = $("teamMentionPicker");
    picker.replaceChildren();
    if (!state.detail) { picker.hidden = true; return; }
    const peers = state.detail.members.filter(member => member.principalId !== state.principalId);
    if (!peers.length) { picker.hidden = true; return; }
    for (const person of peers) {
      const label = node("label","team-mention-choice");
      const checkbox = document.createElement("input");
      checkbox.type = "checkbox";
      checkbox.checked = state.mentionIds.has(person.principalId);
      checkbox.addEventListener("change",() => {
        if (checkbox.checked) state.mentionIds.add(person.principalId);
        else state.mentionIds.delete(person.principalId);
      });
      label.append(checkbox,node("span","", "@"+person.displayName));
      picker.append(label);
    }
  }
  async function loadConversations() {
    const query = new URLSearchParams({type:state.filter,limit:"60"});
    if (state.search) query.set("q",state.search);
    const data = await api("/v1/agent/team/conversations?"+query.toString());
    state.conversations = Array.isArray(data.items) ? data.items : [];
    renderSidebar();
    if (state.selectedId) {
      const selected = state.conversations.find(item => item.conversationId === state.selectedId);
      if (!selected && (state.filter === "mentions" || state.filter === "saved")) {
        // Keep an open thread visible after its mention is read or it is unsaved.
        return;
      }
    }
  }
  async function openConversation(conversationId, options) {
    const id = conversationId;
    if (!id) return;
    state.highlightMessageId = options && options.highlightMessageId ? options.highlightMessageId : null;
    state.highlightSequence = options && Number(options.aroundSequence) > 0 ? Number(options.aroundSequence) : 0;
    if (state.selectedId !== id) {
      state.replyToMessageId = null;
      state.mentionIds.clear();
      state.pendingSend = null;
    }
    state.selectedId = id;
    stopTyping(false);
    void publishPresence(true,false);
    state.detail = null;
    $("teamHeading").textContent = "Loading conversation…";
    $("teamSubheading").textContent = "Loading messages";
    setView();
    try {
      const detailQuery = new URLSearchParams({limit:state.highlightSequence ? "61" : "60"});
      if (state.highlightSequence) detailQuery.set("aroundSequence",String(state.highlightSequence));
      const data = await api("/v1/agent/team/conversations/"+encodeURIComponent(id)+"?"+detailQuery.toString());
      if (state.selectedId !== id) return;
      state.detail = data;
      renderDetail();
      if (state.highlightMessageId) {
        window.requestAnimationFrame(() => {
          const target = Array.from($("teamConversationMessages").querySelectorAll("[data-message-id]"))
            .find(card => card.dataset.messageId === state.highlightMessageId);
          if (target) target.scrollIntoView({block:"center",behavior:"smooth"});
        });
      }
      if (!state.highlightMessageId) {
        await api("/v1/agent/team/conversations/"+encodeURIComponent(id)+"/read",{method:"POST",body:"{}"});
      }
      await loadConversations().catch(() => {});
      if (!(options && options.noUrl)) {
        const url = new URL(location.href);
        url.searchParams.set("conversation",id);
        if (state.highlightSequence) url.searchParams.set("messageSequence",String(state.highlightSequence));
        else url.searchParams.delete("messageSequence");
        if (state.highlightMessageId) url.searchParams.set("messageId",state.highlightMessageId);
        else url.searchParams.delete("messageId");
        history.replaceState(null,"",url.pathname+url.search);
      }
      $("teamSidebar").classList.remove("open");
      notice("");
    } catch(error) {
      state.selectedId = "";
      state.detail = null;
      renderHome();
      notice(error.message || "This Team conversation could not be opened.","error");
    }
  }
  async function refreshCurrentConversation() {
    if (!state.selectedId || state.detailBusy || state.highlightMessageId) return;
    const id = state.selectedId;
    state.detailBusy = true;
    const previousSequence = state.detail?.conversation?.lastMessageSequence || 0;
    const list = $("teamConversationMessages");
    const previousTop = list.scrollTop;
    const nearBottom = list.scrollHeight-list.scrollTop-list.clientHeight < 100;
    try {
      const data = await api("/v1/agent/team/conversations/"+encodeURIComponent(id)+"?limit=60");
      if (state.selectedId !== id) return;
      state.detail = data;
      renderDetail();
      if (data.conversation.lastMessageSequence > previousSequence && !nearBottom) {
        list.scrollTop = previousTop;
      }
      if (data.conversation.lastMessageSequence > previousSequence) {
        await api("/v1/agent/team/conversations/"+encodeURIComponent(id)+"/read",{method:"POST",body:"{}"}).catch(() => {});
      }
      await loadConversations().catch(() => {});
    } catch(error) {
      notice(error.message || "The Team conversation could not be refreshed.","error");
    } finally {
      state.detailBusy = false;
    }
  }
  async function loadStaff() {
    const data = await api("/v1/agent/team/staff");
    state.staff = Array.isArray(data.items) ? data.items.filter(person => person.principalId !== state.principalId) : [];
    const select = $("teamDirectTarget");
    select.replaceChildren(node("option","","Choose a colleague…"));
    for (const person of state.staff) {
      const option = node("option","",person.displayName + (person.email ? " · "+person.email : ""));
      option.value = person.principalId;
      select.append(option);
    }
    const senderSelect = $("teamMessageSearchSender");
    if (senderSelect) {
      senderSelect.replaceChildren(node("option","","Anyone in my conversations"));
      const selfOption = node("option","",(boot.displayName || boot.name || "You") + " (you)");
      selfOption.value = state.principalId;
      senderSelect.append(selfOption);
      for (const person of state.staff) {
        const option = node("option","",person.displayName + (person.email ? " · "+person.email : ""));
        option.value = person.principalId;
        senderSelect.append(option);
      }
    }
    const picker = $("teamGroupTargets");
    picker.replaceChildren();
    for (const person of state.staff) {
      const label = node("label","team-staff-option");
      const checkbox = document.createElement("input");
      checkbox.type = "checkbox";
      checkbox.value = person.principalId;
      label.append(checkbox,node("span","",person.displayName+(person.email?" · "+person.email:"")));
      picker.append(label);
    }
  }
  function setCreateType(type) {
    state.createType = type === "group" ? "group" : "direct";
    document.querySelectorAll("[data-create-type]").forEach(button => {
      button.classList.toggle("active",button.dataset.createType===state.createType);
    });
    $("teamDirectFields").hidden = state.createType !== "direct";
    $("teamGroupFields").hidden = state.createType !== "group";
    $("teamCreateSubmit").textContent = state.createType === "group" ? "Create space" : "Start chat";
  }
  async function openCreateDialog(type) {
    setCreateType(type || "direct");
    $("teamCreateStatus").textContent = "";
    $("teamCreateDialog").hidden = false;
    try { await loadStaff(); } catch(error) { $("teamCreateStatus").textContent=error.message; }
  }
  function closeCreateDialog() { $("teamCreateDialog").hidden = true; }
  async function createConversation(event) {
    event.preventDefault();
    const button = $("teamCreateSubmit");
    button.disabled = true;
    $("teamCreateStatus").textContent = "Creating…";
    try {
      let result;
      if (state.createType === "direct") {
        const targetPrincipalId = $("teamDirectTarget").value;
        if (!targetPrincipalId) throw new Error("Choose a colleague to start a direct message.");
        result = await api("/v1/agent/team/direct",{method:"POST",body:JSON.stringify({targetPrincipalId})});
      } else {
        const memberPrincipalIds = [...$("teamGroupTargets").querySelectorAll('input[type="checkbox"]:checked')].map(input=>input.value);
        result = await api("/v1/agent/team/groups",{method:"POST",body:JSON.stringify({
          name:$("teamGroupName").value.trim(),memberPrincipalIds,
        })});
      }
      closeCreateDialog();
      await loadConversations();
      await openConversation(result.conversationId);
    } catch(error) {
      $("teamCreateStatus").textContent = error.message || "The conversation could not be created.";
    } finally { button.disabled = false; }
  }
  async function uploadSelectedFiles(event) {
    const input = $("teamFileInput");
    const selected = Array.from(input.files || []);
    input.value = "";
    if (!selected.length) return;
    const allowed = new Set(["image/jpeg","image/png","image/gif","image/webp","application/pdf","text/plain"]);
    if (state.pendingAttachments.length + selected.length > 5) {
      notice("A Team message can include up to five files.","error");
      return;
    }
    for (const file of selected) {
      if (!allowed.has(file.type)) {
        notice("Unsupported file type: "+file.name+". Upload a PDF, image or TXT file.","error");
        return;
      }
      if (!file.size || file.size > 10*1024*1024) {
        notice("Each Team file must be 10 MB or smaller: "+file.name,"error");
        return;
      }
    }
    $("teamAttachButton").disabled = true;
    try {
      for (const file of selected) {
        const form = new FormData();
        form.append("file",file,file.name);
        const uploaded = await api("/v1/agent/team/conversations/"+encodeURIComponent(state.selectedId)+"/attachments",{
          method:"POST",body:form,
        });
        state.pendingAttachments.push(uploaded);
        renderPendingFiles();
      }
      notice(selected.length+" file"+(selected.length===1?"":"s")+" uploaded to secure quarantine. They will be available after the security scan.");
    } catch(error) {
      notice(error.message || "One of the files could not be uploaded.","error");
    } finally {
      $("teamAttachButton").disabled = false;
    }
  }

  async function sendMessage(event) {
    event.preventDefault();
    if (!state.selectedId || state.busy) return;
    const body = $("teamMessageInput").value.trim();
    if (!body) return;
    const attachmentIds = state.pendingAttachments.map(item => item.attachmentId);
    const attachmentKey = attachmentIds.join(",");
    if (!state.pendingSend || state.pendingSend.body !== body ||
        state.pendingSend.conversationId !== state.selectedId ||
        state.pendingSend.attachmentKey !== attachmentKey ||
        state.pendingSend.replyToMessageId !== state.replyToMessageId) {
      state.pendingSend = {
        body,conversationId:state.selectedId,clientMessageId:crypto.randomUUID(),
        attachmentIds,attachmentKey,replyToMessageId:state.replyToMessageId,
      };
    }
    const attempt = state.pendingSend;
    state.busy = true;
    $("teamSendButton").disabled = true;
    try {
      const result = await api("/v1/agent/team/conversations/"+encodeURIComponent(state.selectedId)+"/messages",{
        method:"POST",headers:{"Idempotency-Key":attempt.clientMessageId},
        body:JSON.stringify({
          body:attempt.body,clientMessageId:attempt.clientMessageId,
          mentionPrincipalIds:[...state.mentionIds],
          replyToMessageId:attempt.replyToMessageId,
          attachmentIds:attempt.attachmentIds,
        }),
      });
      $("teamMessageInput").value = "";
      stopTyping();
      state.pendingSend = null;
      state.pendingAttachments = [];
      state.mentionIds.clear();
      state.replyToMessageId = null;
      $("teamReplyBanner").hidden = true;
      $("teamMentionPicker").hidden = true;
      renderPendingFiles();
      await refreshCurrentConversation();
      notice(result.duplicate ? "Your message was already sent." : "");
    } catch(error) {
      notice(error.message || "The message could not be sent. Your draft and uploaded files are still here.","error");
    } finally {
      state.busy = false;
      $("teamSendButton").disabled = false;
    }
  }

  async function openMembersDialog() {
    if (!state.detail) return;
    $("teamMembersTitle").textContent = "People · " + state.detail.members.length;
    $("teamMembersDescription").textContent = state.detail.conversation.conversationType === "group"
      ? "Members of this internal group space."
      : "Direct messages are private to these two staff members.";
    $("teamMemberList").replaceChildren();
    const canManage = state.detail.conversation.conversationType === "group" &&
      (state.elevated || ["owner","moderator"].includes(state.detail.conversation.memberRole));
    for (const member of state.detail.members) {
      const row = node("div","team-member-row");
      row.append(node("span","team-avatar",initials(member.displayName)));
      const info = node("div","member-info");
      info.append(node("strong","",member.displayName),node("small","",member.email || member.memberRole));
      const presence = node("small","team-member-presence");
      presence.append(node("span","team-presence-dot"+(member.isOnline?" online":"")));
      presence.append(document.createTextNode(member.isTyping ? "Typing…" : member.isOnline ? "Active now" : "Away"));
      info.append(presence);
      row.append(info);
      row.append(node("small","",member.memberRole));
      const canTransferOwnership = state.detail.conversation.conversationType === "group" &&
        member.principalId !== state.principalId && member.memberRole !== "owner" &&
        (state.elevated || state.detail.conversation.memberRole === "owner");
      if (canTransferOwnership) {
        const transfer = node("button","","Make owner");
        transfer.type = "button";
        transfer.addEventListener("click",async () => {
          if (!confirm("Transfer ownership of this group space to "+member.displayName+"?")) return;
          try {
            await api("/v1/agent/team/conversations/"+encodeURIComponent(state.selectedId)+"/owner",{
              method:"POST",body:JSON.stringify({principalId:member.principalId}),
            });
            await refreshCurrentConversation();
            openMembersDialog();
          } catch(error) { notice(error.message,"error"); }
        });
        row.append(transfer);
      }
      if (state.detail.conversation.conversationType === "group" && member.principalId === state.principalId) {
        const leave = node("button","",member.memberRole === "owner" ? "Transfer first" : "Leave");
        leave.type = "button";
        leave.disabled = member.memberRole === "owner";
        leave.title = member.memberRole === "owner" ? "Transfer group ownership before leaving." : "Leave this group space";
        if (member.memberRole !== "owner") leave.addEventListener("click",async () => {
          if (!confirm("Leave this group space? You will no longer be able to read its messages.")) return;
          try {
            await api("/v1/agent/team/conversations/"+encodeURIComponent(state.selectedId)+"/members/"+encodeURIComponent(state.principalId),{method:"DELETE"});
            closeMembersDialog();
            renderHome();
            const url = new URL(location.href); url.searchParams.delete("conversation");
            history.replaceState(null,"",url.pathname+url.search);
            await loadConversations();
          } catch(error) { notice(error.message,"error"); }
        });
        row.append(leave);
      }
      if (canManage && member.memberRole !== "owner" && member.principalId !== state.principalId) {
        const remove = node("button","","Remove");
        remove.type = "button";
        remove.addEventListener("click",async () => {
          if (!confirm("Remove "+member.displayName+" from this group space?")) return;
          try {
            await api("/v1/agent/team/conversations/"+encodeURIComponent(state.selectedId)+"/members/"+encodeURIComponent(member.principalId),{method:"DELETE"});
            await refreshCurrentConversation();
            openMembersDialog();
          } catch(error) { notice(error.message,"error"); }
        });
        row.append(remove);
      }
      $("teamMemberList").append(row);
    }
    $("teamAddMemberForm").hidden = !canManage;
    if (canManage) {
      try {
        const data = await api("/v1/agent/team/staff");
        const existing = new Set(state.detail.members.map(member=>member.principalId));
        const select = $("teamAddMemberSelect");
        select.replaceChildren(node("option","","Choose a colleague…"));
        (data.items||[]).filter(person=>!existing.has(person.principalId)).forEach(person=>{
          const option=node("option","",person.displayName+(person.email?" · "+person.email:""));
          option.value=person.principalId;select.append(option);
        });
      } catch(error) { notice(error.message,"error"); }
    }
    $("teamMembersDialog").hidden = false;
  }
  function closeMembersDialog() { $("teamMembersDialog").hidden = true; }
  async function addMember(event) {
    event.preventDefault();
    if (!state.selectedId) return;
    const principalId = $("teamAddMemberSelect").value;
    if (!principalId) return;
    try {
      await api("/v1/agent/team/conversations/"+encodeURIComponent(state.selectedId)+"/members",{
        method:"POST",body:JSON.stringify({principalId}),
      });
      await refreshCurrentConversation();
      openMembersDialog();
    } catch(error) { notice(error.message,"error"); }
  }

  function closeMessageSearch() {
    $("teamMessageSearchDialog").hidden = true;
  }
  function renderMessageSearchResults() {
    const container = $("teamMessageSearchResults");
    container.replaceChildren();
    if (!state.messageSearchResults.length) {
      container.append(node("div","team-search-empty","No matching messages were found. Try another phrase or filter."));
      return;
    }
    for (const item of state.messageSearchResults) {
      const button = node("button","team-search-result");
      button.type = "button";
      button.dataset.searchMessageId = item.messageId;
      button.dataset.conversationId = item.conversationId;
      button.dataset.sequence = String(item.sequence);
      const meta = node("div","team-search-result-meta");
      meta.append(
        node("span","",item.senderName),
        node("span","","· "+item.conversationLabel),
        node("time","",fullTime(item.createdAt)),
      );
      const excerpt = node("div","team-search-result-excerpt",item.excerpt || item.body);
      button.append(meta,excerpt);
      if (item.attachments?.length) {
        button.append(node("div","team-search-result-files","Files: "+item.attachments.map(file=>file.fileName).join(", ")));
      }
      container.append(button);
    }
  }
  function populateMessageSearchFilters() {
    const conversations = $("teamMessageSearchConversation");
    conversations.replaceChildren(node("option","","All accessible conversations"));
    for (const item of state.conversations) {
      const option = node("option","",conversationLabel(item));
      option.value = item.conversationId;
      conversations.append(option);
    }
  }
  async function openMessageSearch() {
    $("teamMessageSearchDialog").hidden = false;
    $("teamMessageSearchQuery").value = $("teamSearch").value.trim();
    $("teamMessageSearchStatus").textContent = "Results are limited to your active Team memberships.";
    $("teamMessageSearchResults").replaceChildren();
    $("teamMessageSearchMore").hidden = true;
    state.messageSearchResults = [];
    state.messageSearchCursor = null;
    populateMessageSearchFilters();
    try { await loadStaff(); }
    catch(error) { $("teamMessageSearchStatus").textContent = error.message || "Staff filters could not be loaded."; }
    $("teamMessageSearchQuery").focus();
  }
  async function runTeamMessageSearch(append = false) {
    if (state.messageSearchBusy) return;
    const params = new URLSearchParams({limit:"25"});
    const query = $("teamMessageSearchQuery").value.trim();
    const conversation = $("teamMessageSearchConversation").value;
    const sender = $("teamMessageSearchSender").value;
    const from = $("teamMessageSearchFrom").value;
    const to = $("teamMessageSearchTo").value;
    if (query) params.set("q",query);
    if (conversation) params.set("conversation",conversation);
    if (sender) params.set("sender",sender);
    if (from) params.set("from",from);
    if (to) params.set("to",to);
    if ($("teamMessageSearchAttachments").checked) params.set("attachmentsOnly","1");
    if (append) {
      if (!state.messageSearchCursor) return;
      params.set("before",state.messageSearchCursor.before);
      params.set("beforeMessageId",state.messageSearchCursor.beforeMessageId);
    } else {
      state.messageSearchResults = [];
      state.messageSearchCursor = null;
    }
    state.messageSearchBusy = true;
    $("teamMessageSearchSubmit").disabled = true;
    $("teamMessageSearchMore").disabled = true;
    $("teamMessageSearchStatus").textContent = "Searching your Team history…";
    try {
      const data = await api("/v1/agent/team/search?"+params.toString());
      state.messageSearchResults = append
        ? state.messageSearchResults.concat(data.items || [])
        : (data.items || []);
      state.messageSearchCursor = data.nextCursor || null;
      renderMessageSearchResults();
      $("teamMessageSearchMore").hidden = !state.messageSearchCursor;
      $("teamMessageSearchStatus").textContent = state.messageSearchResults.length
        ? "Showing "+state.messageSearchResults.length+" matching messages."
        : "No matching messages.";
    } catch(error) {
      $("teamMessageSearchStatus").textContent = error.message || "Message search failed.";
      if (!append) renderMessageSearchResults();
    } finally {
      state.messageSearchBusy = false;
      $("teamMessageSearchSubmit").disabled = false;
      $("teamMessageSearchMore").disabled = false;
    }
  }
  function chooseMessageSearchResult(event) {
    const button = event.target.closest("[data-search-message-id]");
    if (!button) return;
    const messageId = button.dataset.searchMessageId;
    const conversationId = button.dataset.conversationId;
    const sequence = Number(button.dataset.sequence);
    closeMessageSearch();
    openConversation(conversationId,{
      aroundSequence:sequence,
      highlightMessageId:messageId,
    });
  }
  function bindEvents() {
    $("teamSearchMessagesButton").addEventListener("click",openMessageSearch);
    $("teamMessageSearchClose").addEventListener("click",closeMessageSearch);
    $("teamMessageSearchDialog").addEventListener("click",event=>{if(event.target===$("teamMessageSearchDialog"))closeMessageSearch();});
    $("teamMessageSearchForm").addEventListener("submit",event=>{event.preventDefault();runTeamMessageSearch(false);});
    $("teamMessageSearchMore").addEventListener("click",()=>runTeamMessageSearch(true));
    $("teamMessageSearchResults").addEventListener("click",chooseMessageSearchResult);
    $("teamNewButton").addEventListener("click",()=>openCreateDialog("direct"));
    $("teamNewDirect").addEventListener("click",()=>openCreateDialog("direct"));
    $("teamNewGroup").addEventListener("click",()=>openCreateDialog("group"));
    $("teamHomeNew").addEventListener("click",()=>openCreateDialog("direct"));
    $("teamCreateClose").addEventListener("click",closeCreateDialog);
    $("teamCreateDialog").addEventListener("click",event=>{if(event.target===$("teamCreateDialog"))closeCreateDialog();});
    $("teamCreateForm").addEventListener("submit",createConversation);
    document.querySelectorAll("[data-create-type]").forEach(button=>button.addEventListener("click",()=>setCreateType(button.dataset.createType)));
    document.querySelectorAll("[data-team-filter]").forEach(button=>button.addEventListener("click",()=>setSelectedFilter(button.dataset.teamFilter)));
    $("teamSearch").addEventListener("input",event=>{
      state.search=event.target.value.trim();
      clearTimeout(state.searchTimer);
      state.searchTimer=setTimeout(()=>loadConversations().catch(error=>notice(error.message,"error")),250);
    });
    document.querySelectorAll(".team-conversation-list").forEach(list=>list.addEventListener("click",event=>{
      const button=event.target.closest("[data-conversation-id]");
      if(button) openConversation(button.dataset.conversationId);
    }));
    $("teamBackToList").addEventListener("click",()=>{
      renderHome();
      const url = new URL(location.href);
      url.searchParams.delete("conversation");
      history.replaceState(null,"",url.pathname+url.search);
    });
    $("teamSidebarToggle").addEventListener("click",()=>$("teamSidebar").classList.toggle("open"));
    $("teamMembersButton").addEventListener("click",()=>openMembersDialog());
    $("teamThreadClose").addEventListener("click",closeThread);
    $("teamThreadDialog").addEventListener("click",event=>{if(event.target===$("teamThreadDialog"))closeThread();});
    $("teamThreadMore").addEventListener("click",loadEarlierThreadReplies);
    $("teamThreadReply").addEventListener("click",replyInThread);
    $("teamSaveConversationButton").addEventListener("click",saveCurrentConversation);
    $("teamMuteConversationButton").addEventListener("click",toggleConversationMute);
    $("teamNotificationSettingsButton").addEventListener("click",openNotificationSettings);
    $("teamNotificationSettingsClose").addEventListener("click",closeNotificationSettings);
    $("teamNotificationSettingsDialog").addEventListener("click",event=>{
      if(event.target === $("teamNotificationSettingsDialog")) closeNotificationSettings();
    });
    $("teamNotificationSettingsForm").addEventListener("submit",saveNotificationSettings);
    $("teamEnableDesktopAlerts").addEventListener("click",enableDesktopAlertsOnDevice);
    $("teamTestSound").addEventListener("click",testTeamNotificationSound);
    $("teamPinnedList").addEventListener("click",event=>{
      const button = event.target.closest("[data-pinned-message-id]");
      if (!button) return;
      openConversation(state.selectedId,{
        aroundSequence:Number(button.dataset.sequence),
        highlightMessageId:button.dataset.pinnedMessageId,
      });
    });
    $("teamMembersClose").addEventListener("click",closeMembersDialog);
    $("teamMembersDialog").addEventListener("click",event=>{if(event.target===$("teamMembersDialog"))closeMembersDialog();});
    $("teamAddMemberForm").addEventListener("submit",addMember);
    $("teamComposer").addEventListener("submit",sendMessage);
    $("teamMessageInput").addEventListener("input",updateTypingFromInput);
    $("teamAttachButton").addEventListener("click",()=>$("teamFileInput").click());
    $("teamFileInput").addEventListener("change",uploadSelectedFiles);
    $("teamMentionButton").addEventListener("click",()=>{
      const show = $("teamMentionPicker").hidden;
      renderMentionPicker();
      $("teamMentionPicker").hidden = !show;
    });
    $("teamCancelReply").addEventListener("click",()=>{
      state.replyToMessageId=null;$("teamReplyBanner").hidden=true;
    });
    document.addEventListener("keydown",event=>{
      if(event.key==="Escape"){
        if(!$("teamCreateDialog").hidden)closeCreateDialog();
        if(!$("teamMembersDialog").hidden)closeMembersDialog();
        if(!$("teamMessageSearchDialog").hidden)closeMessageSearch();
        if(!$("teamThreadDialog").hidden)closeThread();
        if(!$("teamNotificationSettingsDialog").hidden)closeNotificationSettings();
        $("teamSidebar").classList.remove("open");
      }
    });
    window.addEventListener("focus",()=>{if(!document.hidden){void publishPresence(true,state.isTyping);loadConversations().catch(()=>{});refreshCurrentConversation().catch(()=>{});}});
    document.addEventListener("visibilitychange",()=>{
      if(document.hidden){stopTyping(false);void publishPresence(false,false);}
      else {void publishPresence(true,false);loadConversations().catch(()=>{});refreshCurrentConversation().catch(()=>{});}
    });
    window.addEventListener("pageshow",()=>{if(!document.hidden){void publishPresence(true,state.isTyping);loadConversations().catch(()=>{});refreshCurrentConversation().catch(()=>{});}});
    window.addEventListener("pagehide",()=>{
      if(state.refreshTimer)clearInterval(state.refreshTimer);
      if(state.presenceTimer)clearInterval(state.presenceTimer);
      if(state.searchTimer)clearTimeout(state.searchTimer);
      state.realtimeConnection?.close?.();
      stopTyping(false);
      void publishPresence(false,false);
    },{once:true});
  }
  async function initialize() {
    $("teamProfile").textContent=initials(boot.displayName||boot.name||"Agent");
    $("teamProfile").title=text(boot.displayName||boot.name||"Agent");
    bindEvents();
    try { await loadNotificationSettings(); }
    catch(error) { notice(error.message || "Notification settings could not be loaded.","error"); }
    connectTeamRealtime();
    await publishPresence(true,false);
    await loadConversations();
    const initialUrl = new URL(location.href);
    const requested = initialUrl.searchParams.get("conversation");
    if(requested) await openConversation(requested,{
      noUrl:true,
      aroundSequence:Number(initialUrl.searchParams.get("messageSequence")||0),
      highlightMessageId:initialUrl.searchParams.get("messageId")||null,
    });
    state.refreshTimer=window.setInterval(()=>{
      if(document.hidden)return;
      loadConversations().catch(()=>{});
      refreshCurrentConversation().catch(()=>{});
    },8000);
    state.presenceTimer=window.setInterval(()=>{
      if(!document.hidden)void publishPresence(true,state.isTyping);
    },10000);
  }
  if(state.principalId) initialize().catch(error=>notice(error.message||"Team could not be loaded.","error"));
})();
