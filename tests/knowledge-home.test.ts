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
    expect(page).toContain('href="/contact.html"');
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

  it("matches the wrapper search placement and footer chrome for home and inner pages", () => {
    expect(page).toContain('class="hc-body hc-home-page"');
    expect(page).toContain('id="kbHeaderSearchForm"');
    expect(page).toContain('id="kbHeaderSearch"');
    expect(page).toContain('id="kbHeroSearchDropdown"');
    expect(page).toContain('id="kbBackTop"');
    expect(script).toContain("function setPageChrome(isHome)");
    expect(script).toContain('bindKnowledgeSearch("kbHeaderSearch","kbHeaderSearchForm","kbHeaderSearchDropdown")');
    expect(script).toContain('bindKnowledgeSearch("kbSearch","kbSearchForm","kbHeroSearchDropdown")');
    expect(styles).toContain('body.hc-body:not(.hc-home-page) .hc-hero{display:none}');
    expect(styles).toContain('body.hc-body.hc-home-page .hc-header-search{display:none}');
  });

  it("preserves reference responsive shell and small-screen navigation behavior", () => {
    expect(page).toContain('class="hc-header"');
    expect(page).toContain('class="hc-hero"');
    expect(styles).toContain('@media(max-width:767px)');
    expect(styles).toContain('@media(max-width:520px)');
    expect(styles).toContain('@media(max-width:360px)');
    expect(styles).toContain('.hc-cat-grid{grid-template-columns:minmax(0,1fr)}');
  });

  it("exposes curated-first, view-ranked Popular content and a separate paginated Latest archive", () => {
    expect(routes).toContain('const publicKnowledgePopular = url.pathname === "/v1/public/knowledge/popular"');
    expect(routes).toContain("listPopularPublishedKnowledgeArticles(env.DB, limit, (page - 1) * limit)");
    expect(routes).toContain('const publicKnowledgeLatest = url.pathname === "/v1/public/knowledge/latest"');
    expect(routes).toContain("listLatestPublishedKnowledgeArticles(env.DB, page, limit)");
    expect(routes).toContain("adminKnowledgePopularSearch");
    expect(routes).toContain("replaceCuratedPopularArticles(database, body.ids)");
  });

  it("provides Popular and Latest archive links and page navigation", () => {
    expect(page).toContain('href="/knowledge.html?view=popular"');
    expect(page).toContain('href="/knowledge.html?view=latest"');
    expect(page).toContain('id="kbArchivePagination"');
    expect(script).toContain("async function showArchive(kind,page=1)");
    expect(script).toContain('view==="popular"||view==="latest"');
    expect(script).toContain('limit="+perPage+"&page="+currentPage');
  });
});

describe("reference HelpCenter article detail", () => {
  it("provides the two-column article, table of contents, feedback and sidebar structure", () => {
    expect(page).toContain('id="kbArticleLayout" class="hc-article-layout" hidden');
    expect(page).toContain('id="kbArticleBadge"');
    expect(page).toContain('id="kbArticleMeta"');
    expect(page).toContain('id="kbToc"');
    expect(page).toContain('id="kbTocToggle"');
    expect(page).toContain('id="kbTocList"');
    expect(page).toContain('data-kb-social="facebook"');
    expect(page).toContain('data-kb-social="x"');
    expect(page).toContain('id="kbRelated"');
    expect(page).toContain('id="kbBrowseCategories"');
    expect(page).toContain('id="kbFeedbackYes"');
    expect(page).toContain('id="kbFeedbackNo"');
  });

  it("restores article metadata, heading navigation, share actions and reference feedback semantics", () => {
    expect(script).toContain("function renderArticleToc()");
    expect(script).toContain('content.querySelectorAll("h2,h3,h4")');
    expect(script).toContain('$("kbArticleLayout").hidden=false');
    expect(script).toContain('article.readingTimeMinutes');
    expect(script).toContain('article.viewCount');
    expect(script).toContain('function renderSidebarArticle(article)');
    expect(script).toContain('saveArticleVote(true,"")');
    expect(script).toContain('saveArticleVote(false,"")');
    expect(script).toContain('data-kb-social');
    expect(script).toContain('window.print()');
  });

  it("keeps the public article endpoint restricted to published articles and provides display metadata", () => {
    expect(routes).toContain('WHERE slug=? AND status=\'published\'');
    expect(routes).toContain('viewCount: Number(viewStats?.views ?? 0)');
    expect(routes).toContain('readingTimeMinutes');
  });
});

describe("reference HelpCenter category detail", () => {
  it("provides category icon, hierarchy, article list, pagination, FAQ and contact structure", () => {
    expect(page).toContain('id="kbCategoryPage" class="hc-category-page" hidden');
    expect(page).toContain('id="kbCategoryIcon"');
    expect(page).toContain('id="kbCategoryTitle"');
    expect(page).toContain('id="kbSubcategoryGrid"');
    expect(page).toContain('id="kbCategoryArticleList"');
    expect(page).toContain('id="kbCategoryPagination"');
    expect(page).toContain('id="kbCategoryEmpty"');
    expect(page).toContain('href="/contact.html"');
  });

  it("loads exact published category articles and renders source-like category cards and metadata", () => {
    expect(script).toContain("async function showCategoryPage(category,page=1)");
    expect(script).toContain('fontAwesomeClass(category.iconClass');
    expect(script).toContain('state.categories.filter(item=>item.parentCategoryId===category.categoryId&&item.status==="published")');
    expect(script).toContain('/v1/public/knowledge/categories/"+encodeURIComponent(category.slug)+"/articles?page=');
    expect(script).toContain('class="hc-article-row"');
    expect(script).toContain('min read');
    expect(script).toContain('views');
    expect(script).toContain('await showFaqs({category:category.slug})');
    expect(() => new Script(script)).not.toThrow();
  });

  it("exposes a ten-article paginated public category API", () => {
    expect(routes).toContain('publicKnowledgeCategoryArticlesMatch');
    expect(routes).toContain('listPublishedKnowledgeCategoryArticles(env.DB, category.category_id, page, displaySettings.categoryArticlesPerPage)');
    expect(styles).toContain('.hc-cat-header');
    expect(styles).toContain('.hc-subcat-card');
    expect(styles).toContain('.hc-article-row');
    expect(styles).toContain('.hc-pagination');
  });
});
