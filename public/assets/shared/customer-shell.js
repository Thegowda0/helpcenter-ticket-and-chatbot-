(() => {
 const path=location.pathname.replace(/\/+$/,"")||"/";
 document.querySelectorAll("header nav a[href]").forEach(a=>{let target;try{target=new URL(a.getAttribute("href"),location.origin).pathname.replace(/\/+$/,"")||"/"}catch{target=a.getAttribute("href")}if(target===path)a.setAttribute("aria-current","page")});
 const font=document.createElement("link");font.rel="stylesheet";font.href="https://cdnjs.cloudflare.com/ajax/libs/font-awesome/6.7.2/css/all.min.css";font.crossOrigin="anonymous";document.head.append(font);
 const rules=[[/sign out|log out/i,"fa-right-from-bracket"],[/notification/i,"fa-bell"],[/account|profile/i,"fa-user"],[/help article|knowledge|support portal/i,"fa-book-open"],[/my requests|ticket/i,"fa-ticket"],[/back/i,"fa-arrow-left"],[/search/i,"fa-magnifying-glass"],[/send|submit|save/i,"fa-paper-plane"],[/refresh|reload/i,"fa-rotate"],[/share/i,"fa-share-nodes"],[/print/i,"fa-print"],[/yes|helpful/i,"fa-thumbs-up"],[/not quite|no, it/i,"fa-thumbs-down"],[/contact support|live support|live agent|chat with/i,"fa-headset"],[/mark all/i,"fa-check-double"],[/load more|load older/i,"fa-chevron-down"],[/create.*ticket|new ticket/i,"fa-circle-plus"],[/new chat|start.*chat/i,"fa-comments"],[/attach|upload file/i,"fa-paperclip"],[/browse.*categor|explore topics/i,"fa-layer-group"],[/article|read more/i,"fa-file-lines"],[/open full page/i,"fa-arrow-up-right-from-square"],[/close|end chat/i,"fa-xmark"],[/feedback/i,"fa-comment-dots"]];
 const apply=root=>(root.matches?.("button,a")?[root]:[]).concat([...root.querySelectorAll?.("button,a")||[]]).forEach(el=>{if(el.querySelector(":scope > .fa-icon"))return;const label=[el.getAttribute("aria-label"),el.getAttribute("title"),el.textContent].filter(Boolean).join(" ").trim();const cls=String(el.className||"");const hit=rules.find(([re])=>re.test(label))||(cls.includes("ticket")?[/./,"fa-ticket"]:cls.includes("notification")?[/./,"fa-bell"]:cls.includes("category")?[/./,"fa-folder-open"]:cls.includes("article")?[/./,"fa-file-lines"]:null);if(!hit)return;const i=document.createElement("i");i.className="fa-solid "+hit[1]+" fa-icon";i.setAttribute("aria-hidden","true");el.prepend(i)});
 apply(document);new MutationObserver(records=>records.forEach(r=>r.addedNodes.forEach(n=>{if(n.nodeType===1)apply(n)}))).observe(document.body,{childList:true,subtree:true});
 document.body.classList.add("hc-customer-shell");
 document.body.classList.toggle("kb-page",!!document.querySelector(".kb-shell"));

 async function loadWorkspaceIdentity(){
  try{
   const response=await fetch("/v1/public/workspace-profile",{method:"GET",credentials:"same-origin",cache:"no-store",headers:{Accept:"application/json"}});
   if(!response.ok)return;
   const payload=await response.json();
   const profile=payload&&payload.data?payload.data:{};
   const name=typeof profile.organizationName==="string"?profile.organizationName.trim():"";
   if(name.length<2||name.length>120)return;
   document.querySelectorAll("header .brand,header .kb-brand").forEach(brand=>{
    const textNode=Array.from(brand.childNodes).find(node=>node.nodeType===3&&node.textContent.trim());
    if(textNode)textNode.textContent=" "+name+" ";
    else{
     const nameElement=Array.from(brand.querySelectorAll("span")).find(node=>!node.classList.contains("brand-mark"));
     if(nameElement)nameElement.textContent=name;
    }
    brand.setAttribute("aria-label",name+" support home");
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
   identity.textContent=name+" · Secure customer support";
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
   // Branding is progressive enhancement; a temporary profile API failure
   // must never block customer sign-in or the support portal.
  }
 }
 loadWorkspaceIdentity();
})();