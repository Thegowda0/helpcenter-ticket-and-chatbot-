import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const html = readFileSync(new URL("../public/admin.html", import.meta.url), "utf8");
const js = readFileSync(new URL("../public/assets/admin.js", import.meta.url), "utf8");
const css = readFileSync(new URL("../public/assets/knowledge-admin-refinement.css", import.meta.url), "utf8");

describe("Knowledge Base category manager parity", () => {
  it("provides the source category views and count badges", () => {
    expect(html).toContain('data-knowledge-category-view="all"');
    expect(html).toContain('data-knowledge-category-view="published"');
    expect(html).toContain('data-knowledge-category-view="draft"');
    expect(html).toContain('data-knowledge-category-view="archived"');
    expect(html).toContain('id="knowledgeCategoryCountAll"');
    expect(html).toContain('id="knowledgeCategoryCountPublished"');
    expect(html).toContain('id="knowledgeCategoryCountHidden"');
    expect(html).toContain('id="knowledgeCategoryCountTrash"');
    expect(html).toContain(">Hidden <span");
    expect(html).toContain(">Trash <span");
  });

  it("searches category name, slug and description without altering article category assignments", () => {
    expect(html).toContain('id="knowledgeCategorySearch"');
    expect(js).toContain('[category.name,category.slug,category.description].join(" ").toLowerCase()');
    expect(js).toContain('knowledgeCategoryView==="archived"?"Trash is empty."');
    expect(js).toContain('knowledgeCategorySearch=event.target.value||"";');
    expect(js).toContain('Array.from(articleSelect.selectedOptions)');
  });

  it("keeps archived content recoverable and exposes source-style status labels", () => {
    expect(js).toContain('category.status==="draft"?"hidden":category.status==="archived"?"trash":"published"');
    expect(js).toContain('data-knowledge-category-edit');
    expect(js).toContain('>Restore</button>');
    expect(html).toContain("Hidden — excluded from public browsing");
    expect(css).toContain(".knowledge-category-tabs button.active");
    expect(css).toContain("@media(max-width:760px)");
  });
});
