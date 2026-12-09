import { readFileSync } from "node:fs";
import { Script } from "node:vm";
import { describe, expect, it } from "vitest";

const page = readFileSync(new URL("../public/knowledge.html", import.meta.url), "utf8");
const script = readFileSync(new URL("../public/assets/knowledge.js", import.meta.url), "utf8");
const styles = readFileSync(new URL("../public/assets/knowledge-reference.css", import.meta.url), "utf8");
const routes = readFileSync(new URL("../src/routes/support.ts", import.meta.url), "utf8");

describe("reference HelpCenter public knowledge home", () => {
  it("keeps the original home-page content order and working destinations", () => {
    const category = page.indexOf('id="kbCategorySection"');
    const popular = page.indexOf('id="kbPopularSection"');
    const latest = page.indexOf('id="kbLatestSection"');
    const cta = page.indexOf('class="hc-cta-section"');
    expect(category).toBeGreaterThan(-1);
    expect(popular).toBeGreaterThan(category);
    expect(latest).toBeGreaterThan(popular);
    expect(cta).toBeGreaterThan(latest);
    expect(page).toContain('id="kbSearchForm"');
    expect(page).toContain('id="kbCategoryGrid"');
    expect(page).toContain('id="kbPopularList"');
    expect(page).toContain('id="kbLatestList"');
    expect(page).toContain('href="/customer/create-ticket.html"');
  });

  it("renders root categories, article view rankings, latest updates and FAQs without changing article routes", () => {
    expect(script).toContain('item.parentCategoryId===category.categoryId');
    expect(script).toContain('state.categories.filter(item=>!item.parentCategoryId)');
    expect(script).toContain('/v1/public/knowledge/popular');
    expect(script).toContain('Date.parse(b.updatedAt||b.createdAt||0)-Date.parse(a.updatedAt||a.createdAt||0)');
    expect(script).toContain('await showFaqs()');
    expect(script).toContain('/v1/public/knowledge/articles/');
    expect(() => new Script(script)).not.toThrow();
  });

  it("preserves reference responsive shell and small-screen navigation behavior", () => {
    expect(page).toContain('class="hc-header"');
    expect(page).toContain('class="hc-hero"');
    expect(styles).toContain('@media(max-width:767px)');
    expect(styles).toContain('@media(max-width:520px)');
    expect(styles).toContain('@media(max-width:360px)');
    expect(styles).toContain('.hc-cat-grid{grid-template-columns:minmax(0,1fr)}');
  });

  it("exposes popular content through a public read-only endpoint", () => {
    expect(routes).toContain('const publicKnowledgePopular = url.pathname === "/v1/public/knowledge/popular"');
    expect(routes).toContain('listPopularPublishedKnowledgeArticles(env.DB, 6)');
  });
});
