(() => {
"use strict";
const form=document.getElementById("activationForm"),button=document.getElementById("activateButton"),status=document.getElementById("activationStatus");
const token=new URLSearchParams(location.search).get("token")||"";
function show(text,error=false){status.textContent=text;status.hidden=false;status.classList.toggle("error",error);}
if(!/^[A-Za-z0-9_-]{40,64}$/.test(token)){form.hidden=true;show("This invitation link is invalid. Ask an administrator to issue a new invitation.",true);return;}
form.addEventListener("submit",async event=>{
 event.preventDefault();status.hidden=true;
 const password=form.password.value,confirm=form.confirmPassword.value;
 if(password!==confirm){show("The passwords do not match.",true);return;}
 button.disabled=true;button.textContent="Activating…";
 try{
  const response=await fetch("/v1/invitations/accept-password",{method:"POST",credentials:"same-origin",cache:"no-store",headers:{"Content-Type":"application/json",Accept:"application/json"},body:JSON.stringify({token,password})});
  const body=await response.json().catch(()=>({}));if(!response.ok)throw new Error(body.message||body.error||"Invitation activation failed.");
  const role=body.data?.role;if(!role)throw new Error("The activation response was incomplete.");
  history.replaceState(null,"",location.pathname);
  show("Your staff account is active. Opening your workspace…");
  location.replace(["admin","supervisor"].includes(role)?"/admin.html":"/agent.html");
 }catch(error){show(error.message,true);button.disabled=false;button.textContent="Activate account";}
});
})();
