(() => {
"use strict";
const $=id=>document.getElementById(id),params=new URLSearchParams(location.hash.slice(1));
let token=params.get("token")||sessionStorage.getItem("hc_org_invitation_token")||"";
if(token)sessionStorage.setItem("hc_org_invitation_token",token);
history.replaceState(null,"",location.pathname+location.search);
async function api(path,options={}){const response=await fetch(path,{...options,credentials:"same-origin",cache:"no-store",headers:{"Content-Type":"application/json",...(options.headers||{})}});const body=await response.json().catch(()=>({}));if(!response.ok)throw new Error(body.message||"Request failed ("+response.status+")");return body.data;}
function notice(title,message){$("inviteNotice").querySelector("strong").textContent=title;$("inviteNotice").querySelector("p").textContent=message;}
async function start(){if(!token){notice("Invitation link missing","Open the complete invitation link sent by your organization administrator.");return;}try{await api("/v1/session");notice("Ready to accept","You are signed in. Accept to add this account to the organization.");$("acceptInvitation").disabled=false;}catch{notice("Sign in required","Sign in to HelpCenter with the exact email address that received this invitation, then reopen this invitation link.");}}
$("acceptInvitation").addEventListener("click",async()=>{const button=$("acceptInvitation");button.disabled=true;$("inviteResult").textContent="Accepting invitation…";try{const data=await api("/v1/organization-invitations/accept",{method:"POST",body:JSON.stringify({token})});sessionStorage.removeItem("hc_org_invitation_token");$("inviteResult").textContent="Invitation accepted. Your organization role is "+data.role+". You can now continue to HelpCenter.";button.textContent="Go to HelpCenter";button.disabled=false;button.onclick=()=>location.assign("/");}catch(error){$("inviteResult").textContent=error.message;button.disabled=false;}});
start();
})();