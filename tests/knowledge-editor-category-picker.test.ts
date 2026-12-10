import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
const html = readFileSync(new URL("../public/admin.html", import.meta.url), "utf8");
const js = readFileSync(new URL("../public/assets/admin.js", import.meta.url), "utf8");
const css = readFileSync(new URL("../public/assets/knowledge-admin-refinement.css", import.meta.url), "utf8");

describe("Knowledge Base editor category picker parity", () => {
  it("provides inline quick-add, search and nested checks", () => {
    expect(html).toContain('id="knowledgeQuickCategoryName"');
    expect(html).toContain('id="knowledgeQuickAddCategory"');
    expect(html).toContain('id="knowledgeCategoryPickerSearch"');
    expect(html).toContain('id="knowledgeArticleCategoryOptions"');
    expect(html).toContain('id="knowledgeCategoryIds" multiple');
    expect(js).toContain('api("/v1/admin/knowledge/categories"');
    expect(js).toContain('additionalSelectedIds.forEach(id=>selected.add(id));');
  });

  it("preserves existing assignments and marks hidden categories", () => {
    expect(js).toContain('option.selected=(item.categoryIds||[]).includes(option.value)');
    expect(js).toContain('selected.has(category.categoryId)');
    expect(js).toContain("knowledge-article-category-hidden");
  });

  it("keeps the picker usable on mobile and provides live status feedback", () => {
    expect(html).toContain('role="status" aria-live="polite"');
    expect(css).toContain(".knowledge-article-category-options");
    expect(css).toContain("@media(max-width:620px)");
  });
});
