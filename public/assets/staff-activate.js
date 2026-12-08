(() => {
"use strict";
const link=document.getElementById("activationLink"),status=document.getElementById("activationStatus");
const token=new URLSearchParams(location.search).get("token")||"";
function show(message,error=false){status.textContent=message;status.hidden=false;status.classList.toggle("error",error);}
if(!/^[A-Za-z0-9_-]{40,64}$/.test(token)){link.hidden=true;show("This invitation link is invalid. Ask an administrator to issue a new invitation.",true);return;}
const wordpressUrl=new URL("https://hckimg.site/support-agent/");
wordpressUrl.searchParams.set("invite",token);
link.href=wordpressUrl.toString();
const encoded=new URLSearchParams(location.hash.slice(1)).get("hc_assertion");
if(!encoded)return;
history.replaceState(null,"",location.pathname+location.search);
let assertion;
try{assertion=JSON.parse(encoded);}catch{show("The WordPress sign-in response is malformed. Restart activation.",true);return;}
if(!assertion||typeof assertion.payload!=="string"||typeof assertion.signature!=="string"){show("The WordPress sign-in response is invalid. Restart activation.",true);return;}
link.hidden=true;
show("Verifying your WordPress account and activating your staff access…");
fetch("/v1/invitations/accept",{method:"POST",credentials:"same-origin",cache:"no-store",headers:{"Content-Type":"application/json",Accept:"application/json"},body:JSON.stringify({token,assertion})})
.then(async response=>{const body=await response.json().catch(()=>({}));if(!response.ok)throw new Error(body.message||body.error||"Staff invitation activation failed.");return body.data||{};})
.then(data=>{if(!data.role)throw new Error("The activation response was incomplete.");show("Your staff account is active. Opening your workspace…");location.replace(["admin","supervisor"].includes(data.role)?"/admin.html":"/agent.html");})
.catch(error=>{show(error instanceof Error?error.message:"Staff invitation activation failed.",true);link.hidden=false;});
})();
