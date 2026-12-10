(() => {
  "use strict";
  const boot=window.__HC_BOOTSTRAP__||{};
  const $=id=>document.getElementById(id);
  const esc=value=>String(value??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
  let creating=false,attemptKey=null,attemptFingerprint=null,attachmentPolicy=null;
  let toastTimer;
  function toast(message){const el=$("customerCreateTicketToast");el.textContent=message;el.classList.add("visible");clearTimeout(toastTimer);toastTimer=setTimeout(()=>el.classList.remove("visible"),3500);}
  function setStatus(message,isError=false){const el=$("customerTicketFormStatus");el.textContent=message;el.classList.toggle("error",isError);}
  async function api(path,options={}){
    const response=await fetch(path,{...options,credentials:"same-origin",cache:"no-store",headers:{"Content-Type":"application/json",...(options.headers||{})}});
    const body=await response.json().catch(()=>({}));
    if(response.status===401)throw new Error("Your customer session has expired. Please sign in again.");
    if(!response.ok)throw new Error(body.message||body.error||("Request failed ("+response.status+")"));
    return body.data;
  }
  function applyAttachmentPolicy(policy){
    const input=$("customerTicketFiles"),hint=$("customerTicketAttachmentHint");
    const max=Number(policy?.maxFileSizeMb),extensions=Array.isArray(policy?.allowedExtensions)?policy.allowedExtensions:[];
    if(!Number.isFinite(max)||max<1||max>10||!extensions.every(value=>typeof value==="string"&&/^[a-z0-9]{1,10}$/.test(value))) {
      throw new Error("Your store attachment settings are invalid.");
    }
    attachmentPolicy={maxFileSizeMb:max,allowedExtensions:[...new Set(extensions.map(value=>value.toLowerCase()))]};
    input.accept=attachmentPolicy.allowedExtensions.map(value=>"."+value).join(",");
    input.disabled=attachmentPolicy.allowedExtensions.length===0;
    hint.textContent=attachmentPolicy.allowedExtensions.length
      ? "Enabled file types: "+attachmentPolicy.allowedExtensions.map(value=>"."+value).join(", ")+". Files are security-scanned before downloads are enabled."
      : "Attachments are currently disabled by your support team.";
    updateFieldGuidance();
  }
  function validateFiles(files){
    if(files.length>5)throw new Error("Choose no more than five attachments.");
    if(!attachmentPolicy)throw new Error("Attachment settings have not loaded. Refresh the page and try again.");
    const maxBytes=attachmentPolicy.maxFileSizeMb*1024*1024;
    for(const file of files){
      if(file.size<1||file.size>maxBytes)throw new Error("Each attachment must be between 1 byte and "+attachmentPolicy.maxFileSizeMb+" MB.");
      const extension=String(file.name.split(".").pop()||"").toLowerCase();
      if(!attachmentPolicy.allowedExtensions.includes(extension))throw new Error("File type ."+extension+" is not enabled by your support team.");
    }
  }

  function renderCustomerCategories(items){
    const select=$("customerTicketCategory");
    const valid=Array.isArray(items)?items.filter(item=>item&&typeof item.value==="string"&&typeof item.label==="string"):[];
    if(!valid.length){
      select.innerHTML='<option value="">No support categories available</option>';
      select.disabled=true;
      return false;
    }
    select.innerHTML=valid.map(item=>'<option value="'+esc(item.value)+'">'+esc(item.label)+'</option>').join("");
    const preferred=valid.find(item=>item.value.includes("order"))||valid[0];
    select.value=preferred.value;
    select.disabled=false;
    return true;
  }

  function renderCustomerOrders(items){
    const container=$("customerTicketOrders"),status=$("customerTicketOrdersStatus");
    if(!Array.isArray(items)||!items.length){container.innerHTML='<p class="customer-order-empty">No recent store orders were found for this account.</p>';status.textContent="You can submit your request without linking an order.";return;}
    container.innerHTML=items.map(order=>{
      const date=order.date?new Date(order.date).toLocaleDateString(): "Date unavailable";
      const total=[order.currency,order.total].filter(Boolean).join(" ");
      const state=String(order.status||"").replace(/[-_]/g," ");
      const image=order.itemImage?'<img src="'+esc(order.itemImage)+'" alt="" loading="lazy">':'<span class="customer-order-image-placeholder"><i class="fa-solid fa-box" aria-hidden="true"></i></span>';
      return '<label class="customer-order-option"><input type="checkbox" name="relatedOrderIds" value="'+esc(order.id)+'"><span class="customer-order-image">'+image+'</span><span class="customer-order-copy"><strong>Order #'+esc(order.number)+'</strong><small>'+esc(date)+' · '+esc(state)+'</small><small>'+esc(order.itemName||"Order items")+(total?' · '+esc(total):'')+'</small></span><i class="fa-solid fa-check customer-order-check" aria-hidden="true"></i></label>';
    }).join("");
    status.textContent=items.length+" recent order"+(items.length===1?"":"s")+" available. Choose the order or orders related to this request.";
  }
  async function loadCustomerOrders(){
    const container=$("customerTicketOrders"),status=$("customerTicketOrdersStatus");
    try{
      const result=await api("/v1/customer/orders");
      renderCustomerCategories(result?.categories||[]);
      renderCustomerOrders(result?.items||[]);
      applyAttachmentPolicy(result?.attachmentPolicy);
    }catch(error){
      container.innerHTML='<p class="customer-order-empty">Order history is unavailable right now.</p>';
      status.textContent="Your recent order list could not be loaded.";
      attachmentPolicy=null;
      $("customerTicketFiles").disabled=true;
      $("customerTicketAttachmentHint").textContent="Attachment settings could not be loaded. Refresh the page and try again.";
      const categorySelect=$("customerTicketCategory");
      categorySelect.innerHTML='<option value="">Support categories could not be loaded. Refresh and try again.</option>';
      categorySelect.disabled=true;
    }
  }

  function updateFieldGuidance(){
    const subject=$("customerTicketSubject"),concern=$("customerTicketConcern"),files=Array.from($("customerTicketFiles").files||[]);
    $("customerTicketSubjectCount").textContent=subject.value.length+" / 200 characters";
    $("customerTicketConcernCount").textContent=concern.value.length.toLocaleString()+" / 12,000 characters";
    const summary=$("customerTicketFilesSummary");
    if(!files.length){summary.textContent=attachmentPolicy?"No files selected · maximum 5 files, "+attachmentPolicy.maxFileSizeMb+" MB each.":"Attachment settings are loading.";summary.classList.remove("has-files");return;}
    const total=files.reduce((sum,file)=>sum+file.size,0);
    summary.textContent=files.length+" file"+(files.length===1?"":"s")+" selected · "+(total/1024/1024).toFixed(2)+" MB total";
    summary.classList.add("has-files");
  }
  async function start(){
    if(!boot.principalId){$("authNotice").hidden=false;return;}
    $("createTicketView").hidden=false;
    const signOut=document.querySelector("[data-sign-out]");if(signOut)signOut.hidden=false;
    document.querySelector("[data-sign-out]")?.addEventListener("click",async()=>{try{await fetch("/v1/session/logout",{method:"POST",credentials:"same-origin",headers:{"Content-Type":"application/json"},body:"{}"});}finally{location.assign("/");}});
    await loadCustomerOrders();
  }
  $("customerTicketSubject").addEventListener("input",updateFieldGuidance);
  $("customerTicketConcern").addEventListener("input",updateFieldGuidance);
  $("customerTicketFiles").addEventListener("change",updateFieldGuidance);
  updateFieldGuidance();
  $("customerCreateTicketForm").addEventListener("submit",async event=>{
    event.preventDefault();if(creating)return;
    const subject=$("customerTicketSubject").value.trim(),category=$("customerTicketCategory").value,initialConcern=$("customerTicketConcern").value.trim(),priority=$("customerTicketPriority").value;
    const files=Array.from($("customerTicketFiles").files||[]);
    if(subject.length<5){setStatus("Enter a subject with at least 5 characters.",true);return;}
    if(subject.length>200){setStatus("Subject must be 200 characters or fewer.",true);return;}
    if(initialConcern.length<10){setStatus("Describe your concern in at least 10 characters.",true);return;}
    if(initialConcern.length>12000){setStatus("Description must be 12,000 characters or fewer.",true);return;}
    if(!category){setStatus("Support categories have not loaded. Refresh the page and try again.",true);return;}
    try{validateFiles(files);}catch(error){setStatus(error.message,true);return;}
    const relatedOrderIds=Array.from(document.querySelectorAll("#customerTicketOrders input[name='relatedOrderIds']:checked")).map(input=>input.value);
    const fingerprint=JSON.stringify({subject,category,initialConcern,priority,relatedOrderIds,files:files.map(f=>[f.name,f.size,f.type,f.lastModified])});
    if(!attemptKey||fingerprint!==attemptFingerprint){attemptKey=crypto.randomUUID?crypto.randomUUID():("ticket-"+Date.now()+"-"+Math.random().toString(36).slice(2));attemptFingerprint=fingerprint;}
    creating=true;const button=$("customerCreateTicketSubmit");button.disabled=true;button.innerHTML='<i class="fa-solid fa-spinner fa-spin" aria-hidden="true"></i> Creating request…';setStatus("Creating your request securely…");
    try{
      const created=await api("/v1/tickets",{method:"POST",headers:{"Idempotency-Key":attemptKey},body:JSON.stringify({subject,category,initialConcern,priority,relatedOrderIds})});
      let attachmentWarning=false;
      if(files.length){
        try{
          const uploadKey=crypto.randomUUID?crypto.randomUUID():("files-"+Date.now()+"-"+Math.random().toString(36).slice(2));
          const attachmentIds=await window.HCAttachments.upload(created.humanConversationId,files,uploadKey,"customerTicketFormStatus");
          await api("/v1/conversations/"+encodeURIComponent(created.humanConversationId)+"/messages",{method:"POST",headers:{"Idempotency-Key":uploadKey},body:JSON.stringify({content:"",attachmentIds,messageKind:"message"})});
          window.HCAttachments.clear(uploadKey);
        }catch(error){attachmentWarning=true;setStatus("Your request was created, but one or more attachments could not be added: "+error.message,true);}
      }
      attemptKey=null;attemptFingerprint=null;
      const query=new URLSearchParams({id:created.ticketId,created:"1"});if(attachmentWarning)query.set("attachmentWarning","1");
      setStatus("Request created. Opening your request…");
      location.assign("/customer/ticket.html?"+query.toString());
    }catch(error){setStatus(error.message||"Unable to create your request. Please try again.",true);toast(error.message||"Request creation failed.");}
    finally{creating=false;button.disabled=false;button.innerHTML='<i class="fa-solid fa-paper-plane" aria-hidden="true"></i> Submit request';}
  });
  start().catch(error=>{setStatus(error.message,true);$("createTicketView").hidden=false;});
})();