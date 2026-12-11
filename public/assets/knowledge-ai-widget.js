(function(){
  'use strict';
  var root=document.getElementById('hc-ai-root');
  if(!root||root.dataset.hcBooted==='1'||window.__hcReferenceAiWidget)return;
  root.dataset.hcBooted='1';window.__hcReferenceAiWidget=true;
  if(root.parentNode!==document.body)document.body.appendChild(root);

  var $=function(id){return document.getElementById(id);};
  var panel=$('hc-ai-panel'),launch=$('hc-ai-launch'),close=$('hc-ai-close'),newBtn=$('hc-ai-new');
  var historyToggle=$('hc-ai-history-toggle'),historyWrap=$('hc-ai-history-wrap'),historySelect=$('hc-ai-history');
  var muteToggle=$('hc-ai-mute-toggle'),form=$('hc-ai-form'),input=$('hc-ai-input'),send=$('hc-ai-send');
  var msgs=$('hc-ai-messages'),welcome=$('hc-ai-welcome'),toast=$('hc-ai-toast');
  var humanBtn=$('hc-ai-human'),aiReturnBtn=$('hc-ai-ai-return'),ticketReturnBtn=$('hc-ai-ticket-return');
  var escalationWrap=$('hc-ai-escalation'),escalationForm=$('hc-ai-escalation-form');
  var escalationCancel=$('hc-ai-escalation-cancel'),escalationSubmit=$('hc-ai-escalation-submit');
  var guestNameInput=$('hc-ai-guest-name'),guestEmailInput=$('hc-ai-guest-email'),guestIssueInput=$('hc-ai-guest-issue');
  var ticketVerifyWrap=$('hc-ai-ticket-verification'),ticketVerifyForm=$('hc-ai-ticket-verify-form');
  var ticketCodeInput=$('hc-ai-ticket-code'),ticketVerifyDescription=$('hc-ai-ticket-verify-description');
  var ticketVerifySubmit=$('hc-ai-ticket-verify-submit'),ticketResend=$('hc-ai-ticket-resend');
  var supportStatus=$('hc-ai-support-status');
  var livePresence=$('hc-ai-live-presence'),liveTypingNotice=$('hc-ai-live-typing');
  var attachBtn=$('hc-ai-attach'),fileInput=$('hc-ai-file'),stagedFiles=$('hc-ai-staged-files');
  var uploadProgress=$('hc-ai-upload-progress');
  var alertToggle=$('hc-ai-alert-settings-toggle'),alertSettings=$('hc-ai-alert-settings');
  var alertEnable=$('hc-ai-alert-enable'),alertDisable=$('hc-ai-alert-disable'),alertTest=$('hc-ai-alert-test'),alertStatus=$('hc-ai-alert-status');
  if(!panel||!launch||!form||!input||!send||!msgs)return;

  var visitorKeyName=root.dataset.visitorKey||'hc_ai_visitor_v202';
  var historyKey=root.dataset.historyKey||'hc_ai_sessions_v202';
  var sessionKey=root.dataset.sessionKey||'hc_ai_session_v202';
  var titleKey=historyKey+'_titles',timeKey=historyKey+'_timestamps';
  var conversationMapKey=historyKey+'_conversation_ids';
  var retentionMs=Math.max(1,parseInt(root.dataset.retentionHours||'24',10))*3600000;
  var pollMs=Math.max(1000,Math.min(10000,parseInt(root.dataset.pollMs||'2000',10)));
  var visitorId='',sessionId='',conversationId='',lastSequence=0,busy=false,opening=false;
  var supportMode='ai',liveChatId='',ticketId='',ticketEmailMasked='',supportStatusText='',hasHumanSupport=false;
  var pollTimer=null,polling=false,pollAgain=false,pendingClientId='',pendingContent='',muted=false;
  var visitorTypingTimer=null,visitorTypingActive=false,lastVisitorTypingSent=0;
  var stagedAttachments=[],uploadingAttachments=false,pendingHumanSend=null;
  var lastAssistantAt=0;

  function newId(){
    if(window.crypto&&crypto.randomUUID)return crypto.randomUUID();
    return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g,function(c){var r=Math.random()*16|0;return(c==='x'?r:(r&3|8)).toString(16);});
  }
  function readJson(key,fallback){
    try{var value=JSON.parse(localStorage.getItem(key)||'null');return value===null?fallback:value;}catch(e){return fallback;}
  }
  function writeJson(key,value){try{localStorage.setItem(key,JSON.stringify(value));return true;}catch(e){return false;}}
  function getVisitor(){
    try{
      var existing=localStorage.getItem(visitorKeyName)||'';
      if(/^[a-f0-9-]{32,64}$/i.test(existing))return existing;
      var created=newId();localStorage.setItem(visitorKeyName,created);return created;
    }catch(e){
      try{
        var cookies=document.cookie.split(';');
        for(var i=0;i<cookies.length;i++){
          var pair=cookies[i].trim().split('=');
          var name=pair.shift();
          if(name===visitorKeyName){
            var value=decodeURIComponent(pair.join('='));
            if(/^[a-f0-9-]{32,64}$/i.test(value))return value;
          }
        }
        var fresh=newId();
        document.cookie=visitorKeyName+'='+encodeURIComponent(fresh)+'; Max-Age=2592000; Path=/; SameSite=Lax; Secure';
        return fresh;
      }catch(cookieError){return newId();}
    }
  }
  function getActiveSession(){
    try{
      var requested=new URLSearchParams(window.location.search).get('hc-ai-open')||'';
      if(requested){
        var map=readJson(conversationMapKey,{});
        var match=Object.keys(map||{}).find(function(id){return map[id]===requested;});
        if(match)return match;
      }
      var active=sessionStorage.getItem(sessionKey)||'';
      if(/^[a-f0-9-]{32,64}$/i.test(active))return active;
    }catch(e){}
    return newId();
  }
  function rememberSession(id,title){
    var sessions=readJson(historyKey,[]),titles=readJson(titleKey,{}),times=readJson(timeKey,{});
    if(!Array.isArray(sessions))sessions=[];
    if(!titles||typeof titles!=='object')titles={};
    if(!times||typeof times!=='object')times={};
    sessions=sessions.filter(function(value){return value!==id;});
    sessions.unshift(id);
    titles[id]=String(title||titles[id]||'New conversation').replace(/\s+/g,' ').slice(0,72);
    times[id]=Date.now();
    var trimmed=sessions.slice(0,10);
    Object.keys(titles).forEach(function(key){if(trimmed.indexOf(key)===-1){delete titles[key];delete times[key];}});
    writeJson(historyKey,trimmed);writeJson(titleKey,titles);writeJson(timeKey,times);
    refreshConversationPicker();
  }
  function readSessions(){
    var sessions=readJson(historyKey,[]),titles=readJson(titleKey,{}),times=readJson(timeKey,{});
    if(!Array.isArray(sessions))return [];
    var now=Date.now();
    var valid=sessions.filter(function(id){
      if(typeof id!=='string'||!/^[a-f0-9-]{32,64}$/i.test(id)||!titles[id]||titles[id]==='New conversation')return false;
      if(!times[id]){times[id]=now;return true;}
      return now-Number(times[id])<retentionMs;
    }).slice(0,10);
    writeJson(historyKey,valid);
    Object.keys(titles).forEach(function(id){if(valid.indexOf(id)===-1){delete titles[id];delete times[id];}});
    writeJson(titleKey,titles);writeJson(timeKey,times);
    return valid;
  }
  function activeSession(id){
    sessionId=id;
    var map=readJson(conversationMapKey,{});
    conversationId=map&&typeof map[id]==='string'?map[id]:'';
    lastSequence=0;pendingClientId='';pendingContent='';
    stopVisitorTyping();supportMode='ai';liveChatId='';ticketId='';ticketEmailMasked='';hasHumanSupport=false;
    stagedAttachments=[];renderStagedAttachments();
    try{sessionStorage.setItem(sessionKey,id);}catch(e){}
  }
  function rememberConversation(id){
    if(!sessionId||!id)return;
    var map=readJson(conversationMapKey,{});
    if(!map||typeof map!=='object')map={};
    map[sessionId]=id;
    writeJson(conversationMapKey,map);
    conversationId=id;
  }
  function forgetConversation(id){
    var map=readJson(conversationMapKey,{});
    if(map&&map[sessionId]===id){delete map[sessionId];writeJson(conversationMapKey,map);}
  }
  function showToast(message){
    if(!toast)return;
    toast.textContent=String(message||'');toast.classList.add('is-visible');
    window.clearTimeout(showToast.timer);
    showToast.timer=window.setTimeout(function(){toast.classList.remove('is-visible');},2600);
  }
  function setStatus(value){if(value)showToast(value);else if(toast)toast.classList.remove('is-visible');}
  function escapeHtml(value){
    return String(value||'').replace(/[&<>"']/g,function(char){
      return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char];
    });
  }
  function renderText(value){
    var text=escapeHtml(value).replace(/\r\n?/g,'\n');
    text=text.replace(/\[([^\]]{1,180})\]\((https?:\/\/[^\s)]+)\)/g,function(_,label,url){
      return '<a href="'+url+'" target="_blank" rel="noopener noreferrer">'+label+'</a>';
    });
    text=text.replace(/\*\*([^*\n]{1,300})\*\*/g,'<strong>$1</strong>');
    text=text.replace(/(^|[^*])\*([^*\n]{1,300})\*/g,'$1<em>$2</em>');
    text=text.replace(/\x60([^\x60\n]{1,300})\x60/g,'<code>$1</code>');
    text=text.replace(/^### (.+)$/gm,'<strong>$1</strong>');
    text=text.replace(/^## (.+)$/gm,'<strong>$1</strong>');
    text=text.replace(/^\s*[-*] (.+)$/gm,'• $1');
    return text.split(/\n{2,}/).map(function(paragraph){return '<p>'+paragraph.replace(/\n/g,'<br>')+'</p>';}).join('');
  }
  function addAssistantActions(bubble,messageId,messageText){
    var actions=document.createElement('div');
    actions.className='hc-ai-message-actions';
    var copy=document.createElement('button');
    copy.type='button';copy.title='Copy answer';copy.setAttribute('aria-label','Copy assistant answer');
    copy.innerHTML='<i class="fa-regular fa-copy" aria-hidden="true"></i>';
    copy.addEventListener('click',function(){
      var value=String(messageText||'');
      function copied(){
        copy.innerHTML='<i class="fa-solid fa-check" aria-hidden="true"></i>';
        copy.title='Copied';showToast('Answer copied');
        window.setTimeout(function(){copy.innerHTML='<i class="fa-regular fa-copy" aria-hidden="true"></i>';copy.title='Copy answer';},1300);
      }
      if(navigator.clipboard&&navigator.clipboard.writeText){
        navigator.clipboard.writeText(value).then(copied).catch(function(){fallbackCopy(value,copied);});
      }else fallbackCopy(value,copied);
    });
    var helpful=document.createElement('button');
    helpful.type='button';helpful.title='Helpful';helpful.setAttribute('aria-label','Mark answer helpful');
    helpful.setAttribute('aria-pressed','false');
    helpful.innerHTML='<i class="fa-regular fa-thumbs-up" aria-hidden="true"></i>';
    var notHelpful=document.createElement('button');
    notHelpful.type='button';notHelpful.title='Not helpful';notHelpful.setAttribute('aria-label','Mark answer not helpful');
    notHelpful.setAttribute('aria-pressed','false');
    notHelpful.innerHTML='<i class="fa-regular fa-thumbs-down" aria-hidden="true"></i>';
    async function vote(button,other,value){
      helpful.disabled=true;notHelpful.disabled=true;
      try{
        var result=await api(
          '/v1/public/ai-conversations/'+encodeURIComponent(conversationId)+'/messages/'+encodeURIComponent(messageId)+'/feedback',
          'POST',
          {visitorKey:visitorId,sessionId:sessionId,helpful:value}
        );
        helpful.setAttribute('aria-pressed',value?'true':'false');
        notHelpful.setAttribute('aria-pressed',value?'false':'true');
        helpful.classList.toggle('is-selected',value);
        notHelpful.classList.toggle('is-selected',!value);
        showToast('Thank you for your feedback');
        if(result&&Number.isFinite(Number(result.total)))bubble.dataset.hcFeedbackTotal=String(result.total);
      }catch(error){
        showToast(error.message||'Your feedback could not be saved.');
      }finally{
        helpful.disabled=false;notHelpful.disabled=false;
      }
    }
    helpful.addEventListener('click',function(){vote(helpful,notHelpful,true);});
    notHelpful.addEventListener('click',function(){vote(notHelpful,helpful,false);});
    actions.append(copy,helpful,notHelpful);
    bubble.appendChild(actions);
  }
  function fallbackCopy(value,done){
    var area=document.createElement('textarea');
    area.value=String(value||'');area.setAttribute('readonly','');
    area.style.position='fixed';area.style.opacity='0';area.style.pointerEvents='none';
    document.body.appendChild(area);area.select();
    try{var ok=document.execCommand('copy');if(ok)done();else showToast('Could not copy answer');}
    catch(error){showToast('Could not copy answer');}
    area.remove();
  }
  function appendMessage(message){
    if(!message)return false;
    var sequence=Number(message.conversationSequence||message.conversation_sequence||0);
    var messageId=String(message.messageId||message.message_id||'');
    if(sequence&&sequence<=lastSequence)return false;
    if(messageId){
      var existing=msgs.querySelectorAll('[data-hc-message-id]');
      for(var i=0;i<existing.length;i++){if(existing[i].dataset.hcMessageId===messageId)return false;}
    }
    var role=String(message.senderType||message.sender_type||message.role||'assistant');
    var isUser=role==='visitor'||role==='customer'||role==='user';
    var isAssistant=role==='assistant';
    var bubble=document.createElement('div');
    bubble.className='hc-ai-msg '+(isUser?'user':role==='agent'?'agent':'bot');
    if(messageId)bubble.dataset.hcMessageId=messageId;
    if(sequence)bubble.dataset.hcSequence=String(sequence);
    var content=document.createElement('div');
    content.className='hc-ai-message-content';content.innerHTML=renderText(message.content||'');
    bubble.appendChild(content);
    if(isAssistant&&messageId)addAssistantActions(bubble,messageId,message.content||'');
    var attachments=Array.isArray(message.attachments)?message.attachments:[];
    if(attachments.length){
      var attachmentList=document.createElement('div');attachmentList.className='hc-ai-attachment-list';
      attachments.forEach(function(item){
        var attachmentId=String(item.attachmentId||'');
        var fileName=String(item.fileName||'Attachment');
        if(!attachmentId)return;
        if(item.scanStatus==='clean'){
          var download=document.createElement('button');download.type='button';
          download.className='hc-ai-attachment-download';download.dataset.hcGuestAttachmentId=attachmentId;
          download.dataset.hcGuestAttachmentName=fileName;
          download.textContent='Download '+fileName;
          attachmentList.appendChild(download);
        }else{
          var pending=document.createElement('span');pending.className='hc-ai-attachment-pending';
          pending.textContent=fileName+' · '+(item.scanStatus==='rejected'?'Blocked by security review':'Security review pending');
          attachmentList.appendChild(pending);
        }
      });
      if(attachmentList.childNodes.length)bubble.appendChild(attachmentList);
    }
    msgs.appendChild(bubble);
    if(sequence)lastSequence=Math.max(lastSequence,sequence);
    updateHeaderActions();
    scrollBottom(false);
    if(isAssistant&&supportMode==='ai'&&document.hidden&&'Notification'in window&&Notification.permission==='granted'){
      try{new Notification('HelpCenter assistant',{body:String(message.content||'').replace(/\s+/g,' ').slice(0,120),tag:'hc-ai-'+String(conversationId)});}catch(e){}
    }
    if(!isUser)lastAssistantAt=Date.now();
    return !isUser;
  }
  function scrollBottom(force){
    if(force){msgs.scrollTop=msgs.scrollHeight;return;}
    var distance=msgs.scrollHeight-msgs.scrollTop-msgs.clientHeight;
    if(distance<=180)msgs.scrollTop=msgs.scrollHeight;
  }
  async function api(path,method,body){
    var response=await fetch(path,{
      method:method||'GET',
      headers:Object.assign({'Accept':'application/json'},body?{'Content-Type':'application/json'}:{}),
      body:body?JSON.stringify(body):undefined,
      credentials:'same-origin',cache:'no-store'
    });
    var payload=await response.json().catch(function(){return {};});
    if(!response.ok){
      var error=new Error(payload.message||payload.error&&payload.error.message||'The assistant is temporarily unavailable.');
      error.status=response.status;error.code=payload.code||payload.error&&payload.error.code||'';throw error;
    }
    return payload.data||{};
  }
  function messagesPath(){return '/v1/public/ai-conversations/'+encodeURIComponent(conversationId)+'/messages';}
  async function ensureConversation(){
    if(conversationId){
      try{
        var existingQuery='?visitorKey='+encodeURIComponent(visitorId)+'&sessionId='+encodeURIComponent(sessionId)+'&after=0&limit=1';
        await api(messagesPath()+existingQuery,'GET');
        return conversationId;
      }catch(error){
        if(error.status!==404&&error.status!==409)throw error;
        forgetConversation(conversationId);conversationId='';
      }
    }
    var titles=readJson(titleKey,{});
    var conversation=await api('/v1/public/ai-conversations','POST',{
      visitorKey:visitorId,sessionId:sessionId,title:titles[sessionId]||'New conversation'
    });
    if(!conversation.conversationId)throw new Error('The assistant conversation could not be opened.');
    rememberConversation(conversation.conversationId);
    return conversationId;
  }
  function showWelcome(){msgs.replaceChildren();if(welcome)msgs.appendChild(welcome);}
  function setSupportStatus(message){
    if(!supportStatus)return;
    supportStatus.textContent=String(message||'');
    supportStatus.hidden=!message;
  }
  function setHumanSendRetryStatus(message){
    if(!supportStatus)return;
    supportStatus.replaceChildren();
    var label=document.createElement('span');
    label.textContent=String(message||'Your reply could not be confirmed.');
    var retry=document.createElement('button');
    retry.type='button';retry.className='hc-ai-retry-send';
    retry.textContent='Retry sending';
    retry.addEventListener('click',function(){
      if(pendingHumanSend)sendHumanMessage(pendingHumanSend.content,true);
    });
    supportStatus.append(label,retry);
    supportStatus.hidden=false;
  }
  function isRetryableHumanSendError(error){
    return !error||!error.status||error.status>=500||
      ['conversation_write_conflict','message_persistence_failed','message_confirmation_failed',
       'attachment_link_failed','attachment_transfer_failed'].indexOf(error.code)>=0;
  }
  function showAiMode(){
    stopVisitorTyping();supportMode='ai';liveChatId='';ticketId='';ticketEmailMasked='';
    if(livePresence)livePresence.hidden=true;
    if(liveTypingNotice)liveTypingNotice.hidden=true;
    if(escalationWrap)escalationWrap.hidden=true;
    if(ticketVerifyWrap)ticketVerifyWrap.hidden=true;
    if(msgs)msgs.hidden=false;
    if(form)form.hidden=false;
    if(attachBtn)attachBtn.hidden=false;
    if(attachBtn)attachBtn.disabled=uploadingAttachments;
    if(humanBtn)humanBtn.hidden=false;
    if(aiReturnBtn)aiReturnBtn.hidden=true;
    if(alertToggle){alertToggle.hidden=true;alertToggle.disabled=true;}
    if(alertSettings)alertSettings.hidden=true;
    if(input){input.disabled=false;input.maxLength=1200;input.placeholder='Ask anything about our Help Center…';}
    if(send)send.disabled=false;
    setSupportStatus('');
    updateHeaderActions();
  }
  function showHumanMode(mode){
    supportMode=mode;hasHumanSupport=true;
    if(livePresence)livePresence.hidden=mode!=='live';
    if(liveTypingNotice)liveTypingNotice.hidden=true;
    if(mode==='live')refreshLiveActivity().catch(function(){});
    if(escalationWrap)escalationWrap.hidden=true;
    if(ticketVerifyWrap)ticketVerifyWrap.hidden=true;
    if(msgs)msgs.hidden=false;
    if(form)form.hidden=false;
    if(attachBtn)attachBtn.hidden=false;
    if(attachBtn)attachBtn.disabled=uploadingAttachments;
    if(humanBtn)humanBtn.hidden=true;
    if(aiReturnBtn)aiReturnBtn.hidden=false;
    if(alertToggle){alertToggle.hidden=false;alertToggle.disabled=false;}
    if(input){
      input.disabled=false;input.maxLength=5000;
      input.placeholder=mode==='ticket'?'Reply to your support ticket…':'Message the support team…';
    }
    if(send)send.disabled=false;
    updateHeaderActions();
    if(pendingHumanSend){
      setHumanSendRetryStatus('A previous reply may already have been saved. Retry it to confirm delivery.');
    }
  }
  function showEscalationForm(){
    if(humanBtn)humanBtn.hidden=true;
    if(escalationWrap)escalationWrap.hidden=false;
    if(ticketVerifyWrap)ticketVerifyWrap.hidden=true;
    if(msgs)msgs.hidden=true;
    if(form)form.hidden=true;
    if(attachBtn)attachBtn.hidden=true;
    if(supportStatus)supportStatus.hidden=true;
    if(guestNameInput)guestNameInput.focus();
  }
  function showTicketVerification(ticket){
    stopVisitorTyping();supportMode='ticket';
    if(livePresence)livePresence.hidden=true;
    if(liveTypingNotice)liveTypingNotice.hidden=true;
    ticketId=ticket.ticketId;
    ticketEmailMasked=ticket.emailMasked||ticket.guestEmailMasked||'your email address';
    if(msgs)msgs.hidden=true;
    if(form)form.hidden=true;
    if(attachBtn)attachBtn.hidden=true;
    if(escalationWrap)escalationWrap.hidden=true;
    if(ticketVerifyWrap)ticketVerifyWrap.hidden=false;
    if(ticketVerifyDescription)ticketVerifyDescription.textContent='We sent a six-digit code to '+ticketEmailMasked+'. The code expires in 10 minutes.';
    if(humanBtn)humanBtn.hidden=true;
    if(aiReturnBtn)aiReturnBtn.hidden=false;
    if(alertToggle){alertToggle.hidden=false;alertToggle.disabled=false;}
    if(ticketCodeInput){ticketCodeInput.value='';ticketCodeInput.focus();}
    setSupportStatus('Ticket '+(ticket.ticketNumber||'')+' is ready. Verify your email to continue the conversation.');
    updateHeaderActions();
  }
  function ticketEndpoint(){
    return '/v1/public/guest-tickets/'+encodeURIComponent(ticketId)+'/messages';
  }
  function liveEndpoint(){
    return '/v1/public/live-chats/'+encodeURIComponent(liveChatId)+'/messages';
  }
  function aiAttachmentsEndpoint(){
    return '/v1/public/ai-conversations/'+encodeURIComponent(conversationId)+'/attachments';
  }
  function liveAttachmentsEndpoint(){
    return '/v1/public/live-chats/'+encodeURIComponent(liveChatId)+'/attachments';
  }
  function ticketAttachmentsEndpoint(){
    return '/v1/public/guest-tickets/'+encodeURIComponent(ticketId)+'/attachments';
  }
  function stagedAttachmentsEndpoint(){
    return supportMode==='ticket'?ticketAttachmentsEndpoint():supportMode==='live'?liveAttachmentsEndpoint():aiAttachmentsEndpoint();
  }
  function stagedAttachmentQuery(){
    return '?visitorKey='+encodeURIComponent(visitorId)+'&sessionId='+encodeURIComponent(sessionId);
  }
  function renderStagedAttachments(){
    if(!stagedFiles)return;
    if(!stagedAttachments.length&&!uploadingAttachments){stagedFiles.hidden=true;stagedFiles.replaceChildren();return;}
    stagedFiles.hidden=false;
    var heading=document.createElement('div');heading.className='hc-ai-staged-files-heading';
    var caption=document.createElement('span');
    caption.textContent=supportMode==='ai'?'Files ready to share with support':'Files ready to send with your next reply';
    var count=document.createElement('small');count.textContent=stagedAttachments.length+'/5';
    heading.append(caption,count);
    var list=document.createElement('div');list.className='hc-ai-staged-files-list';
    stagedAttachments.forEach(function(item){
      var row=document.createElement('div');row.className='hc-ai-staged-file';
      var fileName=document.createElement('span');fileName.className='hc-ai-staged-file-name';fileName.textContent=item.fileName||'Attachment';
      var size=document.createElement('small');size.textContent=Math.max(1,Math.round(Number(item.byteSize||0)/1024))+' KB';
      var remove=document.createElement('button');remove.type='button';remove.className='hc-ai-staged-file-remove';
      remove.dataset.hcRemoveAttachment=String(item.attachmentId||'');remove.setAttribute('aria-label','Remove '+(item.fileName||'attachment'));
      remove.innerHTML='<i class="fa-solid fa-xmark" aria-hidden="true"></i>';
      row.append(fileName,size,remove);list.appendChild(row);
    });
    stagedFiles.replaceChildren(heading,list);
    if(uploadingAttachments){
      var uploading=document.createElement('small');uploading.className='hc-ai-uploading-label';
      uploading.textContent='Uploading file…';stagedFiles.appendChild(uploading);
    }
  }
  async function refreshStagedAttachments(){
    if(!conversationId||!visitorId||!sessionId)return;
    if(supportMode==='ticket'&&ticketVerifyWrap&&!ticketVerifyWrap.hidden)return;
    try{
      var result=await api(stagedAttachmentsEndpoint()+stagedAttachmentQuery(),'GET');
      stagedAttachments=Array.isArray(result.items)?result.items:[];
      renderStagedAttachments();
    }catch(error){
      if(error.status===404||error.status===409){stagedAttachments=[];renderStagedAttachments();}
    }
  }
  function updateUploadProgress(done,total,name){
    if(!uploadProgress)return;
    uploadProgress.hidden=false;
    var label=uploadProgress.querySelector('.hc-ai-upload-progress-head small');
    var percent=uploadProgress.querySelector('.hc-ai-upload-progress-head b');
    var track=uploadProgress.querySelector('.hc-ai-upload-track span');
    if(label)label.textContent='Uploading '+(name||'attachment')+' ('+done+' of '+total+')';
    if(percent)percent.textContent=Math.round(done/Math.max(1,total)*100)+'%';
    if(track)track.style.width=(done/Math.max(1,total)*100)+'%';
  }
  async function stageGuestFiles(fileList){
    var files=Array.prototype.slice.call(fileList||[]);
    if(!files.length||uploadingAttachments)return;
    if(stagedAttachments.length+files.length>5){showToast('You can attach up to five files per support conversation.');return;}
    for(var i=0;i<files.length;i++){
      var file=files[i];
      if(file.size<1||file.size>10*1024*1024){showToast('Each file must be between 1 byte and 10 MB.');return;}
      if(['application/pdf','image/jpeg','image/png','image/gif','image/webp','text/plain'].indexOf(file.type)===-1){showToast('Only PDF, JPG, PNG, GIF, WebP and TXT files are supported.');return;}
    }
    uploadingAttachments=true;if(attachBtn)attachBtn.disabled=true;renderStagedAttachments();
    try{
      if(supportMode==='ai')await ensureConversation();
      var endpoint=stagedAttachmentsEndpoint();
      for(var index=0;index<files.length;index++){
        var fileToUpload=files[index],formData=new FormData();
        formData.append('visitorKey',visitorId);formData.append('sessionId',sessionId);formData.append('file',fileToUpload);
        updateUploadProgress(index,files.length,fileToUpload.name);
        var response=await fetch(endpoint,{method:'POST',credentials:'same-origin',cache:'no-store',body:formData});
        var payload=await response.json().catch(function(){return {};});
        if(!response.ok)throw new Error(payload.message||'The attachment could not be uploaded.');
        stagedAttachments.push(payload.data);
        updateUploadProgress(index+1,files.length,fileToUpload.name);renderStagedAttachments();
      }
      showToast('Files uploaded. They will be scanned before anyone can download them.');
    }catch(error){showToast(error.message||'The attachment could not be uploaded.');}
    finally{
      uploadingAttachments=false;if(attachBtn)attachBtn.disabled=false;
      if(uploadProgress)uploadProgress.hidden=true;
      if(fileInput)fileInput.value='';renderStagedAttachments();
    }
  }
  async function removeStagedAttachment(attachmentId){
    var item=stagedAttachments.find(function(value){return value.attachmentId===attachmentId;});
    if(!item||uploadingAttachments)return;
    try{
      await api(stagedAttachmentsEndpoint(),'DELETE',{visitorKey:visitorId,sessionId:sessionId,attachmentId:attachmentId});
      stagedAttachments=stagedAttachments.filter(function(value){return value.attachmentId!==attachmentId;});
      renderStagedAttachments();
    }catch(error){showToast(error.message||'The staged attachment could not be removed.');}
  }
  async function downloadGuestAttachment(attachmentId,fileName){
    var path='/v1/public/attachments/'+encodeURIComponent(attachmentId)+stagedAttachmentQuery();
    var response=await fetch(path,{credentials:'same-origin',cache:'no-store'});
    if(!response.ok){var problem=await response.json().catch(function(){return {};});throw new Error(problem.message||'The attachment is still being checked or is unavailable.');}
    var blobUrl=URL.createObjectURL(await response.blob()),link=document.createElement('a');
    link.href=blobUrl;link.download=fileName||'attachment';document.body.append(link);link.click();link.remove();
    window.setTimeout(function(){URL.revokeObjectURL(blobUrl);},1500);
  }
  function liveActivityEndpoint(){
    return '/v1/public/live-chats/'+encodeURIComponent(liveChatId)+'/activity';
  }
  function liveTypingEndpoint(){
    return '/v1/public/live-chats/'+encodeURIComponent(liveChatId)+'/typing';
  }
  async function refreshLiveActivity(){
    if(supportMode!=='live'||!liveChatId||panel.hidden)return;
    var currentChat=liveChatId;
    var query='?visitorKey='+encodeURIComponent(visitorId)+'&sessionId='+encodeURIComponent(sessionId);
    var activity=await api(liveActivityEndpoint()+query,'GET');
    if(supportMode!=='live'||liveChatId!==currentChat)return;
    if(livePresence){
      var presenceText='';
      if(activity.status==='waiting'){
        var available=Number(activity.availableAgentCount||0);
        presenceText=available===1?'1 agent available':available+' agents available';
      }else if(activity.status==='accepted'){
        var name=String(activity.agentName||'Support agent').trim()||'Support agent';
        presenceText=name+' · '+(activity.agentOnline?'Online':'Offline');
      }else{
        presenceText='';
      }
      livePresence.textContent=presenceText;
      livePresence.hidden=!presenceText;
      livePresence.classList.toggle('is-online',activity.status==='accepted'&&activity.agentOnline===true);
    }
    if(liveTypingNotice){
      liveTypingNotice.hidden=activity.agentTyping!==true;
      liveTypingNotice.textContent=activity.agentTyping===true?'Support agent is typing…':'';
    }
  }
  function publishVisitorTyping(isTyping){
    if(supportMode!=='live'||!liveChatId)return Promise.resolve();
    return api(liveTypingEndpoint(),'POST',{
      visitorKey:visitorId,sessionId:sessionId,isTyping:Boolean(isTyping)
    }).catch(function(){});
  }
  function stopVisitorTyping(){
    if(visitorTypingTimer!==null){window.clearTimeout(visitorTypingTimer);visitorTypingTimer=null;}
    if(visitorTypingActive){
      visitorTypingActive=false;
      publishVisitorTyping(false);
    }
  }
  function scheduleVisitorTyping(){
    if(supportMode!=='live'||!liveChatId||!String(input.value||'').trim())return;
    var now=Date.now();
    if(!visitorTypingActive||now-lastVisitorTypingSent>=1800){
      visitorTypingActive=true;lastVisitorTypingSent=now;
      publishVisitorTyping(true);
    }
    if(visitorTypingTimer!==null)window.clearTimeout(visitorTypingTimer);
    visitorTypingTimer=window.setTimeout(stopVisitorTyping,2600);
  }
  function messageQuery(after){
    return '?visitorKey='+encodeURIComponent(visitorId)+'&sessionId='+encodeURIComponent(sessionId)+
      '&after='+(Number(after)||0)+'&limit=100';
  }
  async function loadHumanTranscript(){
    msgs.replaceChildren();lastSequence=0;
    await refreshMessages(0);
    scrollBottom(true);
  }
  async function restoreEscalationState(){
    if(!conversationId)return false;
    try{
      var state=await api(
        '/v1/public/ai-conversations/'+encodeURIComponent(conversationId)+'/escalation?visitorKey='+
        encodeURIComponent(visitorId)+'&sessionId='+encodeURIComponent(sessionId),
        'GET'
      );
      var live=state.liveChat;
      if(live&&(live.status==='waiting'||live.status==='accepted'||live.status==='ended')){
        liveChatId=live.liveChatId;ticketId='';
        showHumanMode('live');
        setSupportStatus(live.status==='accepted'
          ?'An agent has joined the conversation. You can reply here.'
          :live.status==='waiting'
            ?'Your request is in the support queue. You can send up to three messages while you wait.'
            :'This support conversation has ended. You can review the transcript.');
        await loadHumanTranscript();
        await refreshStagedAttachments();
        return true;
      }
      if(live&&live.status==='expired'&&state.ticket){
        ticketId=state.ticket.ticketId;
        if(state.ticket.accessVerificationRequired){
          showTicketVerification(state.ticket);
          return true;
        }
        showHumanMode('ticket');
        setSupportStatus('Ticket '+state.ticket.ticketNumber+' · Email verified. You can continue replying here.');
        await loadHumanTranscript();
        await refreshStagedAttachments();
        return true;
      }
      return false;
    }catch(error){
      if(error.status===404)return false;
      showToast(error.message||'Your support status could not be restored.');
      return false;
    }
  }
  async function refreshEscalationStatus(){
    if(!conversationId)return;
    try{
      var state=await api(
        '/v1/public/ai-conversations/'+encodeURIComponent(conversationId)+'/escalation?visitorKey='+
        encodeURIComponent(visitorId)+'&sessionId='+encodeURIComponent(sessionId),
        'GET'
      );
      var live=state.liveChat;
      if(!live)return;
      if(supportMode==='live'&&live.status==='accepted'){
        setSupportStatus('An agent has joined the conversation. You can reply here.');
      }
      if(live.status==='expired'&&state.ticket){
        ticketId=state.ticket.ticketId;
        if(state.ticket.accessVerificationRequired){
          if(!(supportMode==='ticket'&&ticketVerifyWrap&&!ticketVerifyWrap.hidden))showTicketVerification(state.ticket);
        }else if(supportMode!=='ticket'){
          showHumanMode('ticket');
          setSupportStatus('Ticket '+state.ticket.ticketNumber+' · Email verified. You can continue replying here.');
          await loadHumanTranscript();
        }else{
          supportMode='ticket';
          setSupportStatus('Ticket '+state.ticket.ticketNumber+' · Email verified. You can continue replying here.');
        }
      }
    }catch(error){
      if(error.status!==404)console.warn('HelpCenter support status refresh failed',error);
    }
  }
  async function openHumanSupport(){
    if(!conversationId){
      try{await ensureConversation();}catch(error){showToast(error.message);return;}
    }
    var restored=await restoreEscalationState();
    if(restored)return;
    showAiMode();
    showEscalationForm();
  }
  async function submitEscalation(event){
    if(event)event.preventDefault();
    if(busy||!conversationId)return;
    if(!escalationForm.reportValidity())return;
    var keyName='hc_ai_handoff_'+conversationId;
    var idempotencyKey='';
    try{idempotencyKey=localStorage.getItem(keyName)||'';}catch(e){}
    if(!/^[A-Za-z0-9_-]{16,64}$/.test(idempotencyKey)){
      idempotencyKey=newId().replace(/-/g,'');
      try{localStorage.setItem(keyName,idempotencyKey);}catch(e){}
    }
    busy=true;if(escalationSubmit)escalationSubmit.disabled=true;
    try{
      var result=await api(
        '/v1/public/ai-conversations/'+encodeURIComponent(conversationId)+'/escalate',
        'POST',
        {
          visitorKey:visitorId,
          sessionId:sessionId,
          name:guestNameInput.value.trim(),
          email:guestEmailInput.value.trim(),
          issue:guestIssueInput.value.trim(),
          idempotencyKey:idempotencyKey,
          attachmentIds:stagedAttachments.map(function(item){return item.attachmentId;})
        }
      );
      liveChatId=result.liveChatId;
      if(!liveChatId)throw new Error('The support request could not be confirmed.');
      rememberSession(sessionId,guestIssueInput.value.trim().replace(/\s+/g,' ').slice(0,55));
      ticketId='';
      showHumanMode('live');
      setSupportStatus(result.status==='accepted'
        ?'An agent has joined the conversation. You can reply here.'
        :'Your request is in the support queue. You can send up to three messages while you wait.');
      stagedAttachments=[];renderStagedAttachments();
      await loadHumanTranscript();
      await refreshStagedAttachments();
      startPolling();
      showToast('Your request has been sent to the support team.');
    }catch(error){
      setSupportStatus(error.message||'Your support request could not be sent.');
      if(error.status===409&&error.code==='ai_escalation_unavailable'){
        await restoreEscalationState();
      }
    }finally{
      busy=false;if(escalationSubmit)escalationSubmit.disabled=false;
    }
  }
  async function verifyGuestTicket(event){
    if(event)event.preventDefault();
    if(!ticketId||!ticketVerifyForm||!ticketVerifyForm.reportValidity())return;
    busy=true;if(ticketVerifySubmit)ticketVerifySubmit.disabled=true;
    try{
      await api('/v1/public/guest-tickets/'+encodeURIComponent(ticketId)+'/verify','POST',{
        visitorKey:visitorId,sessionId:sessionId,code:ticketCodeInput.value.trim()
      });
      showHumanMode('ticket');
      setSupportStatus('Your email is verified. You can continue replying to ticket support.');
      await loadHumanTranscript();
      startPolling();
      showToast('Email verified. Your ticket is ready.');
    }catch(error){
      setSupportStatus(error.message||'The email code could not be verified.');
    }finally{
      busy=false;if(ticketVerifySubmit)ticketVerifySubmit.disabled=false;
    }
  }
  async function resendGuestTicketOtp(){
    if(!ticketId||busy)return;
    busy=true;if(ticketResend)ticketResend.disabled=true;
    try{
      var result=await api('/v1/public/guest-tickets/'+encodeURIComponent(ticketId)+'/otp','POST',{
        visitorKey:visitorId,sessionId:sessionId
      });
      if(ticketVerifyDescription)ticketVerifyDescription.textContent='A new code was sent to '+(result.emailMasked||ticketEmailMasked)+'. It expires in 10 minutes.';
      setSupportStatus('A new verification code has been sent.');
    }catch(error){
      setSupportStatus(error.message||'A new code could not be sent.');
    }finally{
      busy=false;if(ticketResend)ticketResend.disabled=false;
    }
  }
  async function sendHumanMessage(value,retry){
    var text=String(value||'').trim(),attachmentSnapshot=stagedAttachments.slice();
    if(busy)return;
    if(pendingHumanSend){
      var selectedIds=attachmentSnapshot.map(function(item){return item.attachmentId;});
      var pendingIds=pendingHumanSend.attachmentIds.slice();
      var sameAttachments=selectedIds.length===pendingIds.length&&selectedIds.every(function(id,index){return id===pendingIds[index];});
      if(!retry&&(text!==pendingHumanSend.content||!sameAttachments)){
        setHumanSendRetryStatus('Your previous reply may already have been saved. Retry it before sending a different reply.');
        return;
      }
      text=pendingHumanSend.content;
      attachmentSnapshot=pendingHumanSend.attachments;
    }else{
      if(text.length<1&&attachmentSnapshot.length===0)return;
      pendingHumanSend={
        content:text,
        clientMessageId:newId().replace(/-/g,''),
        attachmentIds:attachmentSnapshot.map(function(item){return item.attachmentId;}),
        attachments:attachmentSnapshot
      };
    }
    var pending=pendingHumanSend;
    stopVisitorTyping();busy=true;send.disabled=true;input.disabled=true;
    if(retry)setSupportStatus('Retrying your reply…');
    try{
      var path=supportMode==='ticket'?ticketEndpoint():liveEndpoint();
      var saved=await api(path,'POST',{
        visitorKey:visitorId,sessionId:sessionId,content:pending.content,
        clientMessageId:pending.clientMessageId,attachmentIds:pending.attachmentIds
      });
      if(saved.conversationSequence){
        appendMessage({
          senderType:'visitor',content:pending.content,messageId:saved.messageId,
          conversationSequence:saved.conversationSequence,
          attachments:pending.attachments.map(function(item){return {
            attachmentId:item.attachmentId,fileName:item.fileName,contentType:item.contentType,
            byteSize:item.byteSize,scanStatus:item.scanStatus||'pending'
          };})
        });
      }else{
        await refreshMessages(lastSequence);
      }
      pendingHumanSend=null;
      stagedAttachments=stagedAttachments.filter(function(item){
        return pending.attachmentIds.indexOf(item.attachmentId)===-1;
      });
      renderStagedAttachments();
      if(input.value.trim()===pending.content){input.value='';input.style.height='auto';}
      if(supportMode==='live')await refreshEscalationStatus();
      setSupportStatus(supportMode==='live'?'Your message was sent to the support team.':'Your ticket reply was sent.');
    }catch(error){
      if(isRetryableHumanSendError(error)){
        setHumanSendRetryStatus((error&&error.message)||'Your reply could not be confirmed. Please retry the same message.');
      }else{
        pendingHumanSend=null;
        setSupportStatus((error&&error.message)||'Your reply could not be sent.');
      }
    }finally{
      busy=false;send.disabled=false;input.disabled=false;input.focus();
    }
  }
  async function returnToHumanSupport(){
    if(!conversationId)return;
    var restored=await restoreEscalationState();
    if(!restored)showToast('No active human-support conversation was found.');
  }
  async function switchBackToAi(){
    if(pendingHumanSend){showToast('Retry the pending support reply before returning to the AI assistant.');return;}
    stopPolling();
    showAiMode();
    msgs.replaceChildren();lastSequence=0;
    try{
      var query=messageQuery(0);
      var history=await api(messagesPath()+query,'GET');
      (history.messages||[]).forEach(appendMessage);
      if(!history.messages||!history.messages.length)showWelcome();
      await refreshStagedAttachments();
      startPolling();
      scrollBottom(true);
    }catch(error){setStatus(error.message||'The AI conversation could not be restored.');}
  }
  async function refreshMessages(after){
    if(!conversationId)return false;
    if(polling){pollAgain=true;return false;}
    polling=true;
    try{
      var path=supportMode==='ticket'?ticketEndpoint():supportMode==='live'?liveEndpoint():messagesPath();
      var query=messageQuery(after);
      var result=await api(path+query,'GET');
      var gotAssistant=false,gotAgent=false;
      (result.messages||[]).forEach(function(message){
        var added=appendMessage(message);
        if(added&&String(message.senderType||message.sender_type||'')==='assistant')gotAssistant=true;
        if(added&&String(message.senderType||message.sender_type||'')==='agent')gotAgent=true;
      });
      if(gotAgent&&!document.hidden&&!panel.hidden)playSupportSound(false);
      return gotAssistant||gotAgent;
    }finally{
      polling=false;
      if(pollAgain){pollAgain=false;refreshMessages(lastSequence).catch(function(){});}
    }
  }
  function stopPolling(){if(pollTimer!==null)window.clearInterval(pollTimer);pollTimer=null;if(visitorTypingTimer!==null){window.clearTimeout(visitorTypingTimer);visitorTypingTimer=null;}if(visitorTypingActive){visitorTypingActive=false;publishVisitorTyping(false);}}
  function startPolling(){
    stopPolling();
    pollTimer=window.setInterval(function(){
      if(conversationId&&!panel.hidden){
        var verifying=supportMode==='ticket'&&ticketVerifyWrap&&!ticketVerifyWrap.hidden;
        if(!verifying)refreshMessages(lastSequence).catch(function(){});
        if(supportMode==='live')refreshLiveActivity().catch(function(){});
        if(supportMode==='live'||supportMode==='ai')refreshEscalationStatus().catch(function(){});
      }
    },pollMs);
  }
  function updateHeaderActions(){
    var tools=$('hc-ai-header-tools');
    if(supportMode!=='ai'){
      if(historyToggle)historyToggle.hidden=true;
      if(historyWrap)historyWrap.hidden=true;
      if(newBtn)newBtn.hidden=true;
      if(aiReturnBtn)aiReturnBtn.hidden=false;
      if(ticketReturnBtn)ticketReturnBtn.hidden=true;
      if(tools)tools.hidden=false;
      return;
    }
    if(aiReturnBtn)aiReturnBtn.hidden=true;
    if(ticketReturnBtn)ticketReturnBtn.hidden=!hasHumanSupport;
    if(humanBtn)humanBtn.hidden=false;
    var ids=readSessions();
    var otherAi=ids.filter(function(id){return id!==sessionId;});
    var count=msgs.querySelectorAll('.hc-ai-msg:not(.hc-ai-typing)').length;
    var canStartNew=count>=12;
    if(historyToggle){
      historyToggle.hidden=!otherAi.length;
      if(!otherAi.length&&historyWrap){historyWrap.hidden=true;historyToggle.setAttribute('aria-expanded','false');}
    }
    if(newBtn)newBtn.hidden=!canStartNew;
    if(tools)tools.hidden=!(otherAi.length||canStartNew);
  }
  function refreshConversationPicker(){
    if(!historySelect)return;
    var ids=readSessions(),titles=readJson(titleKey,{}),previous=historySelect.value;
    historySelect.replaceChildren(new Option('Select a conversation',''));
    ids.forEach(function(id){
      var label=String(titles[id]||'Conversation').slice(0,62);
      historySelect.add(new Option('AI · '+label,id));
    });
    if(ids.indexOf(sessionId)!==-1)historySelect.value=sessionId;
    else if(previous&&ids.indexOf(previous)!==-1)historySelect.value=previous;
    else historySelect.value='';
    updateHeaderActions();
  }
  async function loadHistory(){
    if(opening)return;
    showAiMode();
    opening=true;setStatus('Restoring conversation…');
    try{
      await ensureConversation();
      msgs.replaceChildren();lastSequence=0;
      var query=messageQuery(0);
      var history=await api(messagesPath()+query,'GET');
      var list=history.messages||[];
      if(list.length)list.forEach(appendMessage);
      else showWelcome();
      var titles=readJson(titleKey,{});
      rememberSession(sessionId,titles[sessionId]||'New conversation');
      await restoreEscalationState();
      await refreshStagedAttachments();
      setStatus('');scrollBottom(true);startPolling();
    }catch(error){setStatus(error.message||'Could not restore this conversation.');}
    finally{opening=false;}
  }
  function openAssistant(){
    panel.hidden=false;launch.hidden=true;root.classList.add('hc-ai-open');
    if(!opening)loadHistory();
    try{input.focus({preventScroll:true});}catch(e){input.focus();}
  }
  function closeAssistant(){
    stopVisitorTyping();panel.hidden=true;launch.hidden=false;root.classList.remove('hc-ai-open');stopPolling();launch.focus();
  }
  function newConversation(){
    if(busy||opening)return;
    if(pendingHumanSend){showToast('Retry the pending support reply before starting a new conversation.');return;}
    activeSession(newId());rememberSession(sessionId,'New conversation');
    showWelcome();refreshConversationPicker();input.value='';input.style.height='auto';lastSequence=0;
    if(!panel.hidden)loadHistory();
    showToast('New conversation started.');
  }
  async function sendQuestion(value){
    var text=String(value||'').trim();
    if(busy)return;
    if(supportMode!=='ai'){
      if(text.length<1&&stagedAttachments.length===0)return;
      await sendHumanMessage(text);return;
    }
    if(text.length<2)return;
    busy=true;send.disabled=true;input.disabled=true;
    if(pendingContent!==text||!pendingClientId){
      pendingContent=text;pendingClientId=newId().replace(/-/g,'');
    }
    var typing=document.createElement('div');
    typing.className='hc-ai-msg bot hc-ai-typing';
    typing.setAttribute('role','status');typing.setAttribute('aria-label','Assistant is preparing a response');
    typing.innerHTML='<span class="hc-ai-dot"></span><span class="hc-ai-dot"></span><span class="hc-ai-dot"></span>';
    try{
      await ensureConversation();
      var saved=await api(messagesPath(),'POST',{
        visitorKey:visitorId,sessionId:sessionId,content:text,clientMessageId:pendingClientId
      });
      if(saved.conversationSequence)appendMessage({senderType:'visitor',content:text,messageId:saved.messageId,conversationSequence:saved.conversationSequence});
      input.value='';input.style.height='auto';pendingClientId='';pendingContent='';
      if(welcome&&welcome.parentNode)welcome.remove();
      rememberSession(sessionId,text.replace(/\s+/g,' ').slice(0,55));
      msgs.appendChild(typing);scrollBottom(true);
      setStatus('Your question is saved. The assistant is preparing a reply…');
      var started=Date.now(),answered=false;
      while(Date.now()-started<120000&&!answered){
        await new Promise(function(resolve){window.setTimeout(resolve,2000);});
        if(panel.hidden)break;
        var oldSequence=lastSequence;
        var got=await refreshMessages(lastSequence);
        answered=!!got||lastSequence>oldSequence;
      }
      if(typing.parentNode)typing.remove();
      if(!answered)setStatus('Your question is saved. Reopen this chat to check for a reply.');
      else setStatus('');
    }catch(error){
      if(typing.parentNode)typing.remove();
      setStatus(error.message||'Your question could not be sent. Please try again.');
    }finally{
      busy=false;send.disabled=false;input.disabled=false;input.focus();refreshConversationPicker();
    }
  }

  visitorId=getVisitor();sessionId=getActiveSession();activeSession(sessionId);
  if(readSessions().indexOf(sessionId)===-1)rememberSession(sessionId,'New conversation');
  refreshConversationPicker();
  try{muted=localStorage.getItem('hc_ai_muted_v202')==='1';}catch(e){}
  function paintMute(){
    if(!muteToggle)return;
    muteToggle.innerHTML=muted?'<i class="fa-solid fa-volume-xmark"></i>':'<i class="fa-solid fa-volume-high"></i>';
    muteToggle.title=muted?'Unmute chat sound':'Mute chat sound';
  }
  function playSupportSound(force){
    if(muted&&!force)return;
    try{
      var AudioContextType=window.AudioContext||window.webkitAudioContext;
      if(!AudioContextType)return;
      var context=new AudioContextType(),oscillator=context.createOscillator(),gain=context.createGain();
      oscillator.type='sine';oscillator.frequency.setValueAtTime(740,context.currentTime);
      gain.gain.setValueAtTime(0.0001,context.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.12,context.currentTime+0.015);
      gain.gain.exponentialRampToValueAtTime(0.0001,context.currentTime+0.22);
      oscillator.connect(gain);gain.connect(context.destination);
      oscillator.start();oscillator.stop(context.currentTime+0.23);
      oscillator.onended=function(){context.close().catch(function(){});};
    }catch(e){}
  }
  function decodeVapidKey(value){
    var base64=String(value||'').replace(/-/g,'+').replace(/_/g,'/');
    base64+='='.repeat((4-base64.length%4)%4);
    var raw=window.atob(base64),output=new Uint8Array(raw.length);
    for(var i=0;i<raw.length;i++)output[i]=raw.charCodeAt(i);
    return output;
  }
  function setAlertStatus(message){
    if(alertStatus)alertStatus.textContent=String(message||'');
  }
  async function enableGuestPush(){
    if(!conversationId||!visitorId||!sessionId)throw new Error('Open your human-support conversation before enabling notifications.');
    if(!('Notification'in window)||!('serviceWorker'in navigator)||!('PushManager'in window)){
      throw new Error('This browser does not support background notifications.');
    }
    var permission=Notification.permission;
    if(permission!=='granted')permission=await Notification.requestPermission();
    if(permission!=='granted')throw new Error('Browser notification permission was not granted.');
    var config=await api('/v1/public/push/config','GET');
    if(!config.enabled||!config.publicKey)throw new Error('Background notifications are not configured on this HelpCenter yet.');
    var registration=await navigator.serviceWorker.register('/hc-public-push/sw.js',{scope:'/hc-public-push/'});
    if(!registration.active){
      var installing=registration.installing||registration.waiting;
      if(installing)await new Promise(function(resolve){
        if(installing.state==='activated'){resolve();return;}
        installing.addEventListener('statechange',function(){if(installing.state==='activated'||installing.state==='redundant')resolve();});
      });
    }
    var subscription=await registration.pushManager.getSubscription();
    if(!subscription){
      subscription=await registration.pushManager.subscribe({
        userVisibleOnly:true,
        applicationServerKey:decodeVapidKey(config.publicKey)
      });
    }
    var json=subscription.toJSON();
    await api('/v1/public/push/subscriptions','POST',{
      visitorKey:visitorId,
      sessionId:sessionId,
      endpoint:subscription.endpoint,
      keys:json.keys,
      expirationTime:subscription.expirationTime
    });
    if(alertDisable)alertDisable.hidden=false;
    if(alertEnable)alertEnable.hidden=true;
    setAlertStatus('Notifications are enabled for this support conversation. You will be alerted when an agent replies or joins.');
  }
  async function disableGuestPush(){
    if(!('serviceWorker'in navigator))return;
    var registration=await navigator.serviceWorker.getRegistration('/hc-public-push/');
    if(!registration)return;
    var subscription=await registration.pushManager.getSubscription();
    if(subscription){
      try{
        await api('/v1/public/push/subscriptions','DELETE',{
          visitorKey:visitorId,sessionId:sessionId,endpoint:subscription.endpoint
        });
      }finally{
        await subscription.unsubscribe().catch(function(){});
      }
    }
    if(alertEnable)alertEnable.hidden=false;
    if(alertDisable)alertDisable.hidden=true;
    setAlertStatus('Background notifications are disabled.');
  }
  function syncAlertControls(){
    if(!alertEnable||!alertDisable)return;
    var permission=('Notification'in window)?Notification.permission:'default';
    if(permission==='granted'&&('serviceWorker'in navigator)){
      navigator.serviceWorker.getRegistration('/hc-public-push/').then(function(registration){
        return registration?registration.pushManager.getSubscription():null;
      }).then(function(subscription){
        alertEnable.hidden=Boolean(subscription);
        alertDisable.hidden=!subscription;
        if(subscription)setAlertStatus('Notifications are enabled for this support conversation.');
      }).catch(function(){});
    }else{
      alertEnable.hidden=false;alertDisable.hidden=true;
    }
  }
  if(alertToggle)alertToggle.addEventListener('click',function(){
    if(!supportMode||supportMode==='ai')return;
    if(alertSettings)alertSettings.hidden=!alertSettings.hidden;
    if(!alertSettings.hidden)syncAlertControls();
  });
  if(alertEnable)alertEnable.addEventListener('click',function(){
    alertEnable.disabled=true;setAlertStatus('Requesting browser permission…');
    enableGuestPush().catch(function(error){setAlertStatus(error.message||'Notifications could not be enabled.');})
      .finally(function(){alertEnable.disabled=false;});
  });
  if(alertDisable)alertDisable.addEventListener('click',function(){
    alertDisable.disabled=true;
    disableGuestPush().catch(function(error){setAlertStatus(error.message||'Notifications could not be disabled.');})
      .finally(function(){alertDisable.disabled=false;});
  });
  if(alertTest)alertTest.addEventListener('click',function(){
    playSupportSound(true);setAlertStatus('Sound test played. Use the speaker control to mute or unmute chat sounds.');
  });
  paintMute();
  launch.addEventListener('click',openAssistant);
  close.addEventListener('click',closeAssistant);
  if(humanBtn)humanBtn.addEventListener('click',openHumanSupport);
  if(aiReturnBtn)aiReturnBtn.addEventListener('click',switchBackToAi);
  if(ticketReturnBtn)ticketReturnBtn.addEventListener('click',returnToHumanSupport);
  if(escalationForm)escalationForm.addEventListener('submit',submitEscalation);
  if(escalationCancel)escalationCancel.addEventListener('click',function(){
    showAiMode();
    if(msgs)msgs.hidden=false;
    if(form)form.hidden=false;
    input.focus();
  });
  if(ticketVerifyForm)ticketVerifyForm.addEventListener('submit',verifyGuestTicket);
  if(ticketResend)ticketResend.addEventListener('click',resendGuestTicketOtp);
  if(newBtn)newBtn.addEventListener('click',newConversation);
  if(historyToggle)historyToggle.addEventListener('click',function(){
    historyWrap.hidden=!historyWrap.hidden;
    historyToggle.setAttribute('aria-expanded',String(!historyWrap.hidden));
    if(!historyWrap.hidden){refreshConversationPicker();historySelect.focus();}
  });
  if(historySelect)historySelect.addEventListener('change',function(){
    var selected=historySelect.value;
    if(!selected||selected===sessionId)return;
    if(pendingHumanSend){
      historySelect.value=sessionId;
      showToast('Retry the pending support reply before switching conversations.');
      return;
    }
    stopPolling();activeSession(selected);showWelcome();
    if(!panel.hidden)loadHistory();
  });
  if(muteToggle)muteToggle.addEventListener('click',function(){
    muted=!muted;try{localStorage.setItem('hc_ai_muted_v202',muted?'1':'0');}catch(e){}paintMute();
  });
  form.addEventListener('submit',function(event){event.preventDefault();sendQuestion(input.value);});
  if(attachBtn&&fileInput){
    attachBtn.addEventListener('click',function(){if(!uploadingAttachments)fileInput.click();});
    fileInput.addEventListener('change',function(){stageGuestFiles(fileInput.files);});
  }
  if(stagedFiles)stagedFiles.addEventListener('click',function(event){
    var button=event.target.closest('[data-hc-remove-attachment]');
    if(button)removeStagedAttachment(button.dataset.hcRemoveAttachment);
  });
  msgs.addEventListener('click',function(event){
    var button=event.target.closest('[data-hc-guest-attachment-id]');
    if(button)downloadGuestAttachment(button.dataset.hcGuestAttachmentId,button.dataset.hcGuestAttachmentName)
      .catch(function(error){showToast(error.message||'The attachment is not ready to download.');});
  });
  input.addEventListener('input',function(){input.style.height='auto';input.style.height=Math.min(input.scrollHeight,140)+'px';if(supportMode==='live')scheduleVisitorTyping();});
  input.addEventListener('blur',function(){stopVisitorTyping();});
  input.addEventListener('keydown',function(event){
    if(event.key==='Enter'&&!event.shiftKey){event.preventDefault();form.requestSubmit();}
  });
  var prompts=root.querySelectorAll('[data-prompt]');
  for(var i=0;i<prompts.length;i++){
    prompts[i].addEventListener('click',function(){input.value=this.getAttribute('data-prompt')||'';form.requestSubmit();});
  }
  document.addEventListener('keydown',function(event){if(event.key==='Escape'&&!panel.hidden)closeAssistant();});
  document.addEventListener('visibilitychange',function(){if(!document.hidden&&!panel.hidden&&conversationId)refreshMessages(lastSequence).catch(function(){});});
  window.addEventListener('beforeunload',function(event){
    if(pendingHumanSend){event.preventDefault();event.returnValue='';}
  });
  window.addEventListener('pagehide',function(){stopVisitorTyping();stopPolling();});
  var pushOpenConversation=new URLSearchParams(window.location.search).get('hc-ai-open')||'';
  if(pushOpenConversation&&conversationId===pushOpenConversation)openAssistant();
  function updateViewport(){
    var viewport=window.visualViewport;
    var height=Math.round(viewport?viewport.height:window.innerHeight);
    var top=Math.max(0,Math.round(viewport?viewport.offsetTop:0));
    if(height>0){
      root.style.setProperty('--hc-ai-vvh',height+'px');
      root.style.setProperty('--hc-ai-vvtop',top+'px');
      root.style.setProperty('--hc-ai-vvbottom',Math.max(0,Math.round(window.innerHeight-height-top))+'px');
    }
    var focused=document.activeElement&&document.activeElement.id==='hc-ai-input';
    root.classList.toggle('hc-ai-keyboard-open',!!(focused&&viewport&&window.innerHeight-viewport.height>100));
  }
  updateViewport();
  window.addEventListener('resize',updateViewport,{passive:true});
  window.addEventListener('orientationchange',function(){window.setTimeout(updateViewport,120);});
  if(window.visualViewport){
    window.visualViewport.addEventListener('resize',updateViewport,{passive:true});
    window.visualViewport.addEventListener('scroll',updateViewport,{passive:true});
  }
  input.addEventListener('focus',function(){window.setTimeout(updateViewport,100);});
  input.addEventListener('blur',function(){window.setTimeout(updateViewport,100);});
})();
