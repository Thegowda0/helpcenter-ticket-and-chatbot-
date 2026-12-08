(() => {
"use strict";
const form=document.getElementById("staffLoginForm"),button=document.getElementById("submitButton"),error=document.getElementById("loginError");
form.addEventListener("submit",async event=>{
 event.preventDefault();error.hidden=true;button.disabled=true;button.textContent="Signing in…";
 try{
  const response=await fetch("/v1/session/staff-password",{method:"POST",credentials:"same-origin",cache:"no-store",headers:{"Content-Type":"application/json",Accept:"application/json"},body:JSON.stringify({email:form.email.value,password:form.password.value})});
  const body=await response.json().catch(()=>({}));
  if(!response.ok)throw new Error(body.message||body.error||"Sign-in failed. Check your details and try again.");
  const data=body.data||{};
  if(!data.principalId||!Array.isArray(data.roles))throw new Error("The sign-in response was incomplete.");
  location.replace(data.roles.some(role=>["admin","supervisor"].includes(role))?"/admin.html":"/agent.html");
 }catch(e){error.textContent=e.message;error.hidden=false;button.disabled=false;button.textContent="Sign in";}
});
})();
