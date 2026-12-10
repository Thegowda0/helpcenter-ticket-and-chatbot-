import { readFileSync } from "node:fs";
import { Script } from "node:vm";
import { describe, expect, it } from "vitest";

const page = readFileSync(new URL("../public/contact.html", import.meta.url), "utf8");
const script = readFileSync(new URL("../public/assets/contact.js", import.meta.url), "utf8");
const styles = readFileSync(new URL("../public/assets/contact.css", import.meta.url), "utf8");

describe("reference HelpCenter Contact page", () => {
  it("preserves the original Contact page sequence and method choices", () => {
    const back = page.indexOf('class="hc-back-link"');
    const hero = page.indexOf('class="hc-contact-hero"');
    const methods = page.indexOf('class="hc-contact-methods"');
    const form = page.indexOf('id="contactFormSection"');
    const faqs = page.indexOf('id="contactFaqSection"');
    expect(back).toBeGreaterThan(-1);
    expect(hero).toBeGreaterThan(back);
    expect(methods).toBeGreaterThan(hero);
    expect(form).toBeGreaterThan(methods);
    expect(faqs).toBeGreaterThan(form);
    expect(page).toContain("Submit a Ticket");
    expect(page).toContain("Live Chat");
    expect(page).toContain("Email Us");
    expect(page).toContain('data-contact-show-form');
    expect(page).toContain('href="/customer/create-ticket.html"');
    expect(page).toContain('id="contactLiveChatCard" hidden');
    expect(page).toContain('id="contactPhoneCard"');
    expect(script).toContain("profile.liveChatUrl");
    expect(script).toContain("profile.supportPhone");
    expect(script).toContain("profile.ticketsEnabled");
    expect(script).toContain("profile.showContactFaqs");
  });

  it("keeps the message form hidden until the Email Us card is selected", () => {
    expect(page).toContain('id="contactFormSection" hidden');
    expect(page).toContain('id="hc-c-name"');
    expect(page).toContain('id="hc-c-email"');
    expect(page).toContain('id="hc-c-subject"');
    expect(page).toContain('id="hc-c-message"');
    expect(script).toContain('/v1/public/contact-inquiries');
    expect(script).toContain('Idempotency-Key');
    expect(script).toContain('hcContactMsg');
  });

  it("uses the source template's desktop card layout and responsive single-column mobile layout", () => {
    expect(styles).toContain("grid-template-columns:repeat(3,minmax(0,1fr))");
    expect(styles).toContain("@media(max-width:640px)");
    expect(styles).toContain("grid-template-columns:1fr");
  });

  it("has valid JavaScript syntax", () => {
    expect(() => new Script(script)).not.toThrow();
  });
});
