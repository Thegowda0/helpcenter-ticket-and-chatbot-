(() => {
"use strict";
const boot=window.__HC_AGENT_BOOTSTRAP__||window.__HC_BOOTSTRAP__||{};
const token=boot.sessionToken||"";
const cache=new Map();
const esc=value=>String(value??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
async function upload(conversationId,files,attemptKey,statusId){
 if(!files.length)return [];
 if(files.length>5)throw new Error("Choose no more than five files.");
 const fingerprint=Array.from(files,file=>[file.name,file.size,file.type,file.lastModified].join(":")).join("|");
 const cached=cache.get(attemptKey);
 if(cached&&cached.fingerprint!==fingerprint)throw new Error("The selected files changed. Start a new message attempt.");
 const ids=cached?cached.ids.slice():[];
 if(ids.length>files.length)throw new Error("The selected files changed. Start a new message attempt.");
 const status=document.getElementById(statusId||"attachmentStatus");
 for(let i=ids.length;i<files.length;i++){
  if(status)status.textContent="Uploading "+(i+1)+" of "+files.length+"…";
  const file=files[i];if(file.size<1||file.size>10*1024*1024)throw new Error("Each attachment must be between 1 byte and 10 MB.");
  if(!["application/pdf","image/jpeg","image/png","image/gif","image/webp","text/plain"].includes(file.type))throw new Error("Only PDF, JPG, PNG, GIF, WebP and TXT files are supported.");
  const form=new FormData();form.append("file",file);
  const response=await fetch("/v1/conversations/"+encodeURIComponent(conversationId)+"/attachments",{method:"POST",headers:{Authorization:"Bearer "+token},body:form});
  const body=await response.json().catch(()=>({}));if(!response.ok)throw new Error(body.message||"Attachment upload failed");
  ids.push(body.data.attachmentId);cache.set(attemptKey,{fingerprint,ids:ids.slice()});
 }
 if(status)status.textContent=files.length?"Uploaded "+files.length+" file(s). Security review is pending before downloads are enabled.":"";
 return ids;
}
function render(items){return (items||[]).map(item=>item.scanStatus==="clean"?'<button type="button" class="attachment-download" data-attachment-id="'+esc(item.attachmentId)+'" data-file-name="'+esc(item.fileName)+'">Download '+esc(item.fileName)+'</button>':'<span class="attachment-pending" role="status">'+esc(item.fileName)+' · Security review pending</span>').join("");}
async function download(id,name){
 const response=await fetch("/v1/attachments/"+encodeURIComponent(id),{headers:{Authorization:"Bearer "+token}});
 if(!response.ok){const body=await response.json().catch(()=>({}));throw new Error(body.message||"Attachment download failed");}
 const url=URL.createObjectURL(await response.blob()),link=document.createElement("a");link.href=url;link.download=name||"attachment";document.body.append(link);link.click();link.remove();setTimeout(()=>URL.revokeObjectURL(url),1500);
}
document.addEventListener("click",event=>{const button=event.target.closest("[data-attachment-id]");if(button)download(button.dataset.attachmentId,button.dataset.fileName).catch(error=>{const toast=document.getElementById("toast");if(toast){toast.textContent=error.message;toast.classList.add("visible");}});});
window.HCAttachments={upload,render,clear:attemptKey=>cache.delete(attemptKey)};
})();