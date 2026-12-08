(() => {
 const path = window.location.pathname.replace(/\\/+$/, "") || "/";
 document.querySelectorAll("header a[href]").forEach(link => {
   let target;
   try { target = new URL(link.getAttribute("href"), window.location.origin).pathname.replace(/\\/+$/, "") || "/"; }
   catch { return; }
   if (target === path) link.setAttribute("aria-current", "page");
   else link.removeAttribute("aria-current");
 });
 document.body.classList.add("hc-customer-shell");
})();