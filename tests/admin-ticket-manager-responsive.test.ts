import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const html = readFileSync(new URL("../public/admin.html", import.meta.url), "utf8");
const js = readFileSync(new URL("../public/assets/admin.js", import.meta.url), "utf8");
const css = readFileSync(new URL("../public/assets/knowledge-admin-refinement.css", import.meta.url), "utf8");

describe("admin ticket manager responsive layout", () => {
  it("exposes mobile-friendly labels for each ticket field", () => {
    for (const label of ["Select", "Ticket", "Last activity", "Status", "Priority", "Assigned agent", "Tags", "Action"]) {
      expect(js).toContain('data-label="' + label + '"');
    }
  });

  it("keeps ticket management actions and sorting available", () => {
    expect(html).toContain('id="adminTicketBulkAssign"');
    expect(html).toContain('id="adminTicketSort"');
    expect(html).toContain('id="adminTicketMore"');
    expect(js).toContain('href="/agent.html?ticket=');
  });

  it("switches only the ticket-manager table into card layout on narrow screens", () => {
    expect(css).toContain("@media(max-width:680px)");
    expect(css).toContain("body.app-staff .admin-ticket-manager .table-wrap");
    expect(css).toContain("body.app-staff .admin-ticket-manager .admin-ticket-table tbody tr");
    expect(css).toContain("grid-template-columns:repeat(2,minmax(0,1fr))");
    expect(css).toContain("content:attr(data-label)");
  });
});
