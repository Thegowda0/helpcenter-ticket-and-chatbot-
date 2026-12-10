import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const html = readFileSync(new URL("../public/admin.html", import.meta.url), "utf8");
const js = readFileSync(new URL("../public/assets/admin.js", import.meta.url), "utf8");
const css = readFileSync(new URL("../public/assets/knowledge-admin-refinement.css", import.meta.url), "utf8");

describe("Knowledge Base editor browser recovery", () => {
  it("provides an accessible restore and dismiss panel", () => {
    expect(html).toContain('id="knowledgeRecoveryPanel"');
    expect(html).toContain('id="knowledgeRestoreRecovery"');
    expect(html).toContain('id="knowledgeDismissRecovery"');
    expect(html).toContain('id="knowledgeAutosaveStatus"');
    expect(html).toContain('role="status" aria-live="polite"');
  });

  it("debounces recovery copies and captures editor fields including multi-category assignments", () => {
    expect(js).toContain('hck:knowledge-editor-recovery:v1:');
    expect(js).toContain('window.setTimeout(() => {');
    expect(js).toContain('localStorage.setItem(knowledgeRecoveryKey(backup.articleId), JSON.stringify(backup))');
    expect(js).toContain('if (control.multiple)');
    expect(js).toContain('function restoreKnowledgeRecoveryCopy()');
    expect(js).toContain('renderKnowledgeArticleCategoryPicker();');
  });

  it("warns before leaving with unsaved edits and clears recovery after a successful save", () => {
    expect(js).toContain('window.addEventListener("beforeunload"');
    expect(js).toContain('clearKnowledgeRecoveryCopy(id || "")');
    expect(js).toContain('if (!knowledgeEditorIsDirty) return;');
  });

  it("shows recovery only when the saved article is not newer than the recovery copy", () => {
    expect(js).toContain('Date.parse(article.updatedAt) >= Date.parse(backup.savedAt || "")');
    expect(js).toContain('showKnowledgeRecoveryCopy(item || null);');
  });

  it("keeps recovery controls responsive", () => {
    expect(css).toContain(".knowledge-recovery-panel");
    expect(css).toContain("@media(max-width:620px)");
  });
});
