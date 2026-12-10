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
  let uploadToken = null;
  let uploadedAttachment = null;
  let attachmentUploadPromise = null;
  let attachmentUploadError = null;
  let attachmentSelectionId = 0;

  async function uploadSelectedContactAttachment(file, selectionId) {
    const status = $("contactAttachmentStatus");
    if (file.size < 1 || file.size > 5 * 1024 * 1024) {
      throw new Error("Attachments must be between 1 byte and 5 MB.");
    }
    status.textContent = "Preparing secure upload…";
    const session = await api("/v1/public/contact-inquiries/upload-session", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({}),
    });
    if (selectionId !== attachmentSelectionId) return null;
    const token = session.uploadToken;
    const data = new FormData();
    data.append("file", file);
    status.textContent = "Checking and uploading file…";
    const attachment = await api("/v1/public/contact-inquiries/attachments", {
      method: "POST",
      headers: { "X-Contact-Upload-Token": token },
      body: data,
    });
    if (selectionId !== attachmentSelectionId) return null;
    uploadToken = token;
    uploadedAttachment = attachment;
    status.textContent = uploadedAttachment.fileName + " · security check passed";
    return uploadedAttachment;
  }

  $("hc-c-attachment").addEventListener("change", event => {
    attachmentSelectionId++;
    const selectionId = attachmentSelectionId;
    uploadedAttachment = null;
    uploadToken = null;
    attachmentUploadError = null;
    attachmentUploadPromise = null;
    idempotencyKey = null;
    const file = event.currentTarget.files?.[0];
    const status = $("contactAttachmentStatus");
    if (!file) {
      status.textContent = "";
      return;
    }
    attachmentUploadPromise = uploadSelectedContactAttachment(file, selectionId).catch(error => {
      if (selectionId === attachmentSelectionId) {
        attachmentUploadError = error;
        status.textContent = error.message || "The file could not be uploaded.";
      }
      return null;
    });
  });

  function showMessage(message, kind) {
    const output = $("hcContactMsg");
    output.textContent = message;
    output.className = "hc-contact-form-msg " + (kind || "");
    output.hidden = false;
  }

  function revealContactForm() {
    const section = $("contactFormSection");
    section.hidden = false;
    section.scrollIntoView({ behavior: "smooth", block: "start" });
    window.setTimeout(() => $("hc-c-name").focus({ preventScroll: true }), 300);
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
      const item = document.createElement("div");
      item.className = "hc-faq-item";
      const question = document.createElement("button");
      question.type = "button";
      question.className = "hc-faq-q";
      question.setAttribute("aria-expanded", "false");
      const label = document.createElement("span");
      label.textContent = faq.question || "";
      const icon = document.createElement("i");
      icon.className = "fa-solid fa-plus hc-faq-icon";
      icon.setAttribute("aria-hidden", "true");
      question.append(label, icon);
      const answer = document.createElement("div");
      answer.className = "hc-faq-a";
      answer.hidden = true;
      const answerInner = document.createElement("div");
      answerInner.className = "hc-faq-a-inner";
      answerInner.textContent = faq.answerMarkdown || "";
      answer.append(answerInner);
      item.append(question, answer);
      list.append(item);
    }
    section.hidden = items.length === 0;
  }

  async function loadWorkspaceProfile() {
    let profile;
    try {
      profile = await api("/v1/public/workspace-profile");
    } catch {
      profile = {
        organizationName: "HelpCenter",
        ticketsEnabled: false,
        liveChatUrl: "",
        showContactFaqs: true,
      };
    }
    const name = typeof profile.organizationName === "string" && profile.organizationName.trim()
      ? profile.organizationName.trim()
      : "HelpCenter";
    $("contactBrandName").textContent = name;
    $("contactFooterCopyright").textContent = "© " + new Date().getFullYear() + " · " + name;
    document.title = "Contact Support · " + name;

    const ticket = $("contactTicketCard");
    if (ticket) ticket.hidden = profile.ticketsEnabled === false;

    const liveChat = $("contactLiveChatCard");
    if (liveChat) {
      const liveChatUrl = typeof profile.liveChatUrl === "string" ? profile.liveChatUrl.trim() : "";
      liveChat.hidden = !liveChatUrl;
      if (liveChatUrl) liveChat.href = liveChatUrl;
    }

    const phone = $("contactPhoneCard");
    const phoneText = $("contactPhoneText");
    const supportPhone = typeof profile.supportPhone === "string" ? profile.supportPhone.trim() : "";
    if (phone && phoneText) {
      phone.hidden = !supportPhone;
      if (supportPhone) {
        phone.href = "tel:" + supportPhone.replace(/[^0-9+]/g, "");
        phoneText.textContent = supportPhone;
      }
    }

    const visibleCards = Array.from($("contactMethods").children).filter(card => !card.hidden);
    $("contactMethods").dataset.count = String(visibleCards.length);
    await loadContactFaqs(profile.showContactFaqs !== false);
  }

  async function loadContactFaqs(enabled = true) {
    if (!enabled) {
      renderFaqs([]);
      return;
    }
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
  $("contactForm").addEventListener("input", () => {
    // A changed form is a new logical submission; unchanged retries keep their original key.
    idempotencyKey = null;
  });

  $("contactFaqList").addEventListener("click", event => {
    const button = event.target.closest(".hc-faq-q");
    if (!button) return;
    const answer = button.nextElementSibling;
    const opening = button.getAttribute("aria-expanded") !== "true";
    button.setAttribute("aria-expanded", opening ? "true" : "false");
    const icon = button.querySelector(".hc-faq-icon");
    if (icon) icon.className = "fa-solid " + (opening ? "fa-minus" : "fa-plus") + " hc-faq-icon";
    if (answer) answer.hidden = !opening;
  });

  $("contactForm").addEventListener("submit", async event => {
    event.preventDefault();
    const form = event.currentTarget;
    if (!form.reportValidity()) return;
    const button = $("hcContactSubmit");
    const original = button.innerHTML;
    button.disabled = true;
    button.innerHTML = '<i class="fa-solid fa-spinner fa-spin" aria-hidden="true"></i> Sending…';
    $("hcContactMsg").hidden = true;
    if (!idempotencyKey) idempotencyKey = crypto.randomUUID();

    try {
      const selectedFile = $("hc-c-attachment").files?.[0];
      if (selectedFile && !uploadedAttachment) {
        if (attachmentUploadPromise) await attachmentUploadPromise;
        if (attachmentUploadError) throw attachmentUploadError;
        if (!uploadedAttachment) await uploadSelectedContactAttachment(selectedFile, attachmentSelectionId);
      }

      const body = {
        name: $("hc-c-name").value.trim(),
        email: $("hc-c-email").value.trim(),
        subject: $("hc-c-subject").value.trim(),
        message: $("hc-c-message").value.trim(),
        website: $("contactWebsite").value,
        ...(uploadedAttachment && uploadToken ? { attachmentId: uploadedAttachment.attachmentId, uploadToken } : {}),
      };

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
      attachmentSelectionId++;
      uploadToken = null;
      uploadedAttachment = null;
      attachmentUploadPromise = null;
      attachmentUploadError = null;
      $("contactAttachmentStatus").textContent = "";
    } catch (error) {
      showMessage(error.message || "Your message could not be saved. Please try again.", "error");
    } finally {
      button.disabled = false;
      button.innerHTML = original;
    }
  });

  loadWorkspaceProfile();
})();
