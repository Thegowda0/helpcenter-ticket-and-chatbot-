# Reference-faithful rebuild baseline

## Authority and scope

The uploaded `elessi-theme-child-3 (1)(1).zip` archive is the source of truth for the HelpCenter/HCK support subsystem. The archive contains three top-level implementation areas:

- `helpcenter/`: public knowledge center, AI support, human live support, agent portal, admin console, CSS/JS assets, and database integration.
- `hck-ticket/`: ticket portal, ticket administration, customer/agent pages, email, SLA, attachment handling, R2/Cloudflare integration.
- `cloudflare-worker/`: legacy Worker implementation and SQL migrations.

The archive does not contain the entire Elessi storefront theme. Rebuild scope is the supplied HelpCenter/HCK subsystem and its documented integrations.

## Reference page and workflow inventory

### Public HelpCenter
- Home: configurable title/tagline/search; top-level category cards; popular articles; latest updates; context FAQs; contact-support CTA.
- Category: breadcrumb, category icon/description/counts, subcategory cards, articles, FAQs, pagination.
- Article: article content, table of contents/reading metadata, helpful vote, related articles, FAQ and share/print behavior as configured.
- Search: query results, category matches, result metadata and empty state.
- Contact: support methods and contact workflow.

Reference implementation: `helpcenter/templates/{wrapper,home,category,article,search,contact}.php`, `helpcenter/assets/css/frontend*.css`, `helpcenter/assets/js/frontend.js`.

### HelpCenter administration
- Persistent grouped sidebar and top bar.
- Dashboard statistics and dedicated workspace cards.
- Knowledge Base, Analytics & Quality, AI Platform, Support Operations, Agents & Team, and Settings workspaces.
- Individual pages for articles, categories, FAQs, revisions, search logs, SEO/performance, AI configuration, human support, agents, settings and web push.

Reference implementation: `helpcenter/admin/{wrapper,dashboard,section-hub,...}.php`, `helpcenter/assets/css/admin*.css`, `helpcenter/assets/js/admin.js`.

### Agent portal and live support
- Agent login/recovery and agent workspace.
- Ticket/live-chat queues, conversation history, customer context, assignment/transfer, presence, notes, attachments, close/archive and SLA.
- Stable per-ticket human-session restoration, generation guards, older-message pagination, acknowledgement after rendering, visibility recovery and cross-tab synchronization.

Reference implementation: `helpcenter/class-hc-agent-portal.php`, `helpcenter/class-hc-live-support.php`, `helpcenter/class-hc-realtime.php`, `helpcenter/assets/js/live-support-admin.js`, `helpcenter/assets/js/hc-realtime-client.js`, and patch notes v155-v202.

### HCK ticketing
- Customer login/recovery, dashboard, create ticket, my tickets, ticket detail and secure file access.
- Agent dashboard and admin dashboard, ticket list/detail, customer detail, team, SLA, settings and workspace hubs.
- Ticket creation/reply, polling/realtime, assignment, status/priority changes, internal notes, bulk assignment, proxy login, guest claim/access, email and R2 attachment operations.

Reference implementation: `hck-ticket/hck-loader.php`, `hck-ticket/hck-rewrite.php`, `hck-ticket/hck-ajax.php`, `hck-ticket/hck-integration.php`, `hck-ticket/admin/*.php`, `hck-ticket/customer/*.php`, and `hck-ticket/assets/*`.

## Confirmed reference visual system

- HelpCenter public shell uses Inter and Font Awesome 7.3.1, a white sticky header, centered header search, Home/Contact navigation, configurable brand colors, a centered content container, and a full-width hero.
- Public home order is: hero/search; Browse by Category; Popular Articles; Latest Updates; Frequently Asked Questions; Still need help/Contact Support CTA.
- Category cards include icon, description, article count, optional subcategory count and arrow affordance.
- HelpCenter admin uses a dark left sidebar, grouped navigation, active states and badges, a top bar with page title/user, and a page-specific content area.
- The source CSS includes mobile breakpoints and explicit responsive refinements in `frontend-final.css` and `admin-final.css`. Preserve those layouts rather than substituting a new visual system.
- Theme colors are configurable in the original package; the defaults in the source CSS must not be mistaken for a user-selected live-site setting.

## Current Cloudflare implementation: confirmed differences

- `public/knowledge.html` currently uses a dark-blue header and hero, a simplified category grid and generic article list. It does not reproduce the original home composition, header search placement, original category-card structure, separate popular/latest sections, or original contact CTA presentation.
- `public/assets/knowledge.css` uses a separate blue design system rather than the reference HelpCenter CSS and design tokens.
- `public/admin.html`, `public/agent.html`, and `public/dashboard.html` use separate blue portal shells. They require page-by-page comparison against the reference HelpCenter/HCK layouts; they are not assumed to be equivalent.
- The Worker already has public knowledge category/article/FAQ/search/view/feedback routes and D1-backed knowledge modules. Reuse these domain operations where semantics match; add missing behavior only after confirming the source behavior and data requirements.
- Current public knowledge APIs provide published categories, articles and FAQs. The original homepage also has curated popular ordering and latest-article ordering. The Cloudflare data/API parity for curated popular ordering must be verified before implementing that section; do not silently label a different ranking as identical.
- Existing customer/agent/admin APIs and tests are useful implementation foundations, but their presence alone does not establish frontend or workflow parity.

## Popular and Latest Knowledge Base workflows

- The original Popular Articles manager stores an ordered set of selected published article IDs. The home page displays that list first, then fills the remaining positions with most-viewed published articles that were not selected.
- The rebuild now stores the curated order in `support_knowledge_popular_articles` (migration `0061_curated_knowledge_popular_articles`). Admins can search published articles, add/remove them, drag to reorder, and save. Removing an entry does not archive the article; it remains eligible for automatic view-based ranking.
- Public `/v1/public/knowledge/popular` supports pagination and applies curated-first/view-ranked-fallback ordering. `/v1/public/knowledge/latest` provides a separate updated-date archive. The public Knowledge home has “View all” links for both sections.
- The original defaults are retained: six Popular cards on home, twenty per Popular archive page, and ten per Latest archive page. Visual comparison against the reference in a live browser is still required before declaring pixel parity.

## Category Trash, restore and bulk actions

- Restoring a trashed category is a direct action, not an edit-form shortcut. It returns the category as Hidden/Draft so recovery cannot accidentally publish content.
- A subcategory cannot be restored while its parent remains archived. Restore the parent first, or select the complete archived branch in the bulk restore action.
- Permanent deletion is available only from Trash and requires typing the exact category name. The API independently checks all child-category rows and article-category assignments, including links to archived articles; any dependency blocks deletion.
- Bulk actions support Publish, Hide, Move to Trash, Restore, Delete Permanently and Empty Trash. Selection-based actions accept up to 100 categories at a time.
- Archive accepts Published and Hidden categories, retains article links, and requires every active child to be included with its parent. Restore changes archived categories to Hidden and requires any archived parent to be included or restored first.
- Publish and Hide accept only the corresponding current status. Permanent deletion and Empty Trash require every selected category to have no child rows and no article assignments; whole archived subtrees may be deleted together, child-first.
- Empty Trash is deliberately capped at 100 archived categories per operation. If any selected item still has references, the complete operation is rejected rather than partially deleting content.
- Bulk updates and deletes are submitted through D1 batch so selected rows change together. The API validates the full selection and current statuses before writing; stale, duplicate, partial or mixed-status selections are rejected.
- No schema migration is required.

## Category manager ordering parity

- The category manager's All view excludes archived categories; the separate Trash view retains them for recovery. Published and Hidden filters remain distinct.
- Top-level categories can be reordered by drag-and-drop. Each parent and its complete subcategory block moves together, and the order is saved to the existing `sort_order` fields.
- Up/down controls provide keyboard and touch alternatives to dragging. Reordering is available in the unfiltered All view so the administrator always submits the complete active top-level order.
- The API validates that the submitted list is a unique, complete set of active top-level categories and applies the new order with a single guarded D1 update. Nested categories, archived entries, incomplete lists and stale submissions cannot be used to reorder the parent list.
- No schema migration is required. Category sort order is consumed by the existing published-category listing and is therefore the same order used by public Help Center navigation.

## Article display settings and category pagination

- The administrator settings page now exposes the reference article display switches: breadcrumbs, FAQs, related articles, table of contents, helpfulness feedback, reading time, view count, sharing and print.
- Category FAQs can be positioned above or below the article list, following the reference category template. Article FAQs are hidden when the FAQ position is set to top, matching the source article template, which only renders article FAQs for the bottom setting.
- Category pages retain the reference-fixed 10 articles per page. The configurable 12-default setting applies to search results; the administrator may store 5–1,000, and the public search page caps its effective page size at 100 as in the source template.
- Category article rows always show reading time and conditionally show view counts; article header reading-time and view-count metadata respect their respective display switches.
- Settings are stored in the D1 singleton settings table, read through a public read-only endpoint, and changed only by administrators using optimistic version checks. Existing deployments must apply migration `0062_knowledge_display_settings` before deploying code that uses these settings.
- The runtime falls back to the reference defaults if public settings cannot be loaded. Staging behavior and desktop/mobile visual parity remain unverified pending deployment and browser comparison.

## Article category hierarchy parity

- Public article breadcrumbs now walk the primary category's parent chain before showing the article, rather than displaying only the first two assigned category records.
- Related-article discovery queries every category in that hierarchy, deduplicates candidates, prioritizes direct category overlap, then sibling/subcategory relationships, and uses most-recent updates as a tie-breaker.
- This is a client-side ranking over published article results; verify with multi-category and deeply nested fixtures before production rollout.

## Implementation controls

1. Compare the exact reference template, CSS, JS, route, and server behavior before changing a module.
2. Preserve the original wording, order, labels, icons, colors, spacing, interactions, responsive behavior and access rules unless the source itself makes them configurable.
3. Reuse the existing Cloudflare domain services and D1 schema when behavior is equivalent. Do not bypass server authorization or trust browser-supplied ownership/roles.
4. Do not remove or replace existing features to make a page look similar.
5. Implement one bounded module at a time. Add/adjust tests for the changed behavior and run the repository check suite before calling the module complete.
6. Keep work on `rebuild/reference-faithful-implementation` until review. Do not merge or deploy without explicit release verification.
7. Report visual parity as unverified until compared against the live/reference browser rendering at desktop and mobile sizes.
