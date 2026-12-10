(() => {
  "use strict";

  const $ = id => document.getElementById(id);
  const api = async (path, options = {}) => {
    const response = await fetch(path, {
      credentials: "same-origin",
      headers: { Accept: "application/json", ...(options.headers || {}) },
      ...options,
    });
    let payload = {};
    try { payload = await response.json(); } catch {}
    if (!response.ok) {
      const message = payload.message || payload.error_description || payload.error || "The request could not be completed.";
      throw new Error(message);
    }
    return payload.data ?? payload;
  };

  let idempotencyKey = null;

  function showMessage(message, kind) {
    const output = $("contactFormStatus");
    output.textContent = message;
    output.className = "hc-contact-form-msg " + (kind || "");
    output.hidden = false;
  }

  function revealContactForm() {
    const section = $("contactFormSection");
    section.hidden = false;
    section.scrollIntoView({ behavior: "smooth", block: "start" });
    window.setTimeout(() => $("contactName").focus({ preventScroll: true }), 300);
  }

  function hideContactForm() {
    $("contactFormSection").hidden = true;
    $("contactMethods").scrollIntoView({ behavior: "smooth", block: "start" });
  }

  function renderFaqs(items) {
    const section = $("contactFaqSection");
    const list = $("contactFaqList");
    list.replaceChildren();
    for (const faq of items) {
      const details = document.createElement("details");
      details.className = "hc-contact-faq-item";
      const summary = document.createElement("summary");
      summary.textContent = faq.question || "";
      const answer = document.createElement("div");
      answer.className = "hc-contact-faq-answer";
      answer.textContent = faq.answerMarkdown || "";
      details.append(summary, answer);
      list.append(details);
    }
    section.hidden = items.length === 0;
  }

  async function loadWorkspaceProfile() {
    try {
      const profile = await api("/v1/public/workspace-profile");
      const name = typeof profile.organizationName === "string" && profile.organizationName.trim()
        ? profile.organizationName.trim()
        : "HelpCenter";
      $("contactBrandName").textContent = name;
      $("contactFooterCopyright").textContent = "© " + new Date().getFullYear() + " · " + name;
      document.title = "Contact Support · " + name;
    } catch {
      // Static HelpCenter branding remains available when optional profile data cannot load.
    }
  }

  async function loadContactFaqs() {
    try {
      const data = await api("/v1/public/knowledge/faqs?placement=contact");
      renderFaqs(Array.isArray(data.items) ? data.items : []);
    } catch {
      renderFaqs([]);
    }
  }

  $("contactMethods").addEventListener("click", event => {
    const trigger = event.target.closest("[data-contact-show-form]");
    if (!trigger) return;
    event.preventDefault();
    revealContactForm();
  });

  $("contactFormClose").addEventListener("click", hideContactForm);

  $("contactForm").addEventListener("submit", async event => {
    event.preventDefault();
    const form = event.currentTarget;
    if (!form.reportValidity()) return;
    const button = $("contactSubmit");
    const original = button.innerHTML;
    button.disabled = true;
    button.innerHTML = '<i class="fa-solid fa-spinner fa-spin" aria-hidden="true"></i> Sending…';
    $("contactFormStatus").hidden = true;
    if (!idempotencyKey) idempotencyKey = crypto.randomUUID();

    const body = {
      name: $("contactName").value.trim(),
      email: $("contactEmail").value.trim(),
      subject: $("contactSubject").value.trim(),
      message: $("contactMessage").value.trim(),
      website: $("contactWebsite").value,
    };

    try {
      const result = await api("/v1/public/contact-inquiries", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Idempotency-Key": idempotencyKey,
        },
        body: JSON.stringify(body),
      });
      if (result.referenceCode && result.referenceCode !== "HC-RECEIVED") {
        showMessage("Your message has been received. Your reference is " + result.referenceCode + ". Our team can use this reference to follow up.", "success");
      } else {
        showMessage("Your message has been received. Our support team will follow up.", "success");
      }
      form.reset();
      idempotencyKey = null;
    } catch (error) {
      showMessage(error.message || "Your message could not be saved. Please try again.", "error");
    } finally {
      button.disabled = false;
      button.innerHTML = original;
    }
  });

  Promise.all([loadWorkspaceProfile(), loadContactFaqs()]);
})();
