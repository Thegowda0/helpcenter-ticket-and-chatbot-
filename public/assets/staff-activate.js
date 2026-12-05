(() => {
"use strict";
const status=document.getElementById("activationStatus");
const button=document.getElementById("activateButton");
const staffLink=document.getElementById("staffLink");
const params=new URLSearchParams(location.search);
const token=params.get("token")||"";
const assertion=window.__HC_IDENTITY_ASSERTION__;
function show(title,message){status.innerHTML="<strong></strong><p></p>";status.querySelector("strong").textContent=title;status.querySelector("p").textContent=message;}
if(!/^[A-Za-z0-9_-]{40,64}$/.test(token)){show("Invitation link is invalid","Ask an administrator to issue a new invitation.");return;}
if(!assertion||typeof assertion.payload!=="string"||typeof assertion.signature!=="string"){
 show("Verified sign-in is not connected yet","This invitation requires a signed identity assertion from the connected WordPress sign-in bridge. The bridge has not been installed on the live site. No account has been activated.");
 return;
}
button.hidden=false;
button.addEventListener("click",async()=>{
 button.disabled=true;show("Activating account","Verifying the invitation and creating your secure support session…");
 try{
  const response=await fetch("/v1/invitations/accept",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({token,assertion})});
  const body=await response.json().catch(()=>({}));
  if(!response.ok)throw new Error(body.message||body.error||"Invitation activation failed.");
  const data=body.data||{};
  if(!data.sessionToken||!data.principalId)throw new Error("The activation response was incomplete.");
  const isAdmin=data.role==="admin";
  const storageKey=isAdmin?"hc_admin_activation":"hc_agent_activation";
  sessionStorage.setItem(storageKey,JSON.stringify({sessionToken:data.sessionToken,principalId:data.principalId,principalType:isAdmin?"admin":"agent",roles:[data.role]}));
  history.replaceState(null,"",location.pathname);
  show("Account activated","Your staff account is ready. Continue to the correct workspace.");
  button.hidden=true;
  staffLink.href=isAdmin?"/admin.html":"/agent.html";
  staffLink.textContent=isAdmin?"Open admin dashboard":"Open agent workspace";
  staffLink.hidden=false;
 }catch(error){show("Activation failed",error.message);button.disabled=false;}
});
show("Identity verified","Your signed sign-in is ready. Select Activate account to continue.");
})();