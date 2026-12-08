(() => {
  const path = window.location.pathname.replace(/\\/+$/, "") || "/";
  const normalize = value => {
    try { return new URL(value, window.location.origin).pathname.replace(/\\/+$/, "") || "/"; }
    catch { return value; }
  };
  document.querySelectorAll("header.app-header nav a[href]").forEach(link => {
    const target = normalize(link.getAttribute("href"));
    const isCurrent = target === path || (target === "/admin.html" && path === "/admin/settings.html");
    if (isCurrent) link.setAttribute("aria-current", "page");
    else link.removeAttribute("aria-current");
  });
  document.body.classList.add("app-staff");
})();