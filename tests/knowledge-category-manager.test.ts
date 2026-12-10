import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const html = readFileSync(new URL("../public/admin.html", import.meta.url), "utf8");
const js = readFileSync(new URL("../public/assets/admin.js", import.meta.url), "utf8");
const css = readFileSync(new URL("../public/assets/knowledge-admin-refinement.css", import.meta.url), "utf8");
const routes = readFileSync(new URL("../src/routes/support.ts", import.meta.url), "utf8");
const categoryService = readFileSync(new URL("../src/support/knowledge-categories.ts", import.meta.url), "utf8");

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

  it("offers persisted top-level drag ordering with accessible move controls", () => {
    expect(html).toContain('id="knowledgeCategorySortNote"');
    expect(html).toContain('<th class="knowledge-category-move-col">Move</th>');
    expect(js).toContain('category.status!=="archived"');
    expect(js).toContain('data-category-drag-handle');
    expect(js).toContain('data-category-move="up"');
    expect(js).toContain('data-category-move="down"');
    expect(js).toContain('function knowledgeCategoryRootBlock(root)');
    expect(js).toContain('await api("/v1/admin/knowledge/categories/order"');
    expect(js).toContain('knowledgeCategoryView==="all"&&!search');
    expect(js).toContain('category.status!=="archived"');
    expect(js).toContain('data-category-root-id');
    expect(js).toContain('await refreshKnowledgeCategories()');
    expect(routes).toContain('adminKnowledgeCategoryOrder && request.method === "PUT"');
    expect(routes).toContain('reorderKnowledgeCategories(database, body.categoryIds, context.principalId)');
    expect(categoryService).toContain('knowledge_category_order_stale');
    expect(categoryService).toContain('json_each(?)');
    expect(categoryService).toContain('version=version+1,updated_by_principal_id=?,updated_at=?');
    expect(css).toContain(".knowledge-category-drag");
    expect(css).toContain(".knowledge-category-move-buttons");
    expect(css).toContain("#knowledgeCategoryRows tr.is-drop-target");
  });

  it("provides direct restore, guarded permanent deletion and bulk category controls", () => {
    expect(html).toContain('id="knowledgeCategorySelectAll"');
    expect(html).toContain('id="knowledgeCategoryBulkArchive"');
    expect(html).toContain('id="knowledgeCategoryBulkRestore"');
    expect(html).toContain('id="knowledgeCategoryBulkPublish"');
    expect(html).toContain('id="knowledgeCategoryBulkHide"');
    expect(html).toContain('id="knowledgeCategoryBulkDelete"');
    expect(html).toContain('id="knowledgeCategoryEmptyTrash"');
    expect(js).toContain('data-category-select');
    expect(js).toContain('/v1/admin/knowledge/categories/bulk-actions');
    expect(js).toContain('runKnowledgeCategoryBulkAction("publish")');
    expect(js).toContain('runKnowledgeCategoryBulkAction("hide")');
    expect(js).toContain('runKnowledgeCategoryBulkAction("permanent_delete")');
    expect(js).toContain('runKnowledgeCategoryBulkAction("empty_trash")');
    expect(js).toContain('Restore as Hidden');
    expect(js).toContain('Delete permanently');
    expect(js).toContain('Type the category name to confirm');
    expect(routes).toContain('adminKnowledgeCategoryBulk && request.method === "POST"');
    expect(routes).toContain('adminKnowledgeCategoryRestoreMatch && request.method === "POST"');
    expect(routes).toContain('adminKnowledgeCategoryPermanentDeleteMatch && request.method === "DELETE"');
    expect(categoryService).toContain('knowledge_category_has_dependencies');
    expect(categoryService).toContain('knowledge_category_delete_requires_trash');
    expect(categoryService).toContain('database.batch(statements)');
    expect(categoryService).toContain('status=\'draft\'');
    expect(css).toContain('.knowledge-category-bulk');
    expect(css).toContain('#knowledgeCategoryRows .danger');
  });

  it("keeps archived content recoverable and exposes source-style status labels", () => {
    expect(js).toContain('category.status==="draft"?"hidden":category.status==="archived"?"trash":"published"');
    expect(js).toContain('data-knowledge-category-edit');
    expect(js).toContain('data-knowledge-category-restore');
    expect(html).toContain("Hidden — excluded from public browsing");
    expect(css).toContain(".knowledge-category-tabs button.active");
    expect(css).toContain("@media(max-width:760px)");
  });
});
