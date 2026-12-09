(() => {
 const path=location.pathname.replace(/\/+$/,"")||"/";
 const normalize=value=>{try{return new URL(value,location.origin).pathname.replace(/\/+$/,"")||"/"}catch{return value}};
 document.querySelectorAll("header.app-header nav a[href]").forEach(link=>{const target=normalize(link.getAttribute("href"));const current=target===path||(target==="/admin.html"&&path==="/admin/settings.html");if(current)link.setAttribute("aria-current","page");else link.removeAttribute("aria-current")});
 document.body.classList.add("app-staff");
 const font=document.createElement("link");font.rel="stylesheet";font.href="https://cdnjs.cloudflare.com/ajax/libs/font-awesome/6.7.2/css/all.min.css";font.crossOrigin="anonymous";document.head.append(font);
 const rules=[[/sign out|log out/i,"fa-right-from-bracket"],[/refresh|reload/i,"fa-rotate"],[/notification/i,"fa-bell"],[/ticket/i,"fa-ticket"],[/live chat|chat/i,"fa-comments"],[/assign/i,"fa-user-plus"],[/transfer/i,"fa-arrow-right-arrow-left"],[/claim/i,"fa-hand"],[/close ticket|end chat/i,"fa-circle-check"],[/reopen/i,"fa-rotate-left"],[/archive/i,"fa-box-archive"],[/retention/i,"fa-shield-halved"],[/send reply|send/i,"fa-paper-plane"],[/search/i,"fa-magnifying-glass"],[/save/i,"fa-floppy-disk"],[/available/i,"fa-headset"],[/earlier messages|load more/i,"fa-chevron-up"],[/operations/i,"fa-chart-line"],[/administration|admin/i,"fa-sliders"],[/agent workspace/i,"fa-headset"],[/settings/i,"fa-gear"],[/account security/i,"fa-lock"],[/customer portal/i,"fa-house"],[/realtime/i,"fa-tower-broadcast"],[/knowledge base/i,"fa-book-open"],[/delivery/i,"fa-truck"],[/attachments/i,"fa-paperclip"],[/staff/i,"fa-users"],[/sla/i,"fa-stopwatch"],[/retention/i,"fa-shield-halved"],[/reliability/i,"fa-heart-pulse"],[/mark all/i,"fa-check-double"],[/dead.?letter/i,"fa-triangle-exclamation"],[/replay|retry/i,"fa-rotate-right"],[/purge|delete/i,"fa-trash"],[/export|download/i,"fa-download"],[/upload|import/i,"fa-upload"],[/create|new /i,"fa-plus"],[/edit|update/i,"fa-pen"],[/view|details/i,"fa-eye"],[/filter/i,"fa-filter"],[/clear/i,"fa-eraser"],[/test/i,"fa-vial"],[/preview/i,"fa-magnifying-glass"],[/policy|sla/i,"fa-scale-balanced"],[/working hours|schedule/i,"fa-calendar-days"],[/webhook/i,"fa-plug"],[/email/i,"fa-envelope"],[/sms|text message/i,"fa-comment-sms"],[/web push|push/i,"fa-mobile-screen-button"],[/knowledge/i,"fa-book-open"],[/article/i,"fa-file-lines"],[/attachment|file/i,"fa-paperclip"],[/user|customer|agent/i,"fa-user"],[/security|password/i,"fa-shield-halved"],[/search/i,"fa-magnifying-glass"],[/test notification/i,"fa-bell"],[/enable browser/i,"fa-bell"]]; 
 const apply=root=>(root.matches?.("button,a")?[root]:[]).concat([...root.querySelectorAll?.("button,a")||[]]).forEach(el=>{if(el.querySelector(":scope > .fa-icon"))return;const label=[el.getAttribute("aria-label"),el.getAttribute("title"),el.textContent].filter(Boolean).join(" ").trim();const hit=rules.find(([re])=>re.test(label))||(el.className&&String(el.className).includes("ticket")?[/./,"fa-ticket"]:el.hasAttribute("data-chat-queue")?[/./,"fa-comments"]:el.hasAttribute("data-queue")?[/./,"fa-inbox"]:el.className&&String(el.className).includes("chat")?[/./,"fa-comments"]:null);if(!hit)return;const i=document.createElement("i");i.className="fa-solid "+hit[1]+" fa-icon";i.setAttribute("aria-hidden","true");el.prepend(i)});
 apply(document);new MutationObserver(records=>records.forEach(r=>r.addedNodes.forEach(n=>{if(n.nodeType===1)apply(n)}))).observe(document.body,{childList:true,subtree:true});

 async function loadWorkspaceIdentity(){
  try{
   const response=await fetch("/v1/public/workspace-profile",{method:"GET",credentials:"same-origin",cache:"no-store",headers:{Accept:"application/json"}});
   if(!response.ok)return;
   const payload=await response.json();
   const profile=payload&&payload.data?payload.data:{};
   const name=typeof profile.organizationName==="string"?profile.organizationName.trim():"";
   if(name.length<2||name.length>120)return;
   document.querySelectorAll("header.app-header .brand").forEach(brand=>{
    const textNode=Array.from(brand.childNodes).find(node=>node.nodeType===3&&node.textContent.trim());
    if(textNode)textNode.textContent=" "+name+" ";
    brand.setAttribute("aria-label",name+" agent workspace");
   });
   if(document.title.includes("HelpCenter"))document.title=document.title.replaceAll("HelpCenter",name);
   const main=document.querySelector("main");
   if(!main)return;
   let footer=main.querySelector(":scope > footer");
   if(!footer){footer=document.createElement("footer");main.append(footer);}
   footer.classList.add("workspace-profile-footer");
   footer.dataset.workspaceProfileFooter="true";
   footer.replaceChildren();
   const identity=document.createElement("span");
   identity.className="workspace-profile-identity";
   identity.textContent=name+" · Unified support operations";
   footer.append(identity);
   const contacts=document.createElement("div");
   contacts.className="workspace-profile-links";
   const email=typeof profile.supportEmail==="string"?profile.supportEmail.trim():"";
   if(/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)){
    const link=document.createElement("a");
    link.href="mailto:"+email;
    link.textContent=email;
    contacts.append(link);
   }
   let website="";
   try{
    const parsed=new URL(typeof profile.supportWebsite==="string"?profile.supportWebsite:"");
    if(parsed.protocol==="https:"&&!parsed.username&&!parsed.password)website=parsed.toString();
   }catch{}
   if(website){
    const link=document.createElement("a");
    link.href=website;
    link.target="_blank";
    link.rel="noopener noreferrer";
    link.textContent="Support website";
    contacts.append(link);
   }
   if(contacts.childElementCount)footer.append(contacts);
  }catch{
   // The workspace remains usable with its static identity if the profile
   // endpoint is unavailable.
  }
 }
 loadWorkspaceIdentity();
})();