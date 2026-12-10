import { readFileSync } from "node:fs";
import { Script } from "node:vm";
import { describe, expect, it } from "vitest";

const bootstrap=readFileSync(new URL("../public/assets/session-bootstrap.js",import.meta.url),"utf8");
const page=readFileSync(new URL("../public/customer/create-ticket.html",import.meta.url),"utf8");
const script=readFileSync(new URL("../public/assets/customer/create-ticket.js",import.meta.url),"utf8");
const styles=readFileSync(new URL("../public/assets/customer-refinement.css",import.meta.url),"utf8");

describe("customer ticket creation",()=>{
 it("loads through the customer SSO session and attachment prerequisites",()=>{
  expect(bootstrap).toContain('"create-ticket": ["/assets/attachments.js", "/assets/customer/create-ticket.js"]');
  expect(bootstrap).toContain('customerPage && !session.roles?.includes("customer")');
  expect(page).toContain('data-page="create-ticket"');
 });
 it("provides required subject, concern, priority and optional attachment inputs",()=>{
  expect(page).toContain('id="customerTicketSubject"');
  expect(page).toContain('id="customerTicketConcern"');
  expect(page).toContain('id="customerTicketPriority"');
  expect(page).toContain('id="customerTicketCategory"');
  expect(page).toContain('<option value="">Loading configured categories…</option>');
  expect(page).toContain('id="customerTicketFiles"');
  expect(page).toContain('id="customerTicketAttachmentHint"');
  expect(page).toContain('id="customerTicketOrders"');
  expect(page).toContain('id="customerTicketOrdersStatus"');
  expect(page).toContain('minlength="5" maxlength="200"');
  expect(page).toContain('minlength="10" maxlength="12000"');
  expect(page).toContain('maxlength="12000"');
  expect(page).toContain('id="customerTicketSubjectCount"');
  expect(page).toContain('id="customerTicketConcernCount"');
  expect(page).toContain('id="customerTicketFilesSummary"');
 });
 it("validates attachment count, size and configured file extensions before upload",()=>{
  expect(script).toContain('if(files.length>5)');
  expect(script).toContain("attachmentPolicy.allowedExtensions.includes(extension)");
  expect(script).toContain("attachmentPolicy.maxFileSizeMb");
  expect(script).toContain("validateFiles(files)");
  expect(script).toContain("applyAttachmentPolicy(result?.attachmentPolicy)");
  expect(script).toContain("attachmentPolicy.allowedExtensions.includes(extension)");
  expect(script).toContain("attachmentPolicy.maxFileSizeMb");
 });
 it("uses an idempotency key for ticket creation and attaches files to the created conversation",()=>{
  expect(script).toContain('api("/v1/tickets"');
  expect(script).toContain("category,initialConcern,priority");
  expect(script).toContain('api("/v1/customer/orders")');
  expect(script).toContain("renderCustomerCategories(result?.categories||[])");
  expect(script).toContain('item.value.includes("order")');
  expect(script).toContain("relatedOrderIds");
  expect(script).toContain("Support categories have not loaded");
  expect(script).toContain('"Idempotency-Key":attemptKey');
  expect(script).toContain("attemptFingerprint");
  expect(script).toContain("window.HCAttachments.upload");
  expect(script).toContain('"/v1/conversations/"+encodeURIComponent(created.humanConversationId)+"/messages"');
  expect(script).toContain('location.assign("/customer/ticket.html?"');
 });
 it("updates character counters and attachment summary without replacing form state",()=>{
  expect(script).toContain("subject.length<5");
  expect(script).toContain("initialConcern.length<10");
  expect(script).toContain(" / 200 characters");
  expect(script).toContain("function updateFieldGuidance()");
  expect(script).toContain("customerTicketSubjectCount");
  expect(script).toContain("customerTicketConcernCount");
  expect(script).toContain("customerTicketFilesSummary");
  expect(styles).toContain(".customer-file-summary.has-files");
  expect(styles).toContain("@media(max-width:520px)");
 });
 it("shows the saved category on the customer ticket detail page",()=>{
  const detail=readFileSync(new URL("../public/customer/ticket.html",import.meta.url),"utf8");
  const detailScript=readFileSync(new URL("../public/assets/customer/ticket.js",import.meta.url),"utf8");
  const route=readFileSync(new URL("../src/routes/support.ts",import.meta.url),"utf8");
  expect(route).toContain("t.category");
  expect(detail).toContain('id="category"');
  expect(detail).toContain('id="relatedOrderDetails"');
  expect(detailScript).toContain('ticket.category||"Other"');
  expect(detailScript).toContain("renderRelatedOrders(ticket.relatedOrders||[])");
 });
 it("contains syntactically valid browser JavaScript",()=>{expect(()=>new Script(script)).not.toThrow();});
});
