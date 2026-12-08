(() => {
"use strict";
const $=id=>document.getElementById(id);
const esc=value=>String(value??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
const date=value=>{const d=new Date(value);return Number.isNaN(d.getTime())?"—":d.toLocaleDateString(undefined,{year:"numeric",month:"long",day:"numeric"});};
async function api(path){const response=await fetch(path,{credentials:"same-origin",cache:"no-store",headers:{Accept:"application/json"}});const body=await response.json().catch(()=>({}));if(response.status===401)throw new Error("Your session expired. Please sign in again.");if(!response.ok)throw new Error(body.message||body.error||"Unable to load your account ("+response.status+").");return body.data;}
async function load(){const profile=await api("/v1/customer/profile");const name=profile.displayName||"Customer";const email=profile.email||"No verified email on file";$("displayName").textContent=name;$("email").textContent=email;$("avatar").textContent=(name.trim()[0]||"C").toUpperCase();$("nameDetail").textContent=name;$("emailDetail").textContent=email;$("statusDetail").textContent=profile.status||"Unknown";$("createdAt").textContent=date(profile.createdAt);$("accountStatus").textContent=profile.status||"Unknown";if(profile.status!=="active")$("accountStatus").classList.add("inactive");$("accountView").hidden=false;}
$("pageError").hidden=true;
document.querySelector("[data-sign-out]")?.addEventListener("click",async()=>{try{await fetch("/v1/session/logout",{method:"POST",credentials:"same-origin",headers:{"Content-Type":"application/json"},body:"{}"});}finally{location.assign("/");}});
load().catch(error=>{$("accountView").hidden=false;$("pageError").textContent=error.message;$("pageError").hidden=false;});
})();