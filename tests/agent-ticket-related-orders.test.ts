import { readFileSync } from "node:fs";
import { Script } from "node:vm";
import { describe, expect, it } from "vitest";

const page = readFileSync(new URL("../public/agent.html", import.meta.url), "utf8");
const script = readFileSync(new URL("../public/assets/agent.js", import.meta.url), "utf8");
const styles = readFileSync(new URL("../public/assets/agent.css", import.meta.url), "utf8");
const ticketDetailRoute = readFileSync(new URL("../src/routes/support.ts", import.meta.url), "utf8");

describe("agent ticket related order details", () => {
  it("provides a dedicated facts panel for related store orders", () => {
    expect(page).toContain('id="relatedOrderPanel"');
    expect(page).toContain('id="relatedOrderList"');
    expect(page).toContain('aria-label="Related store orders"');
  });

  it("renders order reference, status, date, total, line-item names, quantities and thumbnails", () => {
    expect(script).toContain("function renderRelatedOrders(orders)");
    expect(script).toContain("Order #");
    expect(script).toContain("Store order ID ");
    expect(script).toContain("related-order-status");
    expect(script).toContain("related-order-meta");
    expect(script).toContain("related-order-lines");
    expect(script).toContain("× '+quantity");
    expect(script).toContain("related-order-item-image");
    expect(script).toContain('esc(item.name)');
    expect(script).toContain("renderRelatedOrders(t.relatedOrders||[])");
  });

  it("clears the order panel when an agent opens a live chat", () => {
    expect(script).toContain('$("relatedOrderPanel").hidden=true;');
  });

  it("returns line-item snapshots through the staff ticket detail API", () => {
    expect(ticketDetailRoute).toContain("'items',json(o.items_json)");
    expect(ticketDetailRoute).toContain("const items = rawItems.slice(0, 30)");
    expect(ticketDetailRoute).toContain("quantity: Number.isSafeInteger(rawQuantity)");
  });

  it("contains syntactically valid browser JavaScript", () => {
    expect(() => new Script(script)).not.toThrow();
  });

  it("styles the order panel and collapses its layout cleanly on mobile", () => {
    expect(styles).toContain(".related-order-panel");
    expect(styles).toContain(".related-order-card");
    expect(styles).toContain(".related-order-lines");
    expect(styles).toContain("@media(max-width:600px)");
  });
});
