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
  var humanBtn=$('hc-ai-human'),aiReturnBtn=$('hc-ai-ai-return');
  var escalationWrap=$('hc-ai-escalation'),escalationForm=$('hc-ai-escalation-form');
  var escalationCancel=$('hc-ai-escalation-cancel'),escalationSubmit=$('hc-ai-escalation-submit');
  var guestNameInput=$('hc-ai-guest-name'),guestEmailInput=$('hc-ai-guest-email'),guestIssueInput=$('hc-ai-guest-issue');
  var ticketVerifyWrap=$('hc-ai-ticket-verification'),ticketVerifyForm=$('hc-ai-ticket-verify-form');
  var ticketCodeInput=$('hc-ai-ticket-code'),ticketVerifyDescription=$('hc-ai-ticket-verify-description');
  var ticketVerifySubmit=$('hc-ai-ticket-verify-submit'),ticketResend=$('hc-ai-ticket-resend');
  var supportStatus=$('hc-ai-support-status');
  if(!panel||!launch||!form||!input||!send||!msgs)return;

  var visitorKeyName=root.dataset.visitorKey||'hc_ai_visitor_v202';
  var historyKey=root.dataset.historyKey||'hc_ai_sessions_v202';
  var sessionKey=root.dataset.sessionKey||'hc_ai_session_v202';
  var titleKey=historyKey+'_titles',timeKey=historyKey+'_timestamps';
  var conversationMapKey=historyKey+'_conversation_ids';
  var retentionMs=Math.max(1,parseInt(root.dataset.retentionHours||'24',10))*3600000;
  var pollMs=Math.max(1000,Math.min(10000,parseInt(root.dataset.pollMs||'2000',10)));
  var visitorId='',sessionId='',conversationId='',lastSequence=0,busy=false,opening=false;
  var supportMode='ai',liveChatId='',ticketId='',ticketEmailMasked='',supportStatusText='';
  var pollTimer=null,polling=false,pollAgain=false,pendingClientId='',pendingContent='',muted=false;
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
    supportMode='ai';liveChatId='';ticketId='';ticketEmailMasked='';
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
    var bubble=document.createElement('div');
    bubble.className='hc-ai-msg '+(isUser?'user':'bot');
    if(messageId)bubble.dataset.hcMessageId=messageId;
    if(sequence)bubble.dataset.hcSequence=String(sequence);
    var content=document.createElement('div');
    content.className='hc-ai-message-content';content.innerHTML=renderText(message.content||'');
    bubble.appendChild(content);
    if(!isUser&&messageId)addAssistantActions(bubble,messageId,message.content||'');
    msgs.appendChild(bubble);
    if(sequence)lastSequence=Math.max(lastSequence,sequence);
    updateHeaderActions();
    scrollBottom(false);
    if(!isUser&&document.hidden&&'Notification'in window&&Notification.permission==='granted'){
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
  async function refreshMessages(after){
    if(!conversationId)return false;
    if(polling){pollAgain=true;return false;}
    polling=true;
    try{
      var query='?visitorKey='+encodeURIComponent(visitorId)+'&sessionId='+encodeURIComponent(sessionId)+'&after='+(Number(after)||0)+'&limit=100';
      var result=await api(messagesPath()+query,'GET');
      var gotAssistant=false;
      (result.messages||[]).forEach(function(message){if(appendMessage(message))gotAssistant=true;});
      return gotAssistant;
    }finally{
      polling=false;
      if(pollAgain){pollAgain=false;refreshMessages(lastSequence).catch(function(){});}
    }
  }
  function stopPolling(){if(pollTimer!==null)window.clearInterval(pollTimer);pollTimer=null;}
  function startPolling(){
    stopPolling();
    pollTimer=window.setInterval(function(){
      if(conversationId&&!panel.hidden)refreshMessages(lastSequence).catch(function(){});
    },pollMs);
  }
  function updateHeaderActions(){
    var ids=readSessions();
    var otherAi=ids.filter(function(id){return id!==sessionId;});
    var count=msgs.querySelectorAll('.hc-ai-msg:not(.hc-ai-typing)').length;
    var canStartNew=count>=12;
    if(historyToggle){
      historyToggle.hidden=!otherAi.length;
      if(!otherAi.length&&historyWrap){historyWrap.hidden=true;historyToggle.setAttribute('aria-expanded','false');}
    }
    if(newBtn)newBtn.hidden=!canStartNew;
    var tools=$('hc-ai-header-tools');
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
    opening=true;setStatus('Restoring conversation…');
    try{
      await ensureConversation();
      msgs.replaceChildren();lastSequence=0;
      var query='?visitorKey='+encodeURIComponent(visitorId)+'&sessionId='+encodeURIComponent(sessionId)+'&after=0&limit=100';
      var history=await api(messagesPath()+query,'GET');
      var list=history.messages||[];
      if(list.length)list.forEach(appendMessage);
      else showWelcome();
      var titles=readJson(titleKey,{});
      rememberSession(sessionId,titles[sessionId]||'New conversation');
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
    panel.hidden=true;launch.hidden=false;root.classList.remove('hc-ai-open');stopPolling();launch.focus();
  }
  function newConversation(){
    if(busy||opening)return;
    activeSession(newId());rememberSession(sessionId,'New conversation');
    showWelcome();refreshConversationPicker();input.value='';input.style.height='auto';lastSequence=0;
    if(!panel.hidden)loadHistory();
    showToast('New conversation started.');
  }
  async function sendQuestion(value){
    var text=String(value||'').trim();
    if(text.length<2||busy)return;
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

  visitorId=getVisitor();sessionId=getActiveSession();
  if(readSessions().indexOf(sessionId)===-1)rememberSession(sessionId,'New conversation');
  refreshConversationPicker();
  try{muted=localStorage.getItem('hc_ai_muted_v202')==='1';}catch(e){}
  function paintMute(){
    if(!muteToggle)return;
    muteToggle.innerHTML=muted?'<i class="fa-solid fa-volume-xmark"></i>':'<i class="fa-solid fa-volume-high"></i>';
    muteToggle.title=muted?'Unmute chat sound':'Mute chat sound';
  }
  paintMute();
  launch.addEventListener('click',openAssistant);
  close.addEventListener('click',closeAssistant);
  if(newBtn)newBtn.addEventListener('click',newConversation);
  if(historyToggle)historyToggle.addEventListener('click',function(){
    historyWrap.hidden=!historyWrap.hidden;
    historyToggle.setAttribute('aria-expanded',String(!historyWrap.hidden));
    if(!historyWrap.hidden){refreshConversationPicker();historySelect.focus();}
  });
  if(historySelect)historySelect.addEventListener('change',function(){
    var selected=historySelect.value;
    if(!selected||selected===sessionId)return;
    stopPolling();activeSession(selected);showWelcome();
    if(!panel.hidden)loadHistory();
  });
  if(muteToggle)muteToggle.addEventListener('click',function(){
    muted=!muted;try{localStorage.setItem('hc_ai_muted_v202',muted?'1':'0');}catch(e){}paintMute();
  });
  form.addEventListener('submit',function(event){event.preventDefault();sendQuestion(input.value);});
  input.addEventListener('input',function(){input.style.height='auto';input.style.height=Math.min(input.scrollHeight,140)+'px';});
  input.addEventListener('keydown',function(event){
    if(event.key==='Enter'&&!event.shiftKey){event.preventDefault();form.requestSubmit();}
  });
  var prompts=root.querySelectorAll('[data-prompt]');
  for(var i=0;i<prompts.length;i++){
    prompts[i].addEventListener('click',function(){input.value=this.getAttribute('data-prompt')||'';form.requestSubmit();});
  }
  document.addEventListener('keydown',function(event){if(event.key==='Escape'&&!panel.hidden)closeAssistant();});
  document.addEventListener('visibilitychange',function(){if(!document.hidden&&!panel.hidden&&conversationId)refreshMessages(lastSequence).catch(function(){});});
  window.addEventListener('pagehide',stopPolling);
  if(window.visualViewport){
    var updateViewport=function(){
      var viewport=window.visualViewport;
      root.style.setProperty('--hc-ai-vvh',Math.round(viewport.height)+'px');
    };
    window.visualViewport.addEventListener('resize',updateViewport,{passive:true});
    window.visualViewport.addEventListener('scroll',updateViewport,{passive:true});
    input.addEventListener('focus',function(){window.setTimeout(updateViewport,100);});
    input.addEventListener('blur',function(){window.setTimeout(updateViewport,100);});
    updateViewport();
  }
})();
