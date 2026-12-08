(() => {
"use strict";
const form=document.getElementById("passwordForm"),button=document.getElementById("saveButton"),status=document.getElementById("status");
function show(text,error=false){status.textContent=text;status.hidden=false;status.classList.toggle("error",error);}
async function api(path,options={}){const response=await fetch(path,{...options,credentials:"same-origin",cache:"no-store",headers:{"Content-Type":"application/json",Accept:"application/json",...(options.headers||{})}});const body=await response.json().catch(()=>({}));if(!response.ok)throw new Error(body.message||body.error||"Request failed.");return body.data;}
(async()=>{try{const session=await api("/v1/session",{method:"GET"});if(!session.roles?.some(role=>["agent","supervisor","admin"].includes(role)))throw new Error("An active staff session is required.");}catch(error){form.hidden=true;show(error.message+" Sign in through the staff portal first.",true);}})();
form.addEventListener("submit",async event=>{event.preventDefault();status.hidden=true;if(form.password.value!==form.confirmPassword.value){show("The passwords do not match.",true);return;}button.disabled=true;button.textContent="Saving…";try{await api("/v1/session/staff-password",{method:"PUT",body:JSON.stringify({password:form.password.value})});form.reset();show("Password updated. You can now use the staff username and password sign-in page.");}catch(error){show(error.message,true);}finally{button.disabled=false;button.textContent="Save password";}});
})();
