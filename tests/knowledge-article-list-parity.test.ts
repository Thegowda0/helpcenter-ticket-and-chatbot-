import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
const html = readFileSync(new URL("../public/admin.html", import.meta.url), "utf8");
const js = readFileSync(new URL("../public/assets/admin.js", import.meta.url), "utf8");
const css = readFileSync(new URL("../public/assets/knowledge-admin-refinement.css", import.meta.url), "utf8");
const service = readFileSync(new URL("../src/support/knowledge-base.ts", import.meta.url), "utf8");
const publicKnowledge = readFileSync(new URL("../public/assets/knowledge.js", import.meta.url), "utf8");

describe("Knowledge Base article list parity", () => {
  it("exposes the five source views and count badges", () => {
    for (const view of ["all", "published", "draft", "hidden", "archived"]) {
      expect(html).toContain('data-knowledge-article-status="' + view + '"');
    }
    for (const id of ["All", "Published", "Draft", "Hidden", "Trash"]) {
      expect(html).toContain('id="knowledgeArticleCount' + id + '"');
    }
  });

  it("provides the source sort fields, direction, page-size choices and pagination", () => {
    for (const sort of ["title", "category", "status", "views", "last_action", "order"]) {
      expect(html).toContain('value="' + sort + '"');
    }
    for (const size of ["10", "20", "50", "100", "200", "500", "1000"]) {
      expect(html).toContain('value="' + size + '"');
    }
    expect(html).toContain('id="knowledgePreviousPage"');
    expect(html).toContain('id="knowledgeNextPage"');
    expect(js).toContain('page:String(knowledgeArticlePage)');
    expect(css).toContain(".knowledge-pagination");
  });


  it("builds article breadcrumbs from the full parent/subcategory hierarchy", () => {
    expect(publicKnowledge).toContain("function categoryAncestors(category)");
    expect(publicKnowledge).toContain("function articleCategoryTrail(categories)");
    expect(publicKnowledge).toContain("articleCategoryTrail(cats).map(category=>");
    expect(publicKnowledge).not.toContain('if(cats[1])crumbs.push');
  });

  it("ranks related articles across the article's category trail and sibling hierarchy", () => {
    expect(publicKnowledge).toContain("const relatedCategories=state.displaySettings.showRelated?articleCategoryTrail(cats):[]");
    expect(publicKnowledge).toContain("Promise.all(relatedCategories.map(category=>loadArticles({category:category.slug})))");
    expect(publicKnowledge).toContain("const direct=ids.filter(id=>currentIds.has(id)).length");
    expect(publicKnowledge).toContain("const relatedPath=ids.reduce");
    expect(publicKnowledge).toContain("ranked.slice(0,5)");
  });

  it("uses a fixed server-side sort allowlist and computes hidden category visibility", () => {
    expect(service).toContain('["title", "category", "status", "views", "last_action", "order"]');
    expect(service).toContain("support_knowledge_article_categories");
    expect(service).toContain("c_live.status='published'");
    expect(service).toContain("AS viewCount");
  });
});
