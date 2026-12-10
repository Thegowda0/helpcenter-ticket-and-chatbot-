import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const settingsHtml = readFileSync(new URL("../public/admin/settings.html", import.meta.url), "utf8");
const settingsJs = readFileSync(new URL("../public/assets/admin/settings.js", import.meta.url), "utf8");
const publicKnowledge = readFileSync(new URL("../public/assets/knowledge.js", import.meta.url), "utf8");
const routes = readFileSync(new URL("../src/routes/support.ts", import.meta.url), "utf8");
const registry = readFileSync(new URL("../src/db/registry.ts", import.meta.url), "utf8");

describe("Knowledge Base display settings UI parity", () => {
  it("exposes the reference FAQ, pagination and article display controls", () => {
    for (const id of [
      "kbDisplayFaqPosition", "kbDisplaySearchResultsPerPage", "kbDisplayShowBreadcrumbs",
      "kbDisplayShowFaqs", "kbDisplayShowRelated", "kbDisplayShowToc", "kbDisplayShowHelpful",
      "kbDisplayShowReadingTime", "kbDisplayShowViewCount", "kbDisplayShowShare", "kbDisplayShowPrint",
    ]) {
      expect(settingsHtml).toContain('id="' + id + '"');
    }
    expect(settingsHtml).toContain('value="top"');
    expect(settingsHtml).toContain('value="bottom"');
    expect(settingsHtml).toContain('min="5" max="1000"');
    expect(settingsJs).toContain('/v1/admin/knowledge/display-settings');
    expect(settingsJs).toContain('expectedVersion:Number($("kbDisplayExpectedVersion").value)');
  });

  it("loads public settings before choosing the Knowledge Base view", () => {
    expect(publicKnowledge).toContain('/v1/public/knowledge/display-settings');
    expect(publicKnowledge).toContain('await Promise.all([loadCategories(),loadWorkspaceBranding(),loadDisplaySettings()])');
  });

  it("applies FAQ placement and the article element visibility switches", () => {
    expect(publicKnowledge).toContain('state.displaySettings.faqPosition==="top"');
    expect(publicKnowledge).toContain('const articlesSection=$("kbCategoryArticleList")?.closest(".hc-section")');
    expect(publicKnowledge).toContain('categoryPage.insertBefore(faqSection,articlesSection||null)');
    expect(publicKnowledge).toContain('if(articleFaqSection&&state.displaySettings.faqPosition==="top"){');
    expect(publicKnowledge).toContain('articleFaqSection.hidden=true;');
    expect(publicKnowledge).toContain('state.displaySettings.showReadingTime)metadata.push');
    expect(publicKnowledge).toContain('state.displaySettings.showViewCount)metadata.push');
    expect(publicKnowledge).toContain('!state.displaySettings.showBreadcrumbs');
    expect(publicKnowledge).toContain('state.displaySettings.showRelated?articleCategoryTrail(cats):[]');
    expect(publicKnowledge).toContain('!state.displaySettings.showToc');
    expect(publicKnowledge).toContain('!state.displaySettings.showHelpful');
    expect(publicKnowledge).toContain('state.displaySettings.showReadingTime');
    expect(publicKnowledge).toContain('state.displaySettings.showViewCount');
    expect(publicKnowledge).toContain('state.displaySettings.showShare');
    expect(publicKnowledge).toContain('state.displaySettings.showPrint');
  });

  it("preserves fixed category pages and uses configurable search pagination", () => {
    expect(routes).toContain('listPublishedKnowledgeCategoryArticles(env.DB, category.category_id, page, 10)');
    expect(routes).toContain('displaySettings.searchResultsPerPage');
    expect(publicKnowledge).toContain('searchResults:{total:0,page:1,perPage:0,totalPages:0}');
    expect(publicKnowledge).toContain('nextParams.set("paged",String(next))');
    expect(registry).toContain('id: "0062_knowledge_display_settings"');
    expect(registry).toContain('search_results_per_page INTEGER NOT NULL DEFAULT 12');
  });
});
