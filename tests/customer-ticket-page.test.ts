import { readFileSync } from "node:fs";
import { Script } from "node:vm";
import { describe, expect, it } from "vitest";

const bootstrap = readFileSync(new URL("../public/assets/session-bootstrap.js", import.meta.url), "utf8");
const page = readFileSync(new URL("../public/customer/ticket.html", import.meta.url), "utf8");
const script = readFileSync(new URL("../public/assets/customer/ticket.js", import.meta.url), "utf8");
const styles = readFileSync(new URL("../public/assets/customer/ticket.css", import.meta.url), "utf8");

describe("customer ticket detail page", () => {
  it("uses the customer session exchange and customer role gate", () => {
    expect(bootstrap).toContain('ticket: ["/assets/realtime.js", "/assets/notifications.js", "/assets/attachments.js", "/assets/customer/ticket.js"]');
    expect(bootstrap).toContain('page === "ticket"');
    expect(bootstrap).toContain('customerPage ? "/v1/session/exchange" : "/v1/session/staff-exchange"');
    expect(bootstrap).toContain('customerPage && !session.roles?.includes("customer")');
  });

  it("provides a standalone ticket conversation and request details view", () => {
    expect(page).toContain('data-page="ticket"');
    expect(page).toContain('id="messages"');
    expect(page).toContain('id="replyForm"');
    expect(page).toContain('id="replyFiles"');
    expect(page).toContain('id="attachmentStatus"');
    expect(page).toContain('id="ticketMeta"');
    expect(styles).toContain(".ticket-layout");
  });

  it("loads only the requested customer-owned ticket and its public conversation API", () => {
    expect(script).toContain('"/v1/tickets/"+encodeURIComponent(id)');
    expect(script).toContain('"/v1/conversations/"+encodeURIComponent(conversationId)+"/messages?after=0&limit=100"');
    expect(script).toContain('messageKind:"message"');
    expect(script).toContain("window.HCAttachments.upload");
    expect(script).toContain("window.HCAttachments.render");
    expect(script).toContain("Idempotency-Key");
    expect(script).toContain("wasNearBottom");
    expect(script).toContain("window.HCRealtime?.connect");
    expect(script).not.toContain("internal_note");
  });

  it("contains syntactically valid browser JavaScript", () => {
    expect(() => new Script(script)).not.toThrow();
  });
});
