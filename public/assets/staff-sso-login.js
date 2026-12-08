(() => {
"use strict";
const status=document.getElementById("ssoStatus"),button=document.getElementById("ssoButton");
function message(text,isError=false){status.textContent=text;status.classList.toggle("error",isError);}
async function start(){
 const assertionValue=new URLSearchParams(location.hash.slice(1)).get("hc_assertion");
 if(assertionValue){
  history.replaceState(null,"",location.pathname+location.search);
  let assertion;try{assertion=JSON.parse(assertionValue);}catch{throw new Error("The SSO response is malformed. Restart sign-in.");}
  if(!assertion||typeof assertion.payload!=="string"||typeof assertion.signature!=="string")throw new Error("The SSO response is invalid. Restart sign-in.");
  const response=await fetch("/v1/session/staff-exchange",{method:"POST",credentials:"same-origin",cache:"no-store",headers:{"Content-Type":"application/json",Accept:"application/json"},body:JSON.stringify({assertion})});
  const body=await response.json().catch(()=>({}));if(!response.ok)throw new Error(body.message||body.error||"SSO verification failed.");
  const session=await fetch("/v1/session",{credentials:"same-origin",cache:"no-store"}).then(r=>r.json());
  if(!session.data?.roles)throw new Error("Your staff role could not be verified.");
  location.replace(session.data.roles.some(role=>["admin","supervisor"].includes(role))?"/admin.html":"/agent.html");return;
 }
 const response=await fetch("/v1/auth/staff-sso-config",{credentials:"same-origin",cache:"no-store"});
 const body=await response.json().catch(()=>({}));if(!response.ok)throw new Error(body.message||"SSO configuration could not be loaded.");
 if(body.data?.enabled&&body.data.loginUrl){button.href=body.data.loginUrl;button.hidden=false;message("Your company SSO provider is ready. Continue to sign in.");}
 else message("Company SSO is not configured yet. Ask your HelpCenter administrator to configure the HTTPS SSO login URL and signed assertion callback.",true);
}
start().catch(error=>message(error.message,true));
})();
